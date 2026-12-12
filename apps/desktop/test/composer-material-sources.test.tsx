// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { createWorkspaceLayout } from '@agentmux/layout'
import { addProjectTopic, projectTopicZoneId } from '@agentmux/core/spatial-graph'
import { emptyNotebookState, type NotebookLibrarySnapshot } from '@agentmux/core/notebook-catalog'
import { formatAmuxObjectLink } from '@agentmux/core/sharing'
import { expandSemanticReferences } from '@agentmux/client-ui/composer-semantic-reference'
import { api } from '../src/renderer/src/lib/api'
import { useComposerMaterialSources } from '../src/renderer/src/lib/composer-material-sources'
import { desktopBindingsFromSpatial, desktopSpatialGraph } from '../src/renderer/src/lib/desktop-spatial-state'
import { directoryIdentity, workspaceZoneId } from '../src/shared/space-addresses'
import { useAppStore } from '../src/renderer/src/store'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const workspace = composerConfig.workspaces[0]!
const spaceId = directoryIdentity(workspace.hostId, workspace.path)
const topicId = '23456789ABCD'
const resource = { hostId: workspace.hostId, workspaceId: workspace.id, workspacePath: workspace.path, path: 'release.recall.md' }
const noteId = 'release:1'
const libraryId = 'original library'
function library(n = 1): NotebookLibrarySnapshot {
  const state = emptyNotebookState()
  for (let i = 0; i < n; i++) {
    const id = 'release:' + (i + 1)
    state.pages[id] = { noteId: id, notebookId: 'work', parentNoteId: null, title: 'Plan ' + i,
      resource: i ? { ...resource, path: i + '.recall.md' } : resource, createdAt: 1, updatedAt: i, sources: [], topics: [] }
  }
  return { libraryId, state }
}
const observed = { noteId, status: 'read' as const, actualNoteId: noteId, revision: 'note-v1', content: 'private note body',
  libraryId, resource, blockIds: [] }
const page = (id: string, navigationId: string) => ({ id, source: 'embedded' as const, workspaceId: workspace.id,
  status: 'ready' as const, title: 'Plan', navigationId, url: 'https://example.org/path?token=private', capabilities: [] })
const capsule = {
  record: { title: 'Plan', revision: 7, capsuleId: 'cap-1', storageMode: 'managed' as const, mode: 'isolated' as const,
    sourcePath: 'source', contentRoot: 'saved', entry: 'index.html', routing: 'file' as const, theme: 'none' as const,
    port: 9000, createdAt: 0, updatedAt: 1 }, content: { status: 'available' as const, observedAt: 1 },
  endpoint: { status: 'available' as const, url: 'http://127.0.0.1:9000', port: 9000, instanceId: 'instance', observedAt: 1 }, issues: []
}
let result: ReturnType<typeof useComposerMaterialSources>
function Reader({ query = '', active = true, scope = 'agent', host = 'local' }: { query?: string; active?: boolean; scope?: string; host?: string }) {
  result = useComposerMaterialSources({ active, scope, workspace, recipientHostId: host, query })
  return <>{result.feedback}</>
}
function item(group: string) {
  const found = result.items.find(entry => entry.group === group)
  expect(found, 'available groups: ' + result.items.map(entry => entry.group).join(', ')).toBeTruthy()
  return found!
}

beforeEach(() => {
  useAppStore.setState({ config: composerConfig, activeWorkspaceId: workspace.id, hostTransports: {},
    layouts: { [workspace.id]: createWorkspaceLayout('group') }, tabs: {}, spaceZoneBindings: {}, workbenchSpaceSelection: null,
    scratchTopicSnapshots: {}, topicCategories: [], projectGroups: [] })
  vi.spyOn(api.notebooks, 'readLibrary').mockResolvedValue(library())
  vi.spyOn(api.notebooks, 'content').mockResolvedValue(observed)
  vi.spyOn(api.browser, 'listTargets').mockResolvedValue({ targets: [page('tab-a', 'nav-a'), page('tab-b', 'nav-b')], coverage: 'complete' })
  vi.spyOn(api.capsules, 'call').mockResolvedValue({ capsules: [capsule], issues: [] })
})

it('keeps Browser, Capsule, Notebook, project and Topic identities distinct through draft expansion', async () => {
  const graph = addProjectTopic(desktopSpatialGraph(useAppStore.getState(), []), { spaceId, topicId, title: 'Plan',
    sourceZoneId: workspaceZoneId(spaceId, workspace.id), expectedRevision: 1 })
  useAppStore.setState({ spaceZoneBindings: desktopBindingsFromSpatial(graph, composerConfig) })
  await dom.render(<Reader />)
  const pages = result.items.filter(entry => entry.group === 'Browser')
  expect(pages).toHaveLength(2)
  expect(new Set(pages.map(entry => entry.description)).size).toBe(2)
  const body = result.items.map(entry => expandSemanticReferences(entry.insertText!)).join(' ')
  expect(body).toContain('"browserId":"tab-a","navigationId":"nav-a"')
  expect(body).toContain('"browserId":"tab-b","navigationId":"nav-b"')
  expect(body).not.toContain('token=private')
  expect(body).toContain('amux://capsule/cap-1')
  expect(body).toContain('"expectedRevision":7')
  expect(body).not.toContain('127.0.0.1')
  expect(body).toContain('amux://space/' + encodeURIComponent(spaceId))
  expect(body).toContain('amux://zone/' + encodeURIComponent(projectTopicZoneId(topicId)))
  expect(body).toContain('"topicId":"' + topicId + '"')
  expect(api.notebooks.content).not.toHaveBeenCalled()
  const note = expandSemanticReferences(await item('Recall').resolveInsertText!())
  expect(api.notebooks.content).toHaveBeenCalledWith(noteId, { libraryId })
  expect(note).toContain('amux://recall/release%3A1?library=original%20library')
  expect(note).toContain('"revision":"note-v1"')
  expect(note).not.toContain(observed.content)
})

