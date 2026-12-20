import { fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createWorkspaceLayout } from '@agentmux/layout'
import { WorkspaceSidebar } from '../src/renderer/src/components/WorkspaceSidebar'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import type { SessionSnapshot } from '../src/shared/contracts'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { workspaceProjectId } from '../src/renderer/src/lib/workspace-projects'
import { directoryIdentity } from '../src/shared/space-addresses'
import { topicContentSpaceId, topicContentZoneId } from '@agentmux/host/topic-categories'
import { readStyleSheet } from './helpers/styles'

const initial = useAppStore.getState()
const folder = (id: string, name: string, path: string) => ({ id, name, path, hostId: 'local', kind: 'folder' as const })
const alpha = folder('alpha', 'Alpha', _hygiene_fixturePath("work/alpha"))
const core = folder('core', 'Core', _hygiene_fixturePath("work/alpha/core"))
const beta = folder('beta', 'Beta', _hygiene_fixturePath("work/beta"))
const scratch = folder(SCRATCH_WORKSPACE_ID, 'Topics', _hygiene_fixturePath("topics"))
const topics = [
  { id: 'view:a', title: 'Harness archive', summary: 'Knowledge decisions', collaborators: [], directoryPath: _hygiene_fixturePath("topics/topic-a"), topicPath: _hygiene_fixturePath("topics/topic-a/topic.md") },
  { id: 'view:b', title: 'Release planning', summary: 'Ship the editor', collaborators: [], directoryPath: _hygiene_fixturePath("topics/topic-b"), topicPath: _hygiene_fixturePath("topics/topic-b/topic.md") }
]
const categories = ['Knowledge', 'Delivery'].map((title, i) => ({ categoryId: 'category-' + i, spaceId: 'category-space-' + i, title, hostId: 'local', directoryPath: _hygiene_fixturePath("topics/category-") + i, revision: 'original' }))
const groupKey = JSON.stringify(['local', _hygiene_fixturePath("work")])
const alphaKey = `project:${workspaceProjectId(alpha)}`
let root: Root
let container: HTMLDivElement
let original: ReturnType<typeof preserved>
const selectWorkspace = vi.fn(async () => {})
const openTopic = vi.fn(async () => true)
function preserved() {
  const state = useAppStore.getState()
  return { sessions: state.sessions, tabs: state.tabs, layouts: state.layouts, pinnedItems: state.pinnedItems, activeWorkspaceId: state.activeWorkspaceId, collapsed: state.collapsedProjectGroups }
}
function button(selector: string): HTMLButtonElement {
  const element = container.querySelector<HTMLButtonElement>(selector)
  expect(element, selector).not.toBeNull()
  expect(element!.tagName).toBe('BUTTON')
  return element!
}
async function search(value: string) {
  const input = container.querySelector<HTMLInputElement>('[aria-label="Find Spaces"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function key(target: HTMLElement, value: string) {
  await act(async () => target.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true })))
}
function visibleMessages() {
  // Happy DOM caches sibling styles across searches. Read the actual stylesheet
  // against each rendered tree. The native probe covers the live transitions.
  const style = document.createElement('style')
  style.textContent = readStyleSheet('./space-tree.css')
  document.head.append(style)
  try {
    return [...container.querySelectorAll<HTMLElement>('.space-tree-empty[role="status"]')]
      .filter(node => getComputedStyle(node).display !== 'none').map(node => node.textContent)
  } finally { style.remove() }
}
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.spyOn(api.workspaces, 'appearance').mockResolvedValue({ kind: 'directory', icon: null })
  vi.spyOn(api.scratch, 'listTopics').mockResolvedValue(topics)
  const sessions: SessionSnapshot[] = ['waiting', 'error', 'working', 'running', 'done'].map((state, index) => ({
    id: `agent-${index}`, label: `Agent ${index}`, agentSessionUpdatedAt: 1,
    kind: 'agent', providerId: 'codex', executorId: 'codex', hostId: 'local', workspacePath: alpha.path,
    capabilities: { terminal: true, timeline: 'streaming', permission: 'observe', providerResume: true, replyCorrelation: 'none' },
    createdAt: 1, updatedAt: 1, processState: 'running', latestOutputBytes: 0,
    status: { state: state as SessionSnapshot['status']['state'], source: 'native-hook', observedAt: Date.now() },
    // Native activity supplies the idle fact; a live process alone does not declare it.
    ...(state === 'running' ? { currentActivity: { state: 'idle' as const, source: 'native-hook' as const, providerId: 'codex',
      nativeSessionId: `native-${index}`, nativeTurnId: `turn-${index}`, sourceId: 'original-native-source', sequence: 1,
      run: { runId: `run-${index}` }, hookReceiptId: `native-receipt-${index}`, observedAt: Date.now() } } : {}),
    control: { kind: 'agent', hostId: 'local', agentSessionId: `agent-${index}`, run: { runId: `run-${index}` } }
  }))
  const tab = createWorkbenchTab('retained-tab', { regionId: 'retained-region', kind: 'agent', phase: 'attached', workspaceId: alpha.id, sessionId: sessions[0]!.id })
  useAppStore.setState({ config: { ...initial.config!, version: 9, hosts: [{ id: 'local', kind: 'local', label: 'Local' }], executors: {}, workspaces: [scratch, alpha, core, beta] }, sessions, tabs: { [tab.id]: tab }, layouts: { alpha: createWorkspaceLayout('main', [tab.id]) }, activeWorkspaceId: alpha.id, collapsedProjectGroups: {}, pinnedItems: { [SCRATCH_WORKSPACE_ID]: ['view:b'], [workspaceProjectId(core)]: ['dev'] }, scratchTopicOrder: [], workspaceFileRevisions: {}, selectWorkspace, openScratchTopic: openTopic,
    topicCategories: categories,
    spaceZoneBindings: Object.fromEntries(topics.map((topic, i) => [topicContentZoneId(scratch, topic), { workspaceId: scratch.id, spaceId: topicContentSpaceId(scratch, topic), zoneId: topicContentZoneId(scratch, topic), topicId: topic.id, contentKind: 'topic' as const, relations: { [categories[i]!.spaceId]: true as const } }])) })
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  await act(async () => root.render(createElement(WorkspaceSidebar)))
  original = preserved()
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.restoreAllMocks(); vi.clearAllMocks(); useAppStore.setState(initial, true) })

