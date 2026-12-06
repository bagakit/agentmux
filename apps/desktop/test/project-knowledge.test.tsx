// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { addProjectTopic, projectTopicZoneId } from '@agentmux/core/spatial-graph'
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

const dom = composerDOM()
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
  useAppStore.setState({ spaceZoneBindings: desktopBindingsFromSpatial(graph, state.config!), workbenchSpaceSelection: currentSelection })
  const otherResource = { zoneId: workspaceZoneId(otherSpaceId, otherWorkspace.id), workspaceId: otherWorkspace.id,
    workspacePath: otherWorkspace.path, zonePath: otherWorkspace.path, hostId: otherWorkspace.hostId }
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
  const picker = dom.container.querySelector<HTMLSelectElement>('select[aria-label="Original project for Markdown"]')!
  await act(async () => {
    picker.value = otherSpaceId
    picker.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await vi.waitFor(() => expect(call).toHaveBeenCalledWith('topic.knowledge.project', { spaceId: otherSpaceId, query: '' }))
  await dom.click(`button[title="local · ${otherWorkspace.path}/docs/search.md"]`)
  await vi.waitFor(() => expect(execute).toHaveBeenCalledWith(expect.objectContaining({
    operation: 'focus',
    target: { kind: 'space', spaceId: otherSpaceId, zoneId: otherResource.zoneId },
    inputPolicy: 'preserve'
  })))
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
  let links = emptyLinks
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
  const picker = dom.container.querySelector<HTMLSelectElement>('select[aria-label="Original project for Markdown"]')!
  await act(async () => {
    picker.value = otherSpaceId
    picker.dispatchEvent(new Event('change', { bubbles: true }))
  })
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
