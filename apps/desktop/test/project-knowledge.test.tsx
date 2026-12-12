// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, onTestFinished, vi } from 'vitest'
import { AgentMuxControlServer, AgentMuxSpatialStateStore, type AgentMuxRpcParams } from '@agentmux/core'
import type { ProjectLinks } from '@agentmux/core/control'
import { addProjectTopic, projectTopicZoneId } from '@agentmux/core/spatial-graph'
import { createHostContent } from '../../host/src/content-owner'
import { desktopBindingsFromSpatial, desktopSpatialGraph } from '../src/renderer/src/lib/desktop-spatial-state'
import { createWorkspaceLayout } from '@agentmux/layout'
import { useAppStore } from '../src/renderer/src/store'
import { ProjectFilesTool } from '../src/renderer/src/components/ProjectFilesTool'
import { api } from '../src/renderer/src/lib/api'
import { directoryIdentity, workspaceZoneId } from '../src/shared/space-addresses'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'
import { ProjectKnowledgePanel } from '../src/renderer/src/components/ProjectKnowledgePanel'
import { ProjectSections } from '../src/renderer/src/components/ProjectSections'
import * as zoneActions from '../src/renderer/src/lib/workspace-zone-file-actions'
import * as clipboard from '../src/renderer/src/lib/clipboard-copy'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const dom = composerDOM()

async function chooseProject(id: string) {
  await dom.click('button[aria-label="Original project for Markdown"]')
  const option = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="option"]'))
    .find(button => button.dataset.value === id)
  expect(option).toBeTruthy()
  await act(async () => option!.click())
}

const workspace = { id:'repo', hostId:'local', path:fixturePath('knowledge/repo'), name:'Search', kind:'folder' as const }
const otherWorkspace = { id:'other', hostId:'local', path:fixturePath('knowledge/other'), name:'Other', kind:'folder' as const }
const spaceId = directoryIdentity(workspace.hostId, workspace.path)
const otherSpaceId = directoryIdentity(otherWorkspace.hostId, otherWorkspace.path)
const resource = { zoneId:workspaceZoneId(spaceId,workspace.id),workspaceId:workspace.id,workspacePath:workspace.path,
  zonePath:workspace.path,hostId:workspace.hostId }
const source = { resource, path:'docs',kind:'directory' as const }
const saved = {spaceId,revision:2,sources:[source]}
const listing = {...saved, documents:[{path:'docs/search.md',sourceIndex:0,snippet:'Ranking'}],unavailable:[]}
function setup() {
  const config = { ...composerConfig,workspaces:[workspace,otherWorkspace] }
  useAppStore.setState({ config,activeWorkspaceId:workspace.id,layouts:{repo:createWorkspaceLayout('group'),other:createWorkspaceLayout('other-group')},
    tabs:{},spaceZoneBindings:{},workbenchSpaceSelection:null,scratchTopicSnapshots:{},topicCategories:[],projectGroups:[],explorerCollapsed:{repo:true} })
}
it('shows Knowledge from the real project toolbar and keeps the existing project controls when closed',async()=>{
  setup()
  vi.spyOn(api.git,'worktrees').mockRejectedValue(new Error('Git unavailable'))
  const call = vi.spyOn(api.topics,'call').mockResolvedValue(listing)
  await dom.render(<ProjectFilesTool workspace={workspace} visible={true} actions={null}/>)
  const zones = dom.container.querySelector('.workspace-zone-content')
  expect(zones).toBeTruthy()
  expect(call).not.toHaveBeenCalled()
  await dom.click('button[aria-label="Project knowledge"]')
  expect(call).toHaveBeenCalledWith('topic.knowledge.project',{spaceId,query:''})
  expect(dom.container.querySelector('.project-knowledge')?.textContent).toContain('docs/search.md')
  await dom.click('button[aria-label="Back to project"]')
  expect(dom.container.querySelector('.workspace-zone-content')).toBe(zones)
})
it('adds one selected source at its observed revision, copies an exact reference and opens only the original file', async()=>{
  setup()
  const call = vi.spyOn(api.topics,'call').mockResolvedValueOnce({...listing,sources:[],documents:[],revision:1})
    .mockResolvedValueOnce({...saved,diskDurability:'confirmed'}).mockResolvedValue(listing)
  const copied = vi.spyOn(clipboard,'copyTextToClipboard').mockResolvedValue(true)
  const open = vi.spyOn(zoneActions,'openWorkspaceZoneFile').mockResolvedValue()
  const read = vi.spyOn(api.files,'readPublic').mockResolvedValue({resource:{...resource,path:'docs/search.md'},
    result:{status:'read',document:{path:'docs/search.md',content:'Original',revision:'rev'}}})
  await dom.render(<ProjectKnowledgePanel {...{workspace,spaceId,resource,candidate:source,onClear:vi.fn(),onClose:vi.fn()}}/>)
  await dom.click('button.topic-knowledge-row')
  expect(call.mock.calls[1]).toEqual(['topic.knowledge.source',{spaceId,expectedRevision:1,action:'add',source}])
  await dom.click('[aria-label="Copy reference docs/search.md"]')
  expect(JSON.parse(copied.mock.calls[0]![0])).toEqual({kind:'file',hostId:'local',path:workspace.path+'/docs/search.md'})
  await dom.click('.project-knowledge__body > .project-knowledge__line:last-child button')
  expect(open).toHaveBeenCalledWith(workspace,'docs/search.md')
  read.mockResolvedValueOnce({resource:{...resource,zonePath:fixturePath('another'),path:'docs/search.md'},
    result:{status:'read',document:{path:'docs/search.md',content:'Changed',revision:'new'}}})
  await dom.click('.project-knowledge__body > .project-knowledge__line:last-child button')
  expect(open).toHaveBeenCalledTimes(1)
  expect(dom.container.textContent).toContain('original working directory')
  await dom.click('button[aria-label="Remove source docs"]')
  expect(call.mock.calls[3]).toEqual(['topic.knowledge.source',{spaceId,expectedRevision:2,action:'remove',source}])
})

