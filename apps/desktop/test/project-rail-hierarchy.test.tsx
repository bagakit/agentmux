// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { WorkspaceSidebar } from '../src/renderer/src/components/WorkspaceSidebar'
import { api } from '../src/renderer/src/lib/api'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots'
import { useAppStore } from '../src/renderer/src/store'
import { workspaceProjectId } from '../src/renderer/src/lib/workspace-projects'
import { directoryIdentity, originalTopicAddress } from '../src/shared/space-addresses'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'
import { qualityTopics, seedTopicNavigation, topicConfig, topicCategory, topicWorkspace } from './fixtures/topics-navigation-quality'

const initial = useAppStore.getState()
let root: Root | undefined
let container: HTMLDivElement | undefined

const alpha = { id: 'alpha', name: 'Alpha', hostId: 'local', path: fixturePath('work/alpha'), kind: 'folder' as const }
const core = { id: 'core', name: 'Core', hostId: 'local', path: fixturePath('work/alpha/core'), kind: 'folder' as const }
const beta = { id: 'beta', name: 'Beta', hostId: 'local', path: fixturePath('work/beta'), kind: 'folder' as const }
const solo = { id: 'solo', name: 'Solo', hostId: 'local', path: fixturePath('elsewhere/solo'), kind: 'folder' as const }
const groupKey = JSON.stringify(['local', fixturePath('work')])

function navigationRow(value: string): HTMLButtonElement {
  const row = [...container!.querySelectorAll<HTMLButtonElement>('button[data-space-nav]')]
    .find(node => node.dataset.spaceNav === value)
  expect(row, value).not.toBeUndefined()
  return row!
}

async function key(target: HTMLElement, value: string): Promise<void> {
  await act(async () => target.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true })))
}

async function search(query: string) {
  const input = container!.querySelector<HTMLInputElement>('[aria-label="Find Spaces"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, query)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function topicProject() {
  return [...container!.querySelectorAll<HTMLButtonElement>('[data-project-entry-space]')]
    .find(entry => entry.dataset.projectEntrySpace === topicCategory.spaceId)
}

function expectTopicCount(count: number | null) {
  const label = count === null ? 'Topic count unavailable' : `${count} ${count === 1 ? 'Topic' : 'Topics'}`
  const button = topicProject()
  expect(button?.getAttribute('aria-label')).toBe(`${topicCategory.title} overview · ${label}`)
  const value = button!.querySelector('.project-topic-overview')
  if (count === 0) expect(value).toBeNull()
  else expect(value?.textContent).toBe(String(count ?? '—'))
}

const pinned = qualityTopics[0]!
const zoneId = originalTopicAddress(topicWorkspace, pinned, {})!.zoneId
function projectPin() {
  return topicProject()!.closest('[data-space-folder]')!.querySelector<HTMLButtonElement>(`[aria-label="Open pinned Topic · ${pinned.title}"]`)
}

async function refresh(topics: typeof qualityTopics) {
  vi.mocked(api.scratch.listTopics).mockResolvedValueOnce(topics)
  await act(() => useAppStore.getState().refreshScratchTopics(topicWorkspace.id, true))
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  container?.remove()
  root = undefined
  container = undefined
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  useAppStore.setState(initial, true)
})

