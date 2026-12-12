// @vitest-environment happy-dom
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act } from 'react'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { createWorkspaceLayout } from '@agentmux/layout'
import { AgentMuxRpcService } from '@agentmux/core'
import { addProjectTopic, projectTopicZoneId, spatialCatalog } from '@agentmux/core/spatial-graph'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import { emptyNotebookState, type NotebookLibrarySnapshot } from '@agentmux/core/notebook-catalog'
import { formatAmuxObjectLink } from '@agentmux/core/sharing'
import { FileReadOwner } from '@agentmux/host/file-read-owner'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { ScratchTopics } from '@agentmux/host/mote-resources'
import { OrdinaryWorkspaceFiles } from '@agentmux/host/ordinary-files'
import { TopicKnowledgeOwner } from '@agentmux/host/topic-knowledge'
import { TopicSpatialOwner } from '@agentmux/host/topic-spatial-owner'
import { expandSemanticReferences } from '@agentmux/client-ui/composer-semantic-reference'
import { api } from '../src/renderer/src/lib/api'
import { useComposerMaterialSources } from '../src/renderer/src/lib/composer-material-sources'
import { desktopBindingsFromSpatial, desktopSpatialGraph } from '../src/renderer/src/lib/desktop-spatial-state'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots'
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

function locator(entry: ReturnType<typeof item>) {
  expect(entry.unavailableReason).toBeUndefined()
  const body = expandSemanticReferences(entry.insertText!)
  return JSON.parse(body.slice(body.indexOf('{')))
}

// The Host's ordinary Files worker is built by node apps/host/scripts/build-workspace-move-helper.mjs.
async function temporaryRoot() {
  const path = await realpath(await mkdtemp(join(tmpdir(), 'composer-knowledge-')))
  onTestFinished(() => rm(path, { recursive: true, force: true }))
  return path
}

const reader = { transport: 'unix', principal: { kind: 'user', id: 'original-reader' } } as const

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

it('reads directory Topic references through Files in the original Project Zone, including a nested directory', async () => {
  const project = { ...workspace, id: 'original', path: await temporaryRoot() }
  const config = { ...composerConfig, workspaces: [workspace, project] }
  const spaceId = directoryIdentity(project.hostId, project.path)
  const sourceZoneId = workspaceZoneId(spaceId, project.id)
  const zonePath = join(project.path, 'notes')
  await mkdir(zonePath)
  await writeFile(join(zonePath, 'plan.md'), 'original content')
  await writeFile(join(project.path, 'plan.md'), 'wrong content')
  useAppStore.setState({ config })
  const original = desktopSpatialGraph(useAppStore.getState(), [])
  original.zones.find(zone => zone.zoneId === sourceZoneId)!.directoryPath = zonePath
  const graph = addProjectTopic(original, { spaceId, topicId, title: 'Plan', sourceZoneId, expectedRevision: 1 })
  const bindings = desktopBindingsFromSpatial(graph, config)
  useAppStore.setState({ spaceZoneBindings: bindings })
  await dom.render(<Reader query={topicId} />)
  const { method, params, expected } = locator(item('Knowledge'))
  const zoneId = projectTopicZoneId(topicId)
  expect(method).toBe('file.list')
  expect(expected).toMatchObject({ topicId, zoneId, zonePath })
  const expectedResource = { hostId: project.hostId, workspaceId: project.id, workspacePath: project.path }
  expect(params).toEqual({ spaceId, zoneId, path: '.', mode: 'directory', expectedResource })
  const files = new FileReadOwner({ files: new OrdinaryWorkspaceFiles(), workspace: id => config.workspaces.find(w => w.id === id),
    catalog: async () => spatialCatalog(graph) })
  const rpc = new AgentMuxRpcService({ files })
  onTestFinished(() => rpc.dispose())
  const listing = await rpc.call('file.list', params, reader)
  expect(listing.resource).toMatchObject({ ...expectedResource, zoneId, zonePath })
  expect(listing.result).toMatchObject({ status: 'directory-listed', entries: [{ name: 'plan.md', path: 'notes/plan.md' }] })
  const read = await rpc.call('file.read', { spaceId, zoneId, expectedResource, path: 'plan.md' }, reader)
  expect(read.result).toMatchObject({ status: 'read', document: { content: 'original content' } })
  await expect(rpc.call('file.list', { ...params, spaceId: 'unbound' }, reader)).rejects.toMatchObject({ code: 'FILE_RESOURCE_MISMATCH' })
  // An intact display link alone does not establish the original owning Space.
  const linked = { ...bindings[zoneId]!, spaceId: 'unconfirmed', relations: { [spaceId]: true } }
  await act(async () => { useAppStore.setState({ spaceZoneBindings: { ...bindings, [zoneId]: linked } }) })
  expect(item('Knowledge').unavailableReason).toContain('Project')
  expect(item('Knowledge').insertText).toBeUndefined()
  // A removed Workspace cannot be replaced with the same-named current Project.
  await act(async () => { useAppStore.setState({ config: composerConfig, spaceZoneBindings: bindings }) })
  expect(item('Knowledge').unavailableReason).toBeTruthy()
  expect(item('Knowledge').insertText).toBeUndefined()
  await dom.render(<Reader />)
  expect(locator(item('Knowledge')).params).toEqual({ spaceId: directoryIdentity(workspace.hostId, workspace.path) })
})