it.each([['directory', 'docs'], ['markdown', 'docs/search.md']] as const)('reselects a %s source only when its original membership has ended', async (kind, path) => {
  setup()
  const state = useAppStore.getState(), topicId = '23456789ABCD', zoneId = projectTopicZoneId(topicId)
  const graph = addProjectTopic(desktopSpatialGraph(state, []), { spaceId, sourceZoneId: resource.zoneId, title: 'Search', topicId, expectedRevision: 1 })
  const candidate = { resource, path, kind }
  const stale = { ...candidate, resource: { ...resource, zoneId } }
  const previous = { ...listing, documents: [], unavailable: ['Original source unavailable'], sources: [stale] }
  const call = vi.spyOn(api.topics, 'call').mockResolvedValueOnce(previous)
    .mockResolvedValueOnce({ spaceId, revision: 3, sources: [candidate], diskDurability: 'confirmed' }).mockResolvedValue({ ...previous, revision: 3, sources: [candidate] })
  const add = () => dom.container.querySelector<HTMLButtonElement>('button.topic-knowledge-row')!
  await dom.render(<ProjectKnowledgePanel {...{ workspace, spaceId, resource, candidate, onClear: vi.fn(), onClose: vi.fn() }} />)
  expect(add().disabled).toBe(true)
  const apply = async () => act(async () => { useAppStore.setState({ spaceZoneBindings: desktopBindingsFromSpatial(graph, state.config!) }) })
  await apply()
  expect(add().disabled).toBe(true)
  graph.bindings.find(binding => binding.zoneId === zoneId)!.spaceId = otherSpaceId
  await apply()
  expect(add().disabled).toBe(false)
  expect(call).toHaveBeenCalledTimes(1)
  await dom.click('button.topic-knowledge-row')
  expect(call.mock.calls[1]).toEqual(['topic.knowledge.source', { spaceId, expectedRevision: 2, action: 'add', source: candidate }])
  expect(add().disabled).toBe(true)
})

it('opens the default Zone Markdown within a Topic backed by that same working directory',async()=>{
  setup()
  const state=useAppStore.getState()
  const topicId='23456789ABCD', zoneId=projectTopicZoneId(topicId)
  const graph=addProjectTopic(desktopSpatialGraph(state,[]), {spaceId,sourceZoneId:resource.zoneId,title:'Search',topicId,expectedRevision:1})
  const selection={spaceId,zoneId,workspaceId:workspace.id,tabId:null,groupId:'group',regionId:null,topicId:null}
  useAppStore.setState({spaceZoneBindings:desktopBindingsFromSpatial(graph,state.config!),workbenchSpaceSelection:selection})
  vi.spyOn(api.topics,'call').mockResolvedValue(listing)
  const open=vi.spyOn(zoneActions,'openWorkspaceZoneFile').mockResolvedValue()
  const execute=vi.spyOn(useAppStore.getState(),'executeControl')
  const read=vi.spyOn(api.files,'readPublic').mockResolvedValue({resource:{...resource,path:'docs/search.md'},
    result:{status:'read',document:{path:'docs/search.md',content:'Original',revision:'rev'}}})
  const props={workspace,spaceId,resource:{...resource,zoneId},candidate:null,onClear:vi.fn(),onClose:vi.fn()}
  await dom.render(<ProjectKnowledgePanel {...props} candidate={{...source,resource:props.resource}}/>)
  const add=dom.container.querySelector<HTMLButtonElement>('button.topic-knowledge-row')!
  expect(add.textContent).toContain('Already included')
  expect(add.disabled).toBe(true)
  await dom.click('.project-knowledge__body > .project-knowledge__line:last-child button')
  expect(read).toHaveBeenCalledWith(expect.objectContaining({zoneId:resource.zoneId,path:'docs/search.md'}))
  expect(open).toHaveBeenCalledWith(workspace,'docs/search.md')
  expect(execute).not.toHaveBeenCalled()
  expect(useAppStore.getState().workbenchSpaceSelection).toEqual(selection)
  const other={...resource,zoneId,zonePath:fixturePath('other')}
  await dom.render(<ProjectKnowledgePanel {...props} resource={other} candidate={{...source,resource:other}}/>)
  expect(dom.container.querySelector<HTMLButtonElement>('button.topic-knowledge-row')!.disabled).toBe(false)
  expect(dom.container.textContent).toContain('Locate original directory')
  expect(execute).not.toHaveBeenCalled()
  await dom.click('.project-knowledge__body > .project-knowledge__line:last-child button')
  expect(execute).toHaveBeenCalledWith(expect.objectContaining({operation:'focus',target:{kind:'space',spaceId,zoneId:resource.zoneId},inputPolicy:'preserve'}))
  expect(open).toHaveBeenCalledTimes(1)
})