it('filters even beyond the visible window without scanning bodies or reloading on each typed key', async () => {
  vi.mocked(api.notebooks.readLibrary).mockResolvedValue(library(300))
  const topics = vi.spyOn(api.topics, 'call')
  const stop = vi.fn()
  vi.spyOn(api.browser, 'onTargetsChanged').mockReturnValue(stop)
  await dom.render(<Reader active={false} />)
  for (const fn of [api.notebooks.readLibrary, api.capsules.call, api.browser.listTargets]) expect(fn).not.toHaveBeenCalled()
  await dom.render(<Reader />)
  expect(result.items.filter(entry => entry.group === 'Recall')).toHaveLength(30)
  expect(dom.container.textContent).toContain('Type more')
  for (const query of ['p', 'pl', 'plan', 'plan 0']) await dom.render(<Reader query={query} />)
  expect(result.items.map(entry => entry.label)).toEqual(['Plan 0'])
  for (const fn of [api.notebooks.readLibrary, api.capsules.call, api.browser.listTargets]) expect(fn).toHaveBeenCalledOnce()
  expect(api.notebooks.content).not.toHaveBeenCalled()
  expect(topics).not.toHaveBeenCalled()
  await dom.render(<Reader active={false} />)
  expect(stop).toHaveBeenCalledOnce()
  expect(result.items).toHaveLength(0)
  expect(result.feedback).toBeNull()
})

it('refuses a substituted Note and never treats an unpinned remote receiver as the local Desktop', async () => {
  await dom.render(<Reader host="remote" />)
  expect(item('Browser').unavailableReason).toBeTruthy()
  expect(item('Capsule').insertText).toBeUndefined()
  for (const changed of [{ libraryId: 'other' }, { actualNoteId: 'other' }, { resource: { ...resource, hostId: 'remote' } }]) {
    vi.mocked(api.notebooks.content).mockResolvedValue({ ...observed, ...changed })
    await expect(item('Recall').resolveInsertText!()).rejects.toThrow('selected library')
  }
})

it('uses the originating Browser route for a mounted Capsule, not the same-named local page', async () => {
  const objectLink = formatAmuxObjectLink({ kind: 'host', alias: 'remote', runtimeId: 'runtime-abc', resource: { kind: 'capsule', capsuleId: 'cap-1' } })
  vi.mocked(api.browser.listTargets).mockResolvedValue({ targets: [{ ...page('carrier', 'nav'), objectLink }], coverage: 'complete' })
  const remote = vi.spyOn(api.capsulePages, 'call').mockResolvedValue({ ...capsule, record: { ...capsule.record, revision: 13 } })
  await dom.render(<Reader />)
  const candidates = result.items.filter(entry => entry.group === 'Capsule')
  expect(candidates).toHaveLength(2)
  const mounted = candidates.find(entry => entry.resolveInsertText)!
  const text = expandSemanticReferences(await mounted.resolveInsertText!())
  expect(text).toContain(objectLink)
  expect(text).toContain('"expectedRevision":13')
  expect(remote).toHaveBeenCalledWith('carrier', 'capsule.inspect', { capsuleId: 'cap-1' })
})

it('isolates errors, retries only the failed source, discards late replies from the previous draft', async () => {
  let release!: (value: NotebookLibrarySnapshot) => void
  vi.mocked(api.notebooks.readLibrary).mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
  await dom.render(<Reader scope="old" />)
  vi.mocked(api.notebooks.readLibrary).mockRejectedValueOnce(new Error('offline'))
  await dom.render(<Reader scope="new" />)
  expect(dom.container.textContent).toContain('offline')
  expect(item('Capsule').label).toBe('Plan')
  await dom.click('button')
  await act(async () => release({ ...library(), libraryId: 'stale' }))
  expect(expandSemanticReferences(item('Recall').insertText!)).toContain('original%20library')
  expect(api.capsules.call).toHaveBeenCalledTimes(2)
  expect(api.notebooks.readLibrary).toHaveBeenCalledTimes(3)
})

it('discards a previous navigation even when a title, a URL and a Browser ID are reused', async () => {
  let refresh!: () => void
  vi.spyOn(api.browser, 'onTargetsChanged').mockImplementation(callback => { refresh = callback; return () => {} })
  await dom.render(<Reader query="tab-a" />)
  expect(expandSemanticReferences(item('Browser').insertText!)).toContain('"navigationId":"nav-a"')
  vi.mocked(api.browser.listTargets).mockResolvedValue({ targets: [page('tab-a', 'nav-next')], coverage: 'partial' })
  await act(async () => { refresh() })
  expect(expandSemanticReferences(item('Browser').insertText!)).toContain('"navigationId":"nav-next"')
  expect(dom.container.textContent).toContain('partial')
  await dom.render(<Reader query="tab-b" />)
  expect(result.items).toHaveLength(0)
})