it('reads a managed Topic with the original knowledge owner and its entry resources', async () => {
  const root = await temporaryRoot()
  const scratch = { ...workspace, id: SCRATCH_WORKSPACE_ID, path: join(root, 'scratch') }
  await mkdir(scratch.path)
  const config = { ...composerConfig, workspaces: [workspace, scratch] }
  const state = new AgentMuxSpatialStateStore(join(root, 'spatial.json'))
  const owner = new TopicKnowledgeOwner(new ScratchTopics(), new OrdinaryWorkspaceFiles(), () => scratch)
  owner.setSpatialPort(new TopicSpatialOwner({ state, workspace: () => scratch, topics: () => owner.listTopicSnapshots(),
    categories: () => owner.listCategories(), ensureDefaultCategory: () => owner.ensureDefaultCategoryContent() }))
  const { topic } = await owner.call('topic.create', { topicId, title: 'Plan' })
  await owner.call('topic.knowledge.write', { topicId, entryId: '3456789ABCDE', title: 'Plan', content: 'managed evidence',
    form: 'derived', certainty: 'proposal', scope: 'Project', sources: [{ kind: 'topic', topicId }], expectedRevision: null })
  useAppStore.setState({ config, spaceZoneBindings: desktopBindingsFromSpatial((await state.read())!.graph, config),
    scratchTopicSnapshots: { [scratch.id]: { scope: scratchTopicsScope(scratch), topics: await owner.listTopicSnapshots(),
      revision: 1, error: null, reading: false } } })
  await dom.render(<Reader query={topicId} />)
  const { method, params, expected } = locator(item('Knowledge'))
  expect(method).toBe('topic.knowledge.ls')
  expect(expected).toMatchObject({ topicId, zoneId: topic.zoneId, workspaceId: scratch.id })
  const rpc = new AgentMuxRpcService({ topics: owner, spatialState: state })
  onTestFinished(() => rpc.dispose())
  expect(await rpc.call('topic.knowledge.ls', params, reader)).toMatchObject({ entries: [{ topicId, content: 'managed evidence' }],
    entryResources: [{ topicId, resource: { zoneId: topic.zoneId, workspaceId: scratch.id, workspacePath: scratch.path } }] })
})

const identity = (runtimeId: string): Awaited<ReturnType<typeof api.spatial.owner>> => ({ owner: {
  runtimeId, ownerInstanceId: 'desktop-owner', protocolVersion: 2, processId: process.pid, availability: 'connected', ctxmux: null
} })

it('checks the Desktop owner only for remote recipients and retries its failure without rereading other sources', async () => {
  const owner = vi.spyOn(api.spatial, 'owner').mockRejectedValueOnce(new Error('identity offline')).mockResolvedValue(identity('desktop-runtime'))
  await dom.render(<Reader host="remote" active={false} />)
  await dom.render(<Reader />)
  expect(owner).not.toHaveBeenCalled()
  await dom.render(<Reader host="remote" />)
  expect(dom.container.textContent).toContain('identity offline')
  for (const group of ['Browser', 'Capsule', 'Knowledge']) expect(item(group).insertText).toBeUndefined()
  expect(item('Recall').resolveInsertText).toBeDefined()
  await dom.click('button')
  expect(dom.container.textContent).not.toContain('identity offline')
  for (const group of ['Browser', 'Capsule', 'Knowledge']) {
    expect(locator(item(group)).expected).toMatchObject({ desktopHostId: 'local', desktopRuntimeId: 'desktop-runtime' })
  }
  await dom.render(<Reader host="remote" query="plan" />)
  expect(owner).toHaveBeenCalledTimes(2)
  expect(api.capsules.call).toHaveBeenCalledTimes(2)
  expect(api.notebooks.readLibrary).toHaveBeenCalledTimes(2)
})

it('cannot attach a late Desktop identity to references for a different recipient', async () => {
  useAppStore.setState({ hostTransports: { local: { state: 'disconnected', transport: 'ssh', fallback: false,
    establishedAt: 1, observedAt: 2, runtimeId: 'previous' } } })
  let release!: (value: ReturnType<typeof identity>) => void
  const owner = vi.spyOn(api.spatial, 'owner').mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    .mockResolvedValue(identity('current'))
  await dom.render(<Reader host="remote" />)
  expect(item('Browser').insertText).toBeUndefined()
  await dom.render(<Reader host="another" />)
  expect(owner).toHaveBeenCalledTimes(2)
  await act(async () => release(identity('stale')))
  for (const group of ['Browser', 'Capsule', 'Knowledge']) expect(locator(item(group)).expected.desktopRuntimeId).toBe('current')
})

it('refuses a substituted Note and never treats an unpinned remote receiver as the local Desktop', async () => {
  vi.spyOn(api.spatial, 'owner').mockResolvedValue({ owner: { ...identity('unconfirmed').owner, availability: 'unverified' } })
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