it('keeps the All Topics page current across focus moves until another overview opens', async () => {
  const overview = button('[data-space-nav="space:topics"]')
  const project = button('[data-space-nav="category-space-0"]')
  expect(overview.hasAttribute('aria-current')).toBe(false)
  await act(async () => overview.click())
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({
    spaceId: directoryIdentity(scratch.hostId, scratch.path), zoneId: null, workspaceId: scratch.id, topicId: null
  })
  await act(async () => project.focus())
  expect(document.activeElement).toBe(project)
  expect([...container.querySelectorAll('[aria-current="page"]')]).toEqual([overview])
  await act(async () => project.click())
  expect([...container.querySelectorAll('[aria-current="page"]')]).toEqual([project])
  const icon = overview.querySelector('.project-rail-row__icon')
  expect(icon).toBeTruthy()
  await act(async () => icon!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  expect([...container.querySelectorAll('[aria-current="page"]')]).toEqual([overview])
  expect(preserved().tabs).toBe(original.tabs)
  expect(preserved().layouts).toBe(original.layouts)
})

it.each(['space:topics', 'category-space-0'])('does not mark %s current while an original Zone is open', async id => {
  const overview = button(`[data-space-nav="${id}"]`)
  await act(async () => overview.click())
  const selection = useAppStore.getState().workbenchSpaceSelection!
  await act(async () => useAppStore.setState({ workbenchSpaceSelection: { ...selection, zoneId: 'original' } }))
  expect(overview.hasAttribute('aria-current')).toBe(false)
  await act(async () => useAppStore.setState({ workbenchSpaceSelection: { ...selection, sourceRuntimeId: 'other' } }))
  expect(overview.hasAttribute('aria-current')).toBe(false)
  await act(async () => useAppStore.setState({ workbenchSpaceSelection: selection }))
  expect(overview.getAttribute('aria-current')).toBe('page')
})

it('reveals matching descendants through all original disclosures and restores collapse, scroll, pins and healthy work', async () => {
  await act(async () => useAppStore.setState({ collapsedProjectGroups: { 'space:topics': true, 'space:folders': true, [groupKey]: true, [alphaKey]: true } }))
  original = preserved()
  const scroll = container.querySelector<HTMLElement>('.space-tree')!
  scroll.scrollTop = 37
  await search('core')
  expect([...container.querySelectorAll('[data-workspace-id]')].map((node) => node.getAttribute('data-workspace-id'))).toEqual(['alpha', 'core'])
  expect(visibleMessages()).toEqual([])
  expect(preserved()).toEqual(original)
  await search('decisions')
  expect([...container.querySelectorAll('[data-project-entry-space] strong')].map((node) => node.textContent)).toEqual(['Knowledge'])
  expect(container.querySelectorAll('.space-topic-row')).toHaveLength(0)
  const overview = button('[data-space-nav="space:topics"]')
  expect(overview.querySelector('small')).toBeNull()
  await search('Ship the editor')
  expect(button('[data-space-nav="topic:view:b"]').textContent).toContain('Release planning')
  expect(overview.querySelector('small')).toBeNull()
  expect(overview.disabled).toBe(false)
  await search('nothing-available')
  expect(visibleMessages()).toEqual(['No matches in loaded Spaces'])
  expect(container.querySelectorAll('[data-workspace-id]')).toHaveLength(0)
  await act(async () => button('[aria-label="Clear Space search"]').click())
  expect(document.activeElement).toBe(container.querySelector('[aria-label="Find Spaces"]'))
  expect(visibleMessages()).toEqual([])
  expect(container.querySelectorAll('.space-topic-row')).toHaveLength(0)
  expect(container.querySelectorAll('[data-workspace-id]')).toHaveLength(0)
  expect(scroll.scrollTop).toBe(37)
  expect(preserved()).toEqual(original)
  expect(selectWorkspace).not.toHaveBeenCalled()
  expect(openTopic).not.toHaveBeenCalled()
  expect(api.scratch.listTopics).toHaveBeenCalledTimes(1)
})

it('reports no matches only after a complete directory check and keeps the search through retry', async () => {
  const input = container.querySelector<HTMLInputElement>('[aria-label="Find Spaces"]')!
  input.focus()
  await act(async () => useAppStore.setState({ spaceZoneBindings: {} }))
  const originalNotice = visibleMessages()
  expect(originalNotice).toEqual([expect.stringContaining('Project not confirmed')])
  await search('Harness archive')
  expect(container.querySelector('.space-topic-row strong')?.textContent).toBe('Harness archive')
  expect(container.querySelector('.space-devices')!.childElementCount).toBe(0)
  expect(visibleMessages()).toEqual([])
  await search('Motes')
  expect(container.querySelector('.space-mote-row')).not.toBeNull()
  expect(container.querySelector('.space-devices')!.childElementCount).toBe(0)
  expect(visibleMessages()).toEqual([])
  vi.mocked(api.scratch.listTopics).mockRejectedValueOnce(new Error('Directory unavailable'))
  await act(() => useAppStore.getState().refreshScratchTopics(scratch.id, true))
  await search('nothing-available')
  expect(button('[data-space-nav="space:topics"]').textContent).toContain('Incomplete')
  expect(visibleMessages()).toEqual([])
  await act(async () => button('[aria-label="Retry Topic discovery"]').click())
  expect(input.value).toBe('nothing-available')
  expect(visibleMessages()).toEqual(['No matches in loaded Spaces'])
  await key(input, 'Escape')
  expect(input.value).toBe('')
  expect(document.activeElement).toBe(input)
  expect(visibleMessages()).toEqual(originalNotice)
})

it('moves through rendered objects, first/last and disclosure parents without activating them', async () => {
  const topics = button('[data-space-nav="space:folders"]')
  topics.focus()
  await key(topics, 'ArrowRight')
  expect(document.activeElement).toBe(button(`[data-space-nav='${groupKey}']`))
  await key(document.activeElement as HTMLElement, 'ArrowLeft')
  expect(document.activeElement?.getAttribute('data-space-expanded')).toBe('false')
  expect(document.activeElement?.querySelector('small')?.textContent).toBe('2')
  await key(document.activeElement as HTMLElement, 'ArrowLeft')
  expect(document.activeElement).toBe(topics)
  await key(topics, 'ArrowLeft')
  expect(container.querySelectorAll('[data-project-entry-space]')).toHaveLength(0)
  await key(topics, 'ArrowRight')
  await key(button(`[data-space-nav='${groupKey}']`), 'ArrowRight')
  expect(button(`[data-space-nav='${groupKey}']`).querySelector('small')).toBeNull()
  const projects = [...container.querySelectorAll<HTMLButtonElement>('[data-project-entry-space]')]
  const expected = [...categories.map(category => category.spaceId), ...[alpha, core, beta].map(workspaceProjectId)]
  expect(projects.map(row => row.dataset.projectEntrySpace).sort()).toEqual(expected.sort())
  for (const workspace of [alpha, core, beta]) {
    const row = button(`[data-workspace-id="${workspace.id}"]`).closest('[data-space-entry]')!
    expect(row.parentElement?.closest('[data-space-entry]')).toBeNull()
    expect(row.querySelector<HTMLButtonElement>('[data-project-entry-space]')?.dataset.projectEntrySpace).toBe(workspaceProjectId(workspace))
  }
  expect(container.querySelectorAll('.space-topic-row')).toHaveLength(0)
  const parentKey = JSON.stringify([scratch.hostId, scratch.path])
  const parent = button(`[data-space-nav='${parentKey}']`)
  await key(parent, 'ArrowRight')
  expect(document.activeElement?.getAttribute('data-space-nav')).toBe(categories[0]!.spaceId)
  await key(document.activeElement as HTMLElement, 'ArrowLeft')
  expect(document.activeElement).toBe(parent)
  await key(topics, 'End')
  expect(document.activeElement).toBe(button('[data-space-nav="topic:view:b"]'))
  for (const id of [categories[1]!.spaceId, categories[0]!.spaceId, parentKey, workspaceProjectId(beta)]) {
    await key(document.activeElement as HTMLElement, 'ArrowUp')
    expect(document.activeElement?.getAttribute('data-space-nav')).toBe(id)
  }
  await key(document.activeElement as HTMLElement, 'ArrowUp')
  expect(document.activeElement?.textContent).toContain('dev')
  await key(document.activeElement as HTMLElement, 'ArrowLeft')
  expect(document.activeElement).toBe(button('[data-workspace-id="core"]'))
  await key(document.activeElement as HTMLElement, 'Home')
  expect(document.activeElement).toBe(button('[data-space-nav="space:motes"]'))
  expect(selectWorkspace).not.toHaveBeenCalled()
  expect(openTopic).not.toHaveBeenCalled()
  expect(preserved().sessions).toEqual(original.sessions)
  expect(preserved().tabs).toEqual(original.tabs)
  expect(preserved().layouts).toEqual(original.layouts)
})

it('retains exact opening owners and leaves text editing keys in the find input', async () => {
  await search('harness')
  const input = container.querySelector<HTMLInputElement>('[aria-label="Find Spaces"]')!
  input.focus(); await key(input, 'End'); await key(input, 'ArrowDown')
  expect(document.activeElement).toBe(input)
  await act(async () => button('[data-space-nav="category-space-0"]').click())
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ spaceId: categories[0]!.spaceId, zoneId: null, topicId: null })
  expect(openTopic).not.toHaveBeenCalled()
  await key(input, 'Escape')
  expect(input.value).toBe('')
  await act(async () => button('[data-workspace-id="core"]').click())
  expect(selectWorkspace).toHaveBeenCalledExactlyOnceWith('core')
  expect(preserved().tabs).toBe(original.tabs)
  expect(preserved().layouts).toBe(original.layouts)
})