it('continues Knowledge Panel search with the returned nextCursor and merges the page',async()=>{
  setup()
  const first={...listing,documents:[{path:'docs/first.md',sourceIndex:0,snippet:'first'}],nextCursor:'cursor-1'}
  const second={...listing,documents:[{path:'docs/second.md',sourceIndex:0,snippet:'second'}],nextCursor:null}
  const call=vi.spyOn(api.topics,'call').mockResolvedValueOnce(first).mockResolvedValueOnce(second)
  await dom.render(<ProjectKnowledgePanel {...{workspace,spaceId,resource,candidate:null,onClear:vi.fn(),onClose:vi.fn()}}/>)
  await dom.click('button[aria-label="Load more Markdown"]')
  expect(call.mock.calls[1]).toEqual(['topic.knowledge.project',{spaceId,query:'',cursor:'cursor-1'}])
  expect(dom.container.textContent).toContain('docs/first.md')
  expect(dom.container.textContent).toContain('docs/second.md')
})

it('opens a Markdown row through the selected project owner Space', async()=>{
  setup()
  const state = useAppStore.getState()
  const topicId = '23456789ABCD'
  const topicZoneId = projectTopicZoneId(topicId)
  const graph = addProjectTopic(desktopSpatialGraph(state, []), {
    spaceId, sourceZoneId: resource.zoneId, topicId, title: 'Research', expectedRevision: 1
  })
  const currentSelection = { spaceId, zoneId: topicZoneId, workspaceId: workspace.id, tabId: null, groupId: 'group', regionId: null, topicId }
  const otherResource = { zoneId: workspaceZoneId(otherSpaceId, otherWorkspace.id), workspaceId: otherWorkspace.id,
    workspacePath: otherWorkspace.path, zonePath: otherWorkspace.path, hostId: otherWorkspace.hostId }
  const bindings = desktopBindingsFromSpatial(graph, state.config!)
  bindings[otherResource.zoneId] ??= { spaceId: otherSpaceId, workspaceId: otherWorkspace.id }
  useAppStore.setState({ spaceZoneBindings: bindings, workbenchSpaceSelection: currentSelection })
  const otherListing = { spaceId: otherSpaceId, revision: 7, sources: [{ resource: otherResource, path: 'docs', kind: 'directory' as const }],
    documents: [{ path: 'docs/search.md', sourceIndex: 0, snippet: 'Other evidence' }], unavailable: [] }
  const call = vi.spyOn(api.topics, 'call').mockImplementation(async (method, params) => {
    if (method === 'topic.knowledge.project') return (params as { spaceId: string }).spaceId === otherSpaceId ? otherListing : listing
    return { spaceId, topicZoneId, revision: 0, links: [] }
  })
  const execute = vi.spyOn(useAppStore.getState(), 'executeControl').mockImplementation(async () => {
    const targetSelection = { ...currentSelection, spaceId: otherSpaceId, zoneId: otherResource.zoneId, workspaceId: otherWorkspace.id }
    useAppStore.setState({ workbenchSpaceSelection: targetSelection })
    return { operation: 'focus', navigation: { state: 'applied', selection: { space: targetSelection, mainSurface: useAppStore.getState().mainSurface } } } as never
  })
  await dom.render(<ProjectKnowledgePanel {...{ workspace, spaceId, resource: { ...resource, zoneId: topicZoneId }, candidate: null,
    onClear: vi.fn(), onClose: vi.fn() }} />)
  await chooseProject(otherSpaceId)
  await vi.waitFor(() => expect(call).toHaveBeenCalledWith('topic.knowledge.project', { spaceId: otherSpaceId, query: '' }))
  await dom.click(`button[title="local · ${otherWorkspace.path}/docs/search.md"]`)
  await vi.waitFor(() => expect(dom.container.textContent).toContain('docs/search.md'))
})

