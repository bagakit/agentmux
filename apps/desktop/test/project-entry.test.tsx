// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { directoryIdentity } from '../src/shared/space-addresses'
import { WorkspaceTopicsPanel } from '../src/renderer/src/components/WorkspaceTopicsPanel'
import { WorkspaceSidebar } from '../src/renderer/src/components/WorkspaceSidebar'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { composerDOM } from './helpers/composer-dom-fixture'
import { qualityTopics, seedTopicNavigation, topicCategory, topicConfig, topicWorkspace } from './fixtures/topics-navigation-quality'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots'

const dom = composerDOM()

it('shows each original project once under its device and preserves member bindings and active drafts', async () => {
  const { selection } = seedTopicNavigation()
  const other = { ...topicCategory, spaceId:'unreadable-project', hostId:'former-host',
    readError:'Original metadata unavailable' }
  const folder = { id:'code', name:topicCategory.title, hostId:'local', path:fixturePath('existing/repo'), kind:'folder' as const }
  const bindings = Object.entries(useAppStore.getState().spaceZoneBindings)
  const [first, binding] = bindings[0]!
  const [second, next] = bindings[1]!
  useAppStore.setState({ config: { ...topicConfig, workspaces: [...topicConfig.workspaces, folder] },
    topicCategories:[topicCategory, other], spaceZoneBindings:{ ...Object.fromEntries(bindings),
      [first]:{ ...binding,relations:{...binding.relations,[other.spaceId]:true} }, [second]:{ ...next,relations:{} } } })
  vi.spyOn(api.scratch, 'listTopics').mockResolvedValue(qualityTopics)
  const mutate = vi.spyOn(api.topics,'call')
  const before = useAppStore.getState()
  await dom.render(<WorkspaceSidebar />)
  const entries = [...dom.container.querySelectorAll<HTMLButtonElement>('[data-project-entry-space]')]
  const directoryId = directoryIdentity(folder.hostId, folder.path)
  expect(entries.map(node=>node.dataset.projectEntrySpace).sort()).toEqual([topicCategory.spaceId,other.spaceId,directoryId].sort())
  const folderOverview = entries.find(node => node.dataset.projectEntrySpace === directoryId)!
  expect(folderOverview.getAttribute('aria-label')).toBe('Product research overview · 0 Topics')
  expect(folderOverview.textContent).toBe('')
  expect(folderOverview.querySelector('svg')).not.toBeNull()
  expect(folderOverview.disabled).toBe(false)
  expect(folderOverview.tabIndex).toBe(0)
  expect(dom.container.querySelectorAll('[data-folder-host="local"] [data-workspace-id="code"]')).toHaveLength(1)
  const row = entries.find(node=>node.dataset.projectEntrySpace===topicCategory.spaceId)!
  expect(row.closest('[data-folder-host]')?.getAttribute('data-folder-host')).toBe('local')
  expect(row.querySelector('strong')?.textContent).toBe('Product research')
  expect(row.querySelector('.project-topic-overview')?.textContent).toBe('7')
  expect(row.getAttribute('aria-label')).toBe('Product research overview · 7 Topics')
  const remote = entries.find(node=>node.dataset.projectEntrySpace===other.spaceId)!
  expect(remote.closest('[data-folder-host]')?.getAttribute('data-folder-host')).toBe(other.hostId)
  expect(remote.querySelector('strong')?.textContent).toBe('Product research')
  expect(remote.querySelector('.project-topic-overview')?.textContent).toBe('1')
  expect(remote.getAttribute('aria-label')).toBe('Product research overview · 1 Topic')
  expect(remote.dataset.spaceNav).not.toBe(row.dataset.spaceNav)
  expect(dom.container.textContent).toContain(other.readError)
  expect(dom.container.textContent).toContain('Project not confirmed for 1 Topic')
  expect(dom.container.querySelector('[aria-label="All Topics overview"] small')?.textContent).toBe(String(qualityTopics.length))
  expect(useAppStore.getState().workbenchSpaceSelection).toEqual(selection)
  await act(async () => folderOverview.click())
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ spaceId: directoryId, zoneId: null, topicId: null })
  await act(async () => row.click())
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ spaceId: topicCategory.spaceId, zoneId: null, topicId: null })
  await act(async () => remote.click())
  const state = useAppStore.getState()
  expect(state.workbenchSpaceSelection).toMatchObject({ spaceId:other.spaceId,zoneId:null,topicId:null })
  for (const key of ['tabs','layouts','agentComposerDrafts','sessions','spaceZoneBindings','topicCategories'] as const)
    expect(state[key]).toBe(before[key])
  expect(mutate).not.toHaveBeenCalled()
})