it('keeps pinned Topics reachable under their owning Category without restoring ordinary Topic leaves', async () => {
  const pinned = button('[data-space-nav="topic:view:b"]')
  expect(pinned.classList.contains('project-rail-row--pinned-child')).toBe(true)
  expect(pinned.dataset.spacePinOwner).toBe(SCRATCH_WORKSPACE_ID)
  expect(pinned.dataset.spaceParent).toBe('category-space-1')
  expect(container.querySelectorAll('.space-topic-row')).toHaveLength(0)

  const category = button('[data-space-nav="category-space-1"]')
  category.focus()
  await key(category, 'ArrowRight')
  expect(document.activeElement).toBe(pinned)
  await key(pinned, 'ArrowLeft')
  expect(document.activeElement).toBe(category)

  await search('release planning')
  expect(container.querySelector('[data-space-nav="topic:view:b"]')).not.toBeNull()
  expect(container.querySelector('[data-space-nav="category-space-1"]')).not.toBeNull()
  await search('harness')
  expect(container.querySelector('[data-space-nav="category-space-0"]')).not.toBeNull()
  expect(container.querySelector('[data-space-nav="topic:view:b"]')).toBeNull()
})

it('preserves both attention categories, full exact counts, and the same summary when the device folder section collapses', async () => {
  const metrics = container.querySelector('[data-workspace-id="alpha"]')!.closest('.project-rail-entry')!.querySelectorAll('.project-activity__metric')
  expect([...metrics].map((node) => node.className)).toEqual(['project-activity__metric project-activity__metric--needs-you', 'project-activity__metric project-activity__metric--error'])
  const summary = metrics[0]!.closest('.project-activity')!.getAttribute('aria-label')!
  expect(summary).toContain('1 Needs you · 1 Error · 1 Working · 1 Idle · 1 Completed')
  await act(async () => button('[data-folder-host="local"] [aria-label="Collapse Local"]').click())
  expect(container.querySelectorAll('[data-workspace-id]')).toHaveLength(0)
  expect(container.querySelector('[data-folder-host="local"] .space-section-heading .project-activity')!.getAttribute('aria-label')).toContain('1 Needs you · 1 Error · 1 Working · 1 Idle · 1 Completed')
  expect(preserved().sessions).toEqual(original.sessions)
  expect(preserved().tabs).toEqual(original.tabs)
})

it('does not leak a hidden child’s branch pins when its actual folder ancestor collapses', async () => {
  expect(button('[data-space-pin-owner]:not([data-space-pin-owner="__scratch__"])').textContent).toContain('dev')
  await act(async () => button('[aria-label="Collapse Alpha"]').click())
  expect(container.querySelector('[data-workspace-id="core"]')).toBeNull()
  expect(container.querySelector('[data-space-pin-owner]:not([data-space-pin-owner="__scratch__"])')).toBeNull()
  expect(container.querySelector('[data-space-nav="topic:view:b"]')).not.toBeNull()
  expect(preserved().pinnedItems).toEqual(original.pinnedItems)
})