it('reads, opens and removes a cross-Space section with its targetSpaceId',async()=>{
  setup()
  const targetSpaceId='other-space'
  const target={...resource,zoneId:'other-zone',zonePath:fixturePath('other')}
  const link={kind:'section' as const,target,targetSpaceId,path:'docs/search.md',heading:'Evidence'}
  const links={spaceId,topicZoneId:resource.zoneId,revision:4,links:[link]}
  const removed={...links,revision:5,links:[]}
  const call=vi.spyOn(api.topics,'call').mockImplementation(async method => method === 'topic.project.links' ? links : removed)
  const read=vi.spyOn(api.files,'readPublic').mockResolvedValue({resource:{...target,path:target.zonePath+'/docs/search.md'},
    result:{status:'read',document:{path:'docs/search.md',content:'# Evidence',revision:'rev'}}})
  const open=vi.fn()
  await dom.render(<ProjectSections spaceId={spaceId} topic={{id:resource.zoneId,title:'Research'}}
    file={{target,targetSpaceId,path:'docs/search.md'}} refresh={{}}
    resolve={() => target.zonePath+'/docs/search.md'} local={() => true} onOpen={open} onBack={vi.fn()}/>)
  await vi.waitFor(() => expect(read).toHaveBeenCalled())
  expect(read).toHaveBeenCalledWith(expect.objectContaining({spaceId:targetSpaceId}))
  await dom.click('button[aria-label="Locate and edit original section Evidence"]')
  expect(open).toHaveBeenCalledWith(expect.objectContaining({targetSpaceId}))
  await dom.click('button[aria-label="Unlink section Evidence"]')
  expect(call.mock.calls.at(-1)).toEqual(['topic.project.link',{spaceId,topicZoneId:resource.zoneId,action:'remove',expectedRevision:4,link}])
})

it('selects another project owner before reading and linking its Markdown section', async()=>{
  setup()
  const state = useAppStore.getState()
  const topicId = '23456789ABCD'
  const topicZoneId = projectTopicZoneId(topicId)
  const graph = addProjectTopic(desktopSpatialGraph(state, []), {
    spaceId, sourceZoneId: resource.zoneId, topicId, title: 'Research', expectedRevision: 1
  })
  const currentSelection = { spaceId, zoneId: topicZoneId, workspaceId: workspace.id, tabId: null, groupId: 'group', regionId: null, topicId }
  useAppStore.setState({ spaceZoneBindings: desktopBindingsFromSpatial(graph, state.config!), workbenchSpaceSelection: currentSelection })
  const otherResource = { zoneId: workspaceZoneId(otherSpaceId, otherWorkspace.id), workspaceId: otherWorkspace.id,
    workspacePath: otherWorkspace.path, zonePath: otherWorkspace.path, hostId: otherWorkspace.hostId }
  const otherSource = { resource: otherResource, path: 'docs', kind: 'directory' as const }
  const otherListing = { spaceId: otherSpaceId, revision: 7, sources: [otherSource],
    documents: [{ path: 'docs/search.md', sourceIndex: 0, snippet: 'Other evidence' }], unavailable: [] }
  const emptyLinks = { spaceId, topicZoneId, revision: 0, links: [] }
  const section = { kind: 'section' as const, target: otherResource, targetSpaceId: otherSpaceId,
    path: 'docs/search.md', heading: 'Evidence' }
  let links: ProjectLinks = emptyLinks
  const call = vi.spyOn(api.topics, 'call').mockImplementation(async (method, params) => {
    if (method === 'topic.knowledge.project') return (params as { spaceId: string }).spaceId === otherSpaceId ? otherListing : listing
    if (method === 'topic.project.links') return links
    links = { ...emptyLinks, revision: 1, links: [section] }
    return { ...links, diskDurability: 'confirmed' as const }
  })
  vi.spyOn(api.files, 'readPublic').mockResolvedValue({ resource: { ...otherResource, path: 'docs/search.md' },
    result: { status: 'read', document: { path: 'docs/search.md', content: '# Evidence', revision: 'rev' } } })
  const open = vi.spyOn(zoneActions, 'openWorkspaceZoneFile').mockResolvedValue()
  const execute = vi.spyOn(useAppStore.getState(), 'executeControl').mockImplementation(async () => {
    const targetSelection = { ...currentSelection, spaceId: otherSpaceId, zoneId: otherResource.zoneId, workspaceId: otherWorkspace.id }
    useAppStore.setState({ workbenchSpaceSelection: targetSelection })
    return { operation: 'focus', navigation: { state: 'applied', selection: { space: targetSelection, mainSurface: useAppStore.getState().mainSurface } } } as never
  })
  await dom.render(<ProjectKnowledgePanel {...{ workspace, spaceId, resource: { ...resource, zoneId: topicZoneId }, candidate: null,
    onClear: vi.fn(), onClose: vi.fn() }} />)
  await chooseProject(otherSpaceId)
  await vi.waitFor(() => expect(call).toHaveBeenCalledWith('topic.knowledge.project', { spaceId: otherSpaceId, query: '' }))
  expect(dom.container.textContent).toContain('Read-only knowledge from the selected project')
  await dom.click('button[aria-label="Markdown sections docs/search.md"]')
  await vi.waitFor(() => expect(dom.container.textContent).toContain('Evidence'))
  expect(api.files.readPublic).toHaveBeenCalledWith(expect.objectContaining({ spaceId: otherSpaceId, zoneId: otherResource.zoneId }))
  await dom.click('button[aria-label="Link section Evidence"]')
  expect(call).toHaveBeenLastCalledWith('topic.project.link', expect.objectContaining({
    spaceId, topicZoneId, action: 'add', link: expect.objectContaining({ targetSpaceId: otherSpaceId })
  }))
  await dom.click('button[aria-label="Locate and edit original section Evidence"]')
  await vi.waitFor(() => expect(open).toHaveBeenCalledWith(otherWorkspace, 'docs/search.md', { heading: 'Evidence' }))
  expect(execute).toHaveBeenCalled()
  expect(useAppStore.getState().projectViewTrail.at(-1)).toMatchObject({ spaceId: otherSpaceId, to: otherResource.zoneId, title: 'Research', from: currentSelection })
})