it('keeps one device row with both actions when a managed Project directory is opened as a folder', async () => {
  seedTopicNavigation()
  const folder = { ...topicWorkspace, id: 'local-project', name: 'Product folder', path: topicCategory.directoryPath }
  const sibling = { ...folder, id: 'sibling', name: topicCategory.title, path: fixturePath('existing/repo') }
  const appearance = vi.spyOn(api.spaceObjects, 'appearance').mockResolvedValue({ local: true, icon: null })
  const selectWorkspace = vi.fn<ReturnType<typeof useAppStore.getState>['selectWorkspace']>().mockResolvedValue(undefined)
  useAppStore.setState({ config: { ...topicConfig, workspaces: [...topicConfig.workspaces, folder, sibling] },
    selectWorkspace, pinnedItems: { [topicWorkspace.id]: [qualityTopics[0]!.id] } })
  vi.spyOn(api.scratch, 'listTopics').mockResolvedValue(qualityTopics)
  await dom.render(<WorkspaceSidebar />)
  const row = () => dom.container.querySelector<HTMLButtonElement>('[data-workspace-id="local-project"]')!
  const overview = () => dom.container.querySelector<HTMLButtonElement>('[data-project-entry-space]')!
  const entry = row().closest('[data-space-entry]')!
  expect(entry.contains(overview())).toBe(true)
  expect(row().querySelector('small')?.textContent).toContain('product')
  expect(dom.container.querySelector('[data-workspace-id="sibling"] small')?.textContent).toContain('repo')
  expect(appearance).toHaveBeenCalledWith({
    kind: 'category', categoryId: topicCategory.categoryId, objectKey: topicCategory.spaceId
  })
  expect(overview().getAttribute('aria-label')).toContain(topicCategory.title)
  expect(entry.querySelector('[data-monogram]')?.textContent).toBe('P')
  expect(dom.container.querySelectorAll('[data-space-pin-owner]')).toHaveLength(1)
  expect(row().closest('.project-rail-folder-block--pinned')?.querySelector('[data-space-pin-owner]')).toBeTruthy()
  await act(async () => row().click())
  expect(selectWorkspace).toHaveBeenCalledWith(folder.id)
  await act(async () => overview().click())
  expect([...entry.querySelectorAll('[aria-current="page"]')]).toEqual([overview()])
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ spaceId: topicCategory.spaceId, zoneId: null })
  const input = dom.container.querySelector<HTMLInputElement>('[aria-label="Find Spaces"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Shared language')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(row().closest('[data-space-entry]')?.contains(overview())).toBe(true)
  expect(row().closest('.project-rail-folder-block--pinned')).toBeNull()
  expect(selectWorkspace).toHaveBeenCalledTimes(1)
  await act(async () => useAppStore.setState({ config: topicConfig }))
  expect(row()).toBeNull()
  expect(overview().dataset.spaceNav).toBe(topicCategory.spaceId)
  expect(overview().hasAttribute('data-workspace-id')).toBe(false)
})

it('does not send a retained remote project ID to the local Topic writer', async () => {
  seedTopicNavigation()
  const remote = { ...topicCategory, hostId: 'external', spaceId: 'external-project' }
  useAppStore.setState({ topicCategories: [topicCategory, remote] })
  const create = vi.spyOn(useAppStore.getState(), 'createScratchTopic')
  vi.spyOn(api.scratch, 'listTopics').mockResolvedValue(qualityTopics)
  await dom.render(<WorkspaceTopicsPanel workspace={topicWorkspace} categorySpaceId={remote.spaceId} onRevealDirectory={vi.fn()} />)
  const button = dom.container.querySelector<HTMLButtonElement>('[aria-label="Create new Topic"]')!
  expect(dom.container.textContent).toContain('original device')
  expect(button.disabled).toBe(true)
  await act(async () => button.click())
  expect(create).not.toHaveBeenCalled()
})

it('keeps pinned Topic context actions on the Topic owner', async () => {
  seedTopicNavigation()
  useAppStore.setState({ pinnedItems: { [topicWorkspace.id]: [qualityTopics[0]!.id] } })
  vi.spyOn(api.scratch, 'listTopics').mockResolvedValue(qualityTopics)
  await dom.render(<WorkspaceSidebar />)
  const topicRow = dom.container.querySelector(`[data-space-nav="topic:${qualityTopics[0]!.id}"]`)!
  await act(async () => topicRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })))
  expect(document.body.textContent).toContain('Unpin Topic')
  expect(document.body.textContent).not.toContain('Rename project…')
  const projectRow = dom.container.querySelector('[data-project-entry-space]')!
  await act(async () => projectRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })))
  expect(document.body.textContent).toContain('Rename project…')
})