async function mount(): Promise<void> {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.spyOn(api.workspaces, 'appearance').mockResolvedValue({ kind: 'directory', icon: null })
  vi.spyOn(api.scratch, 'listTopics').mockResolvedValue(qualityTopics)
  seedTopicNavigation()
  useAppStore.setState({
    config: { ...topicConfig, workspaces: [...topicConfig.workspaces, alpha, core, beta, solo] },
    activeWorkspaceId: alpha.id, collapsedProjectGroups: {}, pinnedItems: {}, workspaceFileRevisions: {},
    projectGroups: [{ groupId: 'work-group', name: 'Work', projectIds: [workspaceProjectId(alpha), workspaceProjectId(beta)] }]
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root!.render(createElement(WorkspaceSidebar)))
}

it('renders a project with only Topics in the same tree as a registered folder and keeps its exact owner selection', async () => {
  await mount()
  const topicButton = topicProject()!
  const topicEntry = topicButton.closest<HTMLElement>('.project-rail-entry')!
  const topicShell = topicEntry.querySelector<HTMLElement>('.project-rail-row-shell')!
  const projectShell = container!.querySelector<HTMLElement>('[data-workspace-id="alpha"]')!.closest<HTMLElement>('.project-rail-row-shell')!
  expect(topicShell.style.getPropertyValue('--rail-depth')).toBe('1')
  expect(projectShell.style.getPropertyValue('--rail-depth')).toBe('2')
  expect(topicEntry.querySelector('.project-rail-row__icon')).not.toBeNull()
  expect(topicButton.classList.contains('project-rail-row')).toBe(true)
  expect(topicButton.getAttribute('aria-current')).toBeNull()
  await act(async () => topicButton.click())
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({
    spaceId: topicCategory.spaceId, zoneId: null, workspaceId: topicWorkspace.id, topicId: null
  })
})

it('keeps project query filtering and disclosure keyboard navigation on real rail rows', async () => {
  await mount()
  await search('Knowledge')
  expect(container!.querySelectorAll('[data-project-entry-space]')).toHaveLength(1)
  expect(container!.querySelectorAll('[data-workspace-id]')).toHaveLength(0)
  await search('')
  const group = navigationRow(groupKey)
  await act(async () => group.focus())
  await key(group, 'ArrowRight')
  expect(document.activeElement).toBe(container!.querySelector('[data-workspace-id="alpha"]'))
  await key(document.activeElement as HTMLElement, 'ArrowRight')
  await key(document.activeElement as HTMLElement, 'ArrowRight')
  expect(document.activeElement).toBe(container!.querySelector('[data-workspace-id="core"]'))
  await key(document.activeElement as HTMLElement, 'ArrowLeft')
  await key(document.activeElement as HTMLElement, 'ArrowLeft')
  await key(document.activeElement as HTMLElement, 'ArrowLeft')
  expect(document.activeElement).toBe(group)
})

it.each([
  ['file-ahead', { kind: 'mote' }, 'topic', 1],
  ['binding-ahead', { kind: 'topic' }, 'mote', 1],
  ['active Mote', { kind: 'mote', moteArchive: { state: 'active', version: 'current' } }, 'mote', 0],
  ['archived Mote', { kind: 'mote', moteArchive: { state: 'archived', version: 'saved' } }, 'mote', 0]
] as const)('keeps the Project count, pin and title search coherent for %s', async (_label, observed, contentKind, count) => {
  await mount()
  await act(async () => useAppStore.setState(state => ({
    spaceZoneBindings: { [zoneId]: { ...state.spaceZoneBindings[zoneId]!, contentKind } },
    pinnedItems: { [topicWorkspace.id]: [pinned.id] }
  })))
  await refresh([{ ...pinned, ...observed }])
  expectTopicCount(count)
  expect(projectPin() !== null).toBe(count === 1)
  await search(pinned.title)
  if (count === 0) expect(topicProject()).toBeUndefined()
  else {
    expectTopicCount(1)
    expect(projectPin()).not.toBeNull()
  }
})

it('keeps confirmed Project counts through local, other Project and Mote detail errors', async () => {
  await mount()
  const other = qualityTopics[1]!
  const otherZone = originalTopicAddress(topicWorkspace, other, {})!.zoneId
  const otherSpace = directoryIdentity(beta.hostId, beta.path)
  await act(async () => useAppStore.setState(state => ({
    spaceZoneBindings: {
      [zoneId]: state.spaceZoneBindings[zoneId]!,
      [otherZone]: { ...state.spaceZoneBindings[otherZone]!, spaceId: otherSpace, relations: { [otherSpace]: true, [topicCategory.spaceId]: false } }
    },
    pinnedItems: { [topicWorkspace.id]: [pinned.id] }
  })))
  for (const topics of [
    [{ ...pinned, readError: 'Topic details unavailable' }, other],
    [pinned, { ...other, readError: 'Other Topic details unavailable' }],
    [pinned, { ...qualityTopics[2]!, kind: 'mote' as const, motePersonalityIssue: 'Personality unavailable' }]
  ]) {
    await refresh(topics)
    expect(useAppStore.getState().scratchTopicSnapshots[topicWorkspace.id]?.error).toContain('unavailable')
    expectTopicCount(1)
    expect(projectPin()).not.toBeNull()
  }
})

it('keeps the known pinned Topic openable during discovery failure and restores the count after retry', async () => {
  await mount()
  await act(async () => useAppStore.setState({ pinnedItems: { [topicWorkspace.id]: [pinned.id] }, workbenchSpaceSelection: null }))
  const read = vi.spyOn(api.scratch, 'readTopic').mockResolvedValue(pinned)
  vi.mocked(api.scratch.listTopics).mockRejectedValueOnce(new Error('Directory unavailable'))
  await act(() => useAppStore.getState().refreshScratchTopics(topicWorkspace.id, true))
  expectTopicCount(null)
  const overview = navigationRow('space:topics')
  expect(overview.querySelector('small')?.textContent).toBe('Incomplete')
  expect(overview.disabled).toBe(false)
  await search('No retained topic matches this phrase')
  expect(overview.querySelector('small')?.textContent).toBe('Incomplete')
  expect(container!.querySelector('.space-motes-section .space-tree-empty')).toBeNull()
  expect(container!.querySelector<HTMLButtonElement>('[aria-label="Retry Topic discovery"]')?.disabled).toBe(false)
  await search(pinned.title)
  expectTopicCount(null)
  expect(container!.querySelector('.space-topic-row strong')?.textContent).toBe(pinned.title)
  await act(async () => projectPin()!.click())
  expect(read).toHaveBeenCalledWith(topicWorkspace.id, pinned.id)
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({
    spaceId: topicCategory.spaceId, zoneId, workspaceId: topicWorkspace.id, topicId: pinned.id
  })
  expectTopicCount(null)
  const retry = container!.querySelector<HTMLButtonElement>('[aria-label="Retry Topic discovery"]')!
  expect(retry.title).toContain('Directory unavailable')
  vi.mocked(api.scratch.listTopics).mockResolvedValueOnce([pinned])
  await act(async () => retry.click())
  expectTopicCount(1)
  expect(container!.querySelector('[aria-label="Retry Topic discovery"]')).toBeNull()
  expect(overview.querySelector('small')?.textContent).toBe('1 shown')
  await search('No retained topic matches this phrase')
  expect(overview.querySelector('small')).toBeNull()
  expect(overview.getAttribute('aria-description')).toBeNull()
  expect(overview.disabled).toBe(false)
  await search('')
  expect(overview.querySelector('small')?.textContent).toBe('1')
})

it('retries the entire directory while an older single Topic read is still pending', async () => {
  await mount()
  const list = vi.mocked(api.scratch.listTopics)
  list.mockRejectedValueOnce(new Error('Directory unavailable'))
  await act(() => useAppStore.getState().refreshScratchTopics(topicWorkspace.id, true))
  let release!: () => void
  vi.spyOn(api.scratch, 'readTopic').mockImplementationOnce(() =>
    new Promise(resolve => { release = () => resolve(qualityTopics[1]!) }))
  let single!: Promise<void>
  await act(async () => { single = useAppStore.getState().refreshScratchTopics(topicWorkspace.id, true, qualityTopics[1]!.id) })
  list.mockClear().mockResolvedValueOnce([pinned])
  const retry = container!.querySelector<HTMLButtonElement>('[aria-label="Retry Topic discovery"]')!
  try {
    expect(retry.getAttribute('aria-busy')).toBe('true')
    await act(async () => retry.click())
    expect(list).toHaveBeenCalledExactlyOnceWith(topicWorkspace.id)
    expectTopicCount(1)
    expect(retry.isConnected).toBe(false)
  } finally {
    await act(async () => { release(); await single })
  }
  expectTopicCount(1)
  expect(useAppStore.getState().scratchTopicSnapshots[topicWorkspace.id]?.topics).toEqual([pinned])
})

it('distinguishes missing, pending and foreign directories from a confirmed empty Project', async () => {
  await mount()
  const snapshot = useAppStore.getState().scratchTopicSnapshots[topicWorkspace.id]!
  await act(async () => useAppStore.setState({ pinnedItems: { [topicWorkspace.id]: [pinned.id] }, scratchTopicSnapshots: {} }))
  expectTopicCount(null)
  for (const change of [{ topics: null, reading: true }, { scope: scratchTopicsScope(beta) }]) {
    await act(async () => useAppStore.setState({ scratchTopicSnapshots: { [topicWorkspace.id]: { ...snapshot, ...change } } }))
    expectTopicCount(null)
    expect(projectPin()).toBeNull()
  }
  await refresh([])
  expectTopicCount(0)
})

it('reuses Project membership across search and directory status changes until a new publication', async () => {
  await mount()
  const { scratchTopicSnapshots, spaceZoneBindings } = useAppStore.getState()
  const snapshot = scratchTopicSnapshots[topicWorkspace.id]!
  let reads = 0
  const relations = { get [topicCategory.spaceId]() { reads++; return true } }
  await act(async () => useAppStore.setState({
    spaceZoneBindings: Object.fromEntries(Object.entries(spaceZoneBindings).map(([zone, binding]) => [zone, { ...binding, relations }]))
  }))
  expectTopicCount(qualityTopics.length)
  expect(reads).toBeGreaterThan(0)
  reads = 0
  await search(pinned.title)
  await act(async () => useAppStore.setState({ scratchTopicSnapshots: { [topicWorkspace.id]: { ...snapshot, reading: true } } }))
  expectTopicCount(qualityTopics.length)
  await act(async () => useAppStore.setState({
    scratchTopicSnapshots: { [topicWorkspace.id]: { ...snapshot, discoveryError: 'Incomplete scan' } }
  }))
  expectTopicCount(null)
  expect(reads).toBe(0)
  await refresh([pinned])
  expectTopicCount(1)
  expect(reads).toBeGreaterThan(0)
})

it('keeps filtered disclosure parents reachable without suggesting a collapse action', async () => {
  await mount()
  const saved = useAppStore.getState().collapsedProjectGroups
  for (const [query, parent, child] of [
    ['Mote', 'space:motes', 'topic:launcher:leader'],
    ['Work', 'space:project-groups', 'project-group:work-group']
  ] as const) {
    await search(query)
    const heading = navigationRow(parent)
    const row = navigationRow(child)
    expect(heading.getAttribute('aria-disabled')).toBe('true')
    expect(heading.getAttribute('aria-expanded')).toBe('true')
    expect(heading.getAttribute('aria-description')).toContain('Clear search to collapse')
    expect(heading.title).toBe('Clear search to collapse')
    expect(navigationRow('space:topics').getAttribute('aria-disabled')).toBeNull()
    await act(async () => heading.click())
    expect(useAppStore.getState().collapsedProjectGroups).toEqual(saved)
    row.focus()
    await key(row, 'ArrowLeft')
    expect(document.activeElement).toBe(heading)
    await key(heading, 'ArrowRight')
    expect(document.activeElement).toBe(row)
    await search('')
    expect(heading.getAttribute('aria-disabled')).toBeNull()
    expect(heading.title).toBe('')
    await act(async () => heading.click())
    expect(row.isConnected).toBe(false)
    await act(async () => heading.click())
    expect(navigationRow(child)).toBeDefined()
  }
})

it('keeps an automatic directory group’s own icon, identity and disclosure alongside manual project groups', async () => {
  await mount()
  expect(container!.querySelector('[aria-label="Project groups"]')).not.toBeNull()
  expect(container!.querySelector('[data-project-group="work-group"]')).not.toBeNull()
  expect([...container!.querySelectorAll<HTMLElement>('[data-project-group-member]')]
    .some(node => node.dataset.projectGroupMember === workspaceProjectId(alpha))).toBe(true)
  const group = navigationRow(groupKey)
  expect(group.className).toContain('project-rail-group__header')
  expect(group.getAttribute('aria-label')).toContain('2 projects')
  expect(group.getAttribute('aria-expanded')).toBe('true')
  expect(group.dataset.spaceIconTarget).toBe(groupKey)
  await act(async () => useAppStore.setState({ spaceObjectIcons: { [groupKey]: 'book' } }))
  expect(group.querySelector('[data-space-icon="book"]')).not.toBeNull()
  expect(group.closest('[data-space-entry]')?.querySelector('[aria-label="Actions for directory group work"]')).not.toBeNull()
  expect(container!.querySelectorAll('[data-workspace-id]')).toHaveLength(4)
  await act(async () => group.click())
  expect(group.querySelector('[data-space-icon="book"]')).not.toBeNull()
  expect(container!.querySelectorAll('[data-workspace-id]')).toHaveLength(1)
  expect(container!.querySelector('[data-workspace-id="solo"]')).not.toBeNull()
  expect(container!.querySelector('[data-workspace-id="beta"]')).toBeNull()
})