it('offers the Topic folder only in its owning project and keeps foreign knowledge read-only', async () => {
  setup()
  const topicId = '23456789ABCD', zoneId = projectTopicZoneId(topicId)
  const state = useAppStore.getState()
  const graph = addProjectTopic(desktopSpatialGraph(state, []), { spaceId, sourceZoneId: resource.zoneId,
    title: 'Research', topicId, expectedRevision: 1 })
  graph.bindings.push({ spaceId: otherSpaceId, zoneId })
  const bindings = desktopBindingsFromSpatial(graph, state.config!)
  const call = vi.spyOn(api.topics, 'call').mockImplementation(async (method, input) => {
    const id = (input as {spaceId: string}).spaceId
    return method === 'topic.knowledge.project' ? { ...listing, spaceId: id } : { spaceId: id, topicZoneId: zoneId, revision: 0, links: [] }
  })
  const render = async (id: string) => {
    await act(async () => useAppStore.setState({ spaceZoneBindings: bindings,
      workbenchSpaceSelection: { spaceId: id, workspaceId: workspace.id, zoneId, tabId: null, groupId: null, regionId: null, topicId: null } }))
    await dom.render(<ProjectKnowledgePanel key={id} workspace={workspace} spaceId={id} resource={{ ...resource, zoneId }}
      candidate={null} onClear={vi.fn()} onClose={vi.fn()} />)
  }
  await render(spaceId)
  expect(dom.container.querySelector('[aria-label="Topic materials"]')).not.toBeNull()
  await chooseProject(otherSpaceId)
  expect(dom.container.querySelector('[aria-label="Topic materials"]')).toBeNull()
  expect(dom.container.textContent).not.toContain('Preview knowledge template')
  await render(otherSpaceId)
  expect(dom.container.querySelector('[aria-label="Topic materials"]')).toBeNull()
  expect(dom.container.textContent).toContain('Preview knowledge template')
  expect(call.mock.calls.some(([method]) => method === 'topic.knowledge.template')).toBe(false)
})

it('leaves the selected project intact when a source and a file arrive from the previous one', async () => {
  setup()
  let release!: () => void
  const paused = new Promise<void>(resolve => { release = resolve })
  const calls = vi.spyOn(api.topics, 'call').mockResolvedValueOnce(listing)
    .mockImplementationOnce(async () => {
      await paused
      return { ...saved, diskDurability: 'confirmed' as const }
    }).mockResolvedValue({ ...listing, spaceId: otherSpaceId, sources: [], documents: [] })
  const read = vi.spyOn(api.files, 'readPublic').mockImplementation(async () => {
    await paused
    return { resource: { ...resource, path: 'docs/search.md' },
      result: { status: 'read', document: { path: 'docs/search.md', content: 'Original', revision: 'rev' } } }
  })
  const open = vi.spyOn(zoneActions, 'openWorkspaceZoneFile').mockResolvedValue()
  await dom.render(<ProjectKnowledgePanel {...{ workspace, spaceId, resource, candidate: null, onClear: vi.fn(), onClose: vi.fn() }} />)
  await dom.click('button[title$="docs/search.md"]')
  await dom.click('button.topic-knowledge-row')
  expect(read).toHaveBeenCalledOnce()
  expect(calls).toHaveBeenLastCalledWith('topic.knowledge.source', expect.objectContaining({ spaceId, action: 'add' }))
  await chooseProject(otherSpaceId)
  await act(async () => { release(); await paused })
  expect(open).not.toHaveBeenCalled()
  expect(dom.container.textContent).not.toContain('Source added')
  expect(dom.container.textContent).toContain('0 sources')
  expect(calls).toHaveBeenCalledTimes(3)
})