it.each(['ContextMenu', 'F10'] as const)('opens the pinned Topic menu from %s keyboard navigation', async key => {
  seedTopicNavigation()
  useAppStore.setState({ pinnedItems: { [topicWorkspace.id]: [qualityTopics[0]!.id] } })
  vi.spyOn(api.scratch, 'listTopics').mockResolvedValue(qualityTopics)
  await dom.render(<WorkspaceSidebar />)
  const topicRow = dom.container.querySelector<HTMLButtonElement>(`[data-space-nav="topic:${qualityTopics[0]!.id}"]`)!
  await act(async () => {
    topicRow.focus()
    topicRow.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, shiftKey: key === 'F10', bubbles: true, cancelable: true }))
  })
  expect(document.body.textContent).toContain('Unpin Topic')
  expect(document.body.textContent).not.toContain('Rename project…')
})

it('returns focus to a surviving pinned Topic after unpinning from its menu', async () => {
  seedTopicNavigation()
  useAppStore.setState({ pinnedItems: { [topicWorkspace.id]: [qualityTopics[0]!.id, qualityTopics[1]!.id] } })
  vi.spyOn(api.scratch, 'listTopics').mockResolvedValue(qualityTopics)
  await dom.render(<WorkspaceSidebar />)
  const first = dom.container.querySelector<HTMLButtonElement>(`[data-space-nav="topic:${qualityTopics[0]!.id}"]`)!
  await act(async () => first.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })))
  const unpin = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent?.trim() === 'Unpin Topic')!
  await act(async () => unpin.click())
  await vi.waitFor(() => {
    expect(dom.container.querySelector(`[data-space-nav="topic:${qualityTopics[0]!.id}"]`)).toBeNull()
    expect(document.activeElement).toBe(dom.container.querySelector(`[data-space-nav="topic:${qualityTopics[1]!.id}"]`))
  })
})

it('keeps the project Topic count unknown while directory discovery is pending', async () => {
  seedTopicNavigation()
  useAppStore.setState({ scratchTopicSnapshots: {
    [topicWorkspace.id]: { scope: scratchTopicsScope(topicWorkspace), revision: 1, topics: null, error: null, reading: true }
  } })
  let resolveTopics: ((topics: typeof qualityTopics) => void) | undefined
  vi.spyOn(api.scratch, 'listTopics').mockImplementation(() => new Promise(resolve => { resolveTopics = resolve }))
  await dom.render(<WorkspaceSidebar />)
  const row = dom.container.querySelector('[data-project-entry-space]')!
  expect(row.querySelector('.project-topic-overview')?.textContent).toBe('—')
  expect(row.getAttribute('aria-label')).toContain('Topic count unavailable')
  const overview = dom.container.querySelector<HTMLButtonElement>('[aria-label="All Topics overview"]')!
  expect(overview.querySelector('small')?.textContent).toBe('Checking…')
  expect(overview.disabled).toBe(false)
  await act(async () => resolveTopics?.([]))
  await vi.waitFor(() => expect(row.getAttribute('aria-label')).toContain('0 Topics'))
  expect(row.querySelector('.project-topic-overview')).toBeNull()
  expect(overview.querySelector('small')).toBeNull()
  expect(overview.disabled).toBe(false)
})

it('opens the requested namesake project and its known pinned Topic during incomplete discovery', async () => {
  seedTopicNavigation()
  const known = qualityTopics[0]!
  const other = { ...topicCategory, categoryId: 'other', spaceId: 'other-project', directoryPath: fixturePath('other') }
  const open = vi.fn(async () => true)
  useAppStore.setState({ topicCategories: [other, topicCategory], openScratchTopic: open, workbenchSpaceSelection: null,
    pinnedItems: { [topicWorkspace.id]: [known.id] },
    scratchTopicSnapshots: { [topicWorkspace.id]: { scope: scratchTopicsScope(topicWorkspace), revision: 1,
      topics: [known], error: 'Incomplete scan', discoveryError: 'Incomplete scan', reading: false } } })
  await dom.render(<WorkspaceSidebar />)
  const overview = [...dom.container.querySelectorAll<HTMLButtonElement>('[data-project-entry-space]')].find(button => button.dataset.projectEntrySpace === topicCategory.spaceId)!
  expect(overview.getAttribute('aria-label')).toContain('Topic count unavailable')
  expect(dom.container.querySelector('[aria-label="All Topics overview"] small')?.textContent).toBe('Incomplete')
  await act(async () => overview.click())
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ spaceId: topicCategory.spaceId, topicId: null })
  await dom.click(`[data-space-nav="topic:${known.id}"]`)
  expect(open).toHaveBeenCalledExactlyOnceWith(known.id, topicWorkspace.id, { displaySpaceId: topicCategory.spaceId })
})