it('previews a Topic folder in a nonempty project and adds only that folder through the original Host', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'knowledge-materials-')))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const repo = { ...workspace, path: join(root, 'repo') }
  const configurationPath = join(root, 'config.json')
  await mkdir(join(repo.path, '.amux', 'topics'), { recursive: true })
  await writeFile(join(repo.path, 'README.md'), 'Existing project')
  const config = { ...composerConfig, workspaces: [repo] }
  await writeFile(configurationPath, JSON.stringify(config))
  setup()
  useAppStore.setState({ config })
  const projectId = directoryIdentity(repo.hostId, repo.path)
  const topicId = '23456789ABCD', zoneId = projectTopicZoneId(topicId)
  const graph = addProjectTopic(desktopSpatialGraph(useAppStore.getState(), []), {
    spaceId: projectId, topicId, sourceZoneId: workspaceZoneId(projectId, repo.id), title: 'Research', expectedRevision: 1
  })
  const spatial = new AgentMuxSpatialStateStore(join(root, 'spaces.json'))
  await spatial.commit({ expectedRevision: 0, graph })
  const content = createHostContent({ configurationPath, spatial })
  const server = new AgentMuxControlServer({ spatialState: spatial, topics: content.topics!, coreClients: () => [] })
  const context = { transport: 'unix' as const, principal: { kind: 'user' as const, id: 'local-user:test' } }
  const call = vi.spyOn(api.topics, 'call').mockImplementation(((method, params) =>
    server.callRpc(method, params as AgentMuxRpcParams<typeof method>, context)) as typeof api.topics.call)
  const read = vi.spyOn(api.files, 'readPublic').mockImplementation(input => content.files!.read(input))
  vi.spyOn(api.git, 'worktrees').mockRejectedValue(new Error('No repository'))
  const open = vi.spyOn(zoneActions, 'openWorkspaceZoneFile').mockResolvedValue()
  const choice = { spaceId: projectId, zoneId, workspaceId: repo.id, tabId: null, groupId: null, regionId: null, topicId: null }
  useAppStore.setState({ spaceZoneBindings: desktopBindingsFromSpatial(graph, config), workbenchSpaceSelection: choice })
  const original = useAppStore.getState()
  // A template write also refreshes the Project's sources. Consume both Host receipts in React.
  let completed = 0
  async function settle() {
    while (completed < call.mock.results.length + read.mock.results.length) {
      const results = [...call.mock.results, ...read.mock.results]
      completed = results.length
      await act(async () => { await Promise.all(results.map(result => result.value)) })
    }
  }
  await dom.render(<ProjectFilesTool workspace={repo} visible actions={null} />)
  await dom.click('[aria-label="Project knowledge"]')
  await settle()
  const panel = () => dom.container.querySelector<HTMLElement>('[aria-label="Topic materials"]')!
  const action = (name: string) => Array.from(panel().querySelectorAll('button')).find(item => item.textContent === name)
  const choose = async (name: string) => {
    expect(action(name)?.disabled, name).toBe(false)
    await act(async () => action(name)!.click())
    await settle()
  }
  const path = `.amux/topics/${topicId}`
  expect(panel().querySelector('strong')?.textContent).toBe('Research')
  expect(panel().textContent).toContain(path)
  expect(dom.container.textContent).toContain('Preview knowledge template')
  await choose('Preview Topic folder')
  expect(action('Create Topic folder'), panel().textContent ?? '').toBeDefined()
  expect(await readdir(join(repo.path, '.amux', 'topics'))).toEqual([])
  expect(panel().textContent).toContain('README.md')
  await choose('Create Topic folder')
  expect(panel().textContent).toContain('Topic folder created')
  expect(await readFile(join(repo.path, 'README.md'), 'utf8')).toBe('Existing project')
  expect((await readdir(join(repo.path, path))).sort()).toEqual(['README.md', 'outcome', 'refs'])
  expect(call.mock.calls.some(([method]) => method === 'topic.knowledge.source')).toBe(false)
  await choose('Open README')
  expect(open).toHaveBeenCalledWith(repo, path + '/README.md')
  await choose('Add folder to knowledge')
  expect(action('Folder included')?.disabled).toBe(true)
  expect(call).toHaveBeenCalledWith('topic.knowledge.source', expect.objectContaining({ action: 'add', spaceId: projectId,
    source: { kind: 'directory', path, resource: { hostId: repo.hostId, workspaceId: repo.id,
      zoneId, workspacePath: repo.path, zonePath: repo.path } } }))
  expect(dom.container.querySelector('.project-knowledge__line button[title$="README.md"]')).not.toBeNull()
  expect(dom.container.textContent).toContain('Source added')
  await choose('Close')
  await choose('Preview Topic folder')
  expect(dom.container.textContent).not.toContain('Source added')
  expect(dom.container.textContent).toContain('1 source')
  expect(action('Open README')).toBeDefined()
  expect(action('Create Topic folder')).toBeUndefined()
  expect(call.mock.calls.filter(([method, input]) => method === 'topic.knowledge.template' && 'action' in input && input.action === 'apply')).toHaveLength(1)
  const current = useAppStore.getState()
  expect(current.workbenchSpaceSelection).toEqual(choice)
  expect(current.layouts).toBe(original.layouts)
  expect(current.spaceZoneBindings).toBe(original.spaceZoneBindings)
  expect(current.sessions).toBe(original.sessions)
})

it('uses the real Core and Host knowledge owners and keeps the reference after a file read fails', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agentmux-project-knowledge-consumer-'))
  const repoPath = join(root, 'repo')
  const otherPath = join(root, 'other')
  const configurationPath = join(root, 'config.json')
  const spatialPath = join(root, 'spatial.json')
  await mkdir(join(repoPath, 'docs'), { recursive: true })
  await mkdir(join(otherPath, 'docs'), { recursive: true })
  const realWorkspace = { id: 'real-repo', hostId: 'local', path: repoPath, name: 'Search', kind: 'folder' as const }
  const realOtherWorkspace = { id: 'real-other', hostId: 'local', path: otherPath, name: 'Other', kind: 'folder' as const }
  const realSpaceId = directoryIdentity('local', repoPath)
  const realOtherSpaceId = directoryIdentity('local', otherPath)
  const realResource = {
    zoneId: workspaceZoneId(realSpaceId, realWorkspace.id), workspaceId: realWorkspace.id, workspacePath: repoPath,
    zonePath: repoPath, hostId: 'local'
  }
  const realOtherResource = {
    zoneId: workspaceZoneId(realOtherSpaceId, realOtherWorkspace.id), workspaceId: realOtherWorkspace.id,
    workspacePath: otherPath, zonePath: otherPath, hostId: 'local'
  }
  const documentPath = join(repoPath, 'docs', 'search.md')
  const otherDocumentPath = join(otherPath, 'docs', 'search.md')
  await writeFile(documentPath, '# Search\n\nOriginal evidence\n')
  await writeFile(otherDocumentPath, '# Other\n\nOther evidence\n')
  await writeFile(configurationPath, JSON.stringify({
    hosts: [{ id: 'local', kind: 'local', label: 'Local' }],
    workspaces: [realWorkspace, realOtherWorkspace]
  }))
  const spatial = new AgentMuxSpatialStateStore(spatialPath)
  const graph = {
    spaces: [
      { spaceId: realSpaceId, kind: 'folder' as const, name: 'Search', hostId: 'local', directoryPath: repoPath, projectId: realSpaceId },
      { spaceId: realOtherSpaceId, kind: 'folder' as const, name: 'Other', hostId: 'local', directoryPath: otherPath, projectId: realOtherSpaceId }
    ],
    zones: [
      { zoneId: realResource.zoneId, workspaceId: realWorkspace.id, hostId: 'local', kind: 'directory' as const, directoryPath: repoPath, branch: null },
      { zoneId: realOtherResource.zoneId, workspaceId: realOtherWorkspace.id, hostId: 'local', kind: 'directory' as const, directoryPath: otherPath, branch: null }
    ],
    bindings: [{ spaceId: realSpaceId, zoneId: realResource.zoneId }, { spaceId: realOtherSpaceId, zoneId: realOtherResource.zoneId }],
    tabs: [], regions: [], layouts: {}, tabLayouts: {}, resources: {}
  }
  await spatial.commit({ expectedRevision: 0, graph })
  const content = createHostContent({ configurationPath, spatial })
  if (!content.topics) throw new Error('The original test Host did not register its Topics owner.')
  const server = new AgentMuxControlServer({ spatialState: spatial, topics: content.topics, coreClients: () => [] })
  const context = { transport: 'unix' as const, principal: { kind: 'user' as const, id: 'local-user:test' } }
  const previous = { topicCall: api.topics.call, spatialRead: api.spatial.read, fileRead: api.files.readPublic }
  const previousExecute = useAppStore.getState().executeControl
  const fileReads: Array<Parameters<typeof api.files.readPublic>[0]> = []
  const focusRequests: unknown[] = []
  const call = ((method, params) => server.callRpc(method, params as AgentMuxRpcParams<typeof method>, context)) as typeof api.topics.call
  api.topics.call = call
  api.spatial.read = () => spatial.read()
  api.files.readPublic = input => {
    fileReads.push(input)
    return content.files!.read(input)
  }
  const open = vi.spyOn(zoneActions, 'openWorkspaceZoneFile').mockResolvedValue()
  useAppStore.setState({
    executeControl: async request => {
      focusRequests.push(request)
      if (request.operation !== 'focus') throw new Error('Only a focus request can change the selected Zone.')
      const target = request.target
      if (target.kind !== 'space' || !target.zoneId) throw new Error('The test navigation target was not a Space Zone.')
      const selected = target.zoneId === realOtherResource.zoneId
        ? { spaceId: realOtherSpaceId, zoneId: realOtherResource.zoneId, workspaceId: realOtherWorkspace.id, topicId: null, tabId: null, groupId: 'other-group', regionId: null }
        : { spaceId: realSpaceId, zoneId: realResource.zoneId, workspaceId: realWorkspace.id, topicId: null, tabId: null, groupId: 'real-group', regionId: null }
      useAppStore.setState({ workbenchSpaceSelection: selected })
      return { operation: 'focus', navigation: { state: 'applied', selection: { space: selected, mainSurface: useAppStore.getState().mainSurface } } } as never
    }
  })
  try {
    const realConfig = { ...composerConfig, workspaces: [realWorkspace, realOtherWorkspace] }
    useAppStore.setState({
      config: realConfig,
      activeWorkspaceId: realWorkspace.id,
      layouts: { [realWorkspace.id]: createWorkspaceLayout('real-group'), [realOtherWorkspace.id]: createWorkspaceLayout('other-group') },
      tabs: {},
      spaceZoneBindings: desktopBindingsFromSpatial(graph, realConfig),
      workbenchSpaceSelection: { spaceId: realSpaceId, zoneId: realResource.zoneId, workspaceId: realWorkspace.id,
        topicId: null, tabId: null, groupId: 'real-group', regionId: null },
      scratchTopicSnapshots: {}, topicCategories: [], projectGroups: [], explorerCollapsed: { [realWorkspace.id]: true }
    })
    const realSource = { resource: realResource, path: 'docs', kind: 'directory' as const }
    const otherSource = { resource: realOtherResource, path: 'docs', kind: 'directory' as const }
    await call('topic.knowledge.source', { spaceId: realSpaceId, expectedRevision: 0, action: 'add', source: realSource })
    await call('topic.knowledge.source', { spaceId: realOtherSpaceId, expectedRevision: 0, action: 'add', source: otherSource })
    await dom.render(<ProjectKnowledgePanel workspace={realWorkspace} spaceId={realSpaceId} resource={realResource}
      candidate={null} onClear={vi.fn()} onClose={vi.fn()} />)
    await vi.waitFor(() => expect(dom.container.textContent).toContain('docs/search.md'))
    await chooseProject(realOtherSpaceId)
    await vi.waitFor(() => expect(dom.container.textContent).toContain('Read-only knowledge from the selected project'))
    await vi.waitFor(() => expect(dom.container.textContent).toContain('docs/search.md'))
    await dom.click(`button[title="local · ${otherPath}/docs/search.md"]`)
    await vi.waitFor(() => expect(open).toHaveBeenCalledWith(realOtherWorkspace, 'docs/search.md'))
    expect(fileReads).toContainEqual(expect.objectContaining({
      spaceId: realOtherSpaceId, zoneId: realOtherResource.zoneId, path: 'docs/search.md'
    }))
    expect(focusRequests).toContainEqual(expect.objectContaining({
      operation: 'focus',
      inputPolicy: 'preserve',
      target: { kind: 'space', spaceId: realOtherSpaceId, zoneId: realOtherResource.zoneId }
    }))
    expect(useAppStore.getState().projectViewTrail.at(-1)).toMatchObject({
      spaceId: realOtherSpaceId, to: realOtherResource.zoneId, from: expect.anything()
    })
    await rm(otherDocumentPath)
    await dom.click(`button[title="local · ${otherPath}/docs/search.md"]`)
    await vi.waitFor(() => expect(dom.container.querySelector('.surface-inline-error')?.textContent).toMatch(/read|original/i))
    const retained = await call('topic.knowledge.project', { spaceId: realSpaceId, query: '' })
    expect(retained.sources).toEqual([realSource])
    const otherRetained = await call('topic.knowledge.project', { spaceId: realOtherSpaceId, query: '' })
    expect(otherRetained.sources).toEqual([otherSource])
    expect((await spatial.read())?.graph.bindings).toEqual(graph.bindings)
  } finally {
    api.topics.call = previous.topicCall
    api.spatial.read = previous.spatialRead
    api.files.readPublic = previous.fileRead
    useAppStore.setState({ executeControl: previousExecute })
    open.mockRestore()
    await server.stop()
    await rm(root, { recursive: true, force: true })
  }
})
