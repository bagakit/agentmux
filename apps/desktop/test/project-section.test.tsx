// @vitest-environment happy-dom
import { act } from 'react'
import { mkdtempSync, realpathSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OrdinaryWorkspaceFiles } from '../../host/src/ordinary-files'
import { afterAll, expect, it, vi } from 'vitest'
import type { ProjectSectionLink } from '@agentmux/core/control'
import { addProjectTopic, projectTopicZoneId } from '@agentmux/core/spatial-graph'
import { createWorkspaceLayout } from '@agentmux/layout'
import { desktopBindingsFromSpatial, desktopSpatialGraph } from '../src/renderer/src/lib/desktop-spatial-state'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { directoryIdentity, workspaceZoneId } from '../src/shared/space-addresses'
import { fileDocumentKey } from '../src/renderer/src/lib/workbench-tabs'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'
import { ProjectKnowledgePanel } from '../src/renderer/src/components/ProjectKnowledgePanel'
import * as clipboard from '../src/renderer/src/lib/clipboard-copy'

const dom = composerDOM()
const root = realpathSync(mkdtempSync(join(tmpdir(), 'amux-section-')))
afterAll(async() => { await rm(root,{recursive:true,force:true}) })
const workspace = { id:'repo', hostId:'local', path:root, name:'Search', kind:'folder' as const }
const spaceId = directoryIdentity(workspace.hostId, workspace.path)
const target = { zoneId:workspaceZoneId(spaceId,workspace.id),workspaceId:workspace.id,workspacePath:workspace.path,
  zonePath:workspace.path,hostId:workspace.hostId }
const path = 'docs/ranking.md'
const topicId = '23456789ABCD', topicZoneId = projectTopicZoneId(topicId)
const scope = { spaceId, topicZoneId }
const link = { kind:'section' as const, heading:'Ranking', target, targetSpaceId:spaceId, path }
const outlineButton = '[aria-label="Markdown sections docs/ranking.md"]'
const edit = '[aria-label="Edit original section Ranking"]'
const content = '# Project\n\n## Ranking\nProposal\n## Other\n## Other\n'
const original = { path, content, revision:'original' }
const read = { resource:{...target,path}, result:{status:'read' as const,document:original} }

const tree = {...workspace,id:'tree',path:fixturePath('elsewhere/tree'),repoPath:workspace.path,kind:'worktree' as const}
const otherTarget = {...target,workspaceId:tree.id,workspacePath:tree.path,zonePath:tree.path,zoneId:workspaceZoneId(spaceId,tree.id)}
async function setup(other = false, linked: ProjectSectionLink[] = []) {
  const config = { ...composerConfig,workspaces:other?[workspace,tree]:[workspace] }
  useAppStore.setState({ config,activeWorkspaceId:workspace.id,mainSurface:'workbench',layouts:{repo:createWorkspaceLayout('group'),tree:createWorkspaceLayout('trial')},
    tabs:{},spaceZoneBindings:{},workbenchSpaceSelection:null,scratchTopicSnapshots:{},topicCategories:[],projectGroups:[],
    documents:{},dirtyDocuments:{},documentIssues:{},documentGenerations:{},documentRevealTargets:{},editorRegionModes:{},
    documentObservationGenerations:{},workspaceFileRevisions:{},closingWorkbenchViews:{},lastActiveFileByWorkspace:{} })
  const graph = addProjectTopic(desktopSpatialGraph(useAppStore.getState(),[]), {spaceId,sourceZoneId:target.zoneId,title:'Research',topicId,expectedRevision:1})
  useAppStore.setState({ spaceZoneBindings:desktopBindingsFromSpatial(graph,config),
    workbenchSpaceSelection:{spaceId,zoneId:topicZoneId,workspaceId:workspace.id,tabId:null,groupId:'group',regionId:null,topicId:null} })
  const files = vi.spyOn(api.files,'readPublic').mockResolvedValue(read)
  const topic = vi.spyOn(api.topics,'call').mockResolvedValueOnce({...scope,revision:5,links:other?[{...link,target:otherTarget}]:linked})
    .mockResolvedValueOnce(other ? {spaceId,revision:3,sources:[],documents:[],unavailable:[]} : {spaceId,revision:2,sources:[{resource:target,kind:'directory',path:'docs'}],
      documents:[{path,sourceIndex:0,snippet:null}],unavailable:[]})
  const props={workspace,spaceId,resource:{...target,zoneId:topicZoneId},candidate:null,onClear:vi.fn(),onClose:vi.fn()}
  await dom.render(<ProjectKnowledgePanel {...props}/>)
  return { files, topic }
}

it('copies and links only unambiguous headings to the current Topic, retaining the original file Zone',async()=>{
  const {topic,files}=await setup()
  expect(files).not.toHaveBeenCalled()
  await dom.click(outlineButton)
  expect(files).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({path,spaceId,zoneId:target.zoneId,maxBytes:128*1024}))
  expect(dom.container.querySelectorAll('[aria-label="Edit original section Other"]:disabled')).toHaveLength(2)
  expect(dom.container.querySelector('[aria-label="Link section Other"]')).toBeNull()
  const copy=vi.spyOn(clipboard,'copyTextToClipboard').mockResolvedValue(true)
  await dom.click('[aria-label="Copy section Ranking"]')
  expect(JSON.parse(copy.mock.calls[0]![0])).toEqual(link)
  topic.mockResolvedValueOnce({...scope,links:[link],revision:6,diskDurability:'confirmed'})
  await dom.click('[aria-label="Link section Ranking"]')
  expect(topic).toHaveBeenCalledWith('topic.project.link',{...scope,action:'add',link,expectedRevision:5})
  await dom.click('[aria-label="Close sections"]')
  expect(dom.container.textContent).toContain('Linked sections')
  files.mockResolvedValueOnce({...read,result:{status:'read',document:{...original,content:content+'## Ranking'}}})
  await dom.click(edit)
  expect(dom.container.textContent).toContain('missing or repeated')
  expect(useAppStore.getState().tabs).toEqual({})
  topic.mockResolvedValueOnce({...scope,links:[],revision:7,diskDurability:'confirmed'})
  await dom.click('[aria-label="Unlink section Ranking"]')
  expect(topic).toHaveBeenCalledWith('topic.project.link',{...scope,action:'remove',link,expectedRevision:6})
})
it('unlinks the exact CLI section without a target Space and keeps the explicit foreign reference', async () => {
  const implicit = { kind: 'section' as const, target, path, heading: link.heading, share: 'files' as const }
  const foreign = { ...implicit, targetSpaceId: 'other-space' }
  const { topic } = await setup(false, [foreign, implicit])
  await dom.click(outlineButton)
  expect(dom.container.querySelector('[aria-label="Link section Ranking"]')).toBeNull()
  topic.mockResolvedValueOnce({ ...scope, revision: 6, links: [foreign], diskDurability: 'confirmed' })
  await dom.click('[aria-label="Unlink section Ranking"]')
  expect(topic).toHaveBeenLastCalledWith('topic.project.link', {
    ...scope, link: implicit, action: 'remove', expectedRevision: 5
  })
  expect(dom.container.querySelector('[aria-label="Link section Ranking"]')).toBeTruthy()
  await dom.click('[aria-label="Close sections"]')
  expect(dom.container.querySelector('[aria-label="Locate and edit original section Ranking"]')).toBeTruthy()
})

it('refuses an outline from a different original directory',async()=>{
  const {files}=await setup()
  files.mockResolvedValueOnce({...read,resource:{...read.resource,zonePath:fixturePath('other')}})
  await dom.click(outlineButton)
  expect(dom.container.textContent).toContain('original directory changed')
  expect(dom.container.querySelector(edit)).toBeNull()
})
it('edits in the original file Region at its current line and keeps the user draft on revision conflict',async()=>{
  await setup()
  vi.spyOn(api.files,'observe').mockResolvedValue(undefined)
  vi.spyOn(api.files,'unobserve').mockResolvedValue(undefined)
  vi.spyOn(api.files,'read').mockResolvedValueOnce({status:'read',document:{...original,content:'\n'+content,revision:'fresh'}})
    .mockResolvedValue({status:'read',document:{...original,content:'External edit',revision:'changed'}})
  const write = vi.spyOn(api.files,'write').mockResolvedValue({status:'conflict',observedRevision:'changed'})
  const error=vi.spyOn(useAppStore.getState(),'reportError').mockImplementation(()=>{})
  await dom.click(outlineButton)
  await dom.click(edit)
  const state=useAppStore.getState()
  // The isolated store has no durable Workbench. A save warning must not block the live editor.
  for (const [issue] of error.mock.calls) expect(String(issue)).toContain('SPACE_SAVE_UNCONFIRMED')
  const {tabId,regionId,zoneId}=state.workbenchSpaceSelection!
  expect(zoneId).toBe(topicZoneId)
  const surface=state.tabs[tabId!]!.regions[regionId!]!
  if (surface.kind!=='file') throw new Error('Expected a File Region')
  const key=fileDocumentKey(surface)
  expect(state.editorRegionModes[regionId!]).toBe('edit')
  expect(state.documentRevealTargets[key]).toEqual({regionId,line:4})
  const draft=content.replace('Proposal','Revised')
  await act(async()=>{
    state.updateDocument(tabId!,draft,regionId!)
    await state.saveDocument(tabId!,regionId!)
  })
  expect(write).toHaveBeenCalledTimes(1)
  expect(write.mock.calls[0]!.slice(0,2)).toEqual([workspace.id,expect.objectContaining({path,content:draft,expectedRevision:'fresh'})])
  expect(useAppStore.getState().documents[key]?.content).toBe(draft)
  expect(useAppStore.getState().dirtyDocuments[key]).toBe(true)
  expect(useAppStore.getState().documentIssues[key]).toMatchObject({kind:'changed',observed:{revision:'changed'}})
})

it('writes to the original Markdown and keeps external disk changes and a later local draft after conflict',async()=>{
  const {files}=await setup()
  const disk = new OrdinaryWorkspaceFiles()
  const filename = join(root,path)
  await mkdir(join(root,'docs'),{recursive:true})
  await writeFile(filename,content)
  files.mockImplementation(async params => ({resource:read.resource,result:await disk.read(workspace,params.path)}))
  vi.spyOn(api.files,'observe').mockResolvedValue(undefined)
  vi.spyOn(api.files,'unobserve').mockResolvedValue(undefined)
  vi.spyOn(api.files,'read').mockImplementation(async(id,name)=>{
    expect(id).toBe(workspace.id)
    return disk.read(workspace,name)
  })
  const write = vi.spyOn(api.files,'write').mockImplementation(async(id,input)=>{
    expect(id).toBe(workspace.id)
    return disk.write(workspace,input)
  })
  vi.spyOn(useAppStore.getState(),'reportError').mockImplementation(()=>{})
  await act(async()=>{
    dom.container.querySelector<HTMLButtonElement>(outlineButton)!.click()
  })
  await act(async()=>{ await files.mock.results[0]!.value })
  await act(async()=>{
    dom.container.querySelector<HTMLButtonElement>(edit)!.click()
    await vi.waitFor(()=>expect(useAppStore.getState().workbenchSpaceSelection?.regionId).toBeTruthy(),{timeout:5000})
  })
  const state=useAppStore.getState()
  const {tabId,regionId}=state.workbenchSpaceSelection!
  const surface=state.tabs[tabId!]!.regions[regionId!]!
  if(surface.kind!=='file') throw new Error('Expected an editable file')
  const key=fileDocumentKey(surface)
  const revision=state.documents[key]!.revision
  const updated=content.replace('Proposal','Reviewed')
  const save = (text:string) => act(async()=>{
    state.updateDocument(tabId!,text,regionId!)
    await state.saveDocument(tabId!,regionId!)
  })
  await save(updated)
  expect(write.mock.calls[0]![1]).toMatchObject({path,expectedRevision:revision})
  expect(await readFile(filename,'utf8')).toBe(updated)
  const second=useAppStore.getState().documents[key]!.revision
  expect(second).not.toBe(revision)
  const external=updated+'\nChange outside the editor'
  await writeFile(filename,external)
  const draft=updated.replace('Reviewed','Later draft')
  await save(draft)
  expect(write.mock.calls[1]![1]).toMatchObject({path,expectedRevision:second})
  expect(await readFile(filename,'utf8')).toBe(external)
  expect(useAppStore.getState().documents[key]!.content).toBe(draft)
  expect(useAppStore.getState().documentIssues[key]).toMatchObject({kind:'changed',observed:{content:external}})
  expect(useAppStore.getState().dirtyDocuments[key]).toBe(true)
},30000)

it.each([false,true])('opens a linked worktree section without a Knowledge source and respects later navigation (changed %s)',async changed=>{
  const {files}=await setup(true)
  const control=vi.spyOn(useAppStore.getState(),'executeControl')
  vi.spyOn(api.files,'observe').mockResolvedValue(undefined)
  vi.spyOn(api.files,'unobserve').mockResolvedValue(undefined)
  const readOriginal=vi.spyOn(api.files,'read').mockResolvedValue({status:'read',document:original})
  const error=vi.spyOn(useAppStore.getState(),'reportError').mockImplementation(()=>{})
  const remoteRead={...read,resource:{...otherTarget,path}}
  let release!: (result: typeof remoteRead) => void
  files.mockReturnValueOnce(new Promise(resolve=>{release=resolve}))
  await dom.click('[aria-label="Locate and edit original section Ranking"]')
  expect(files).toHaveBeenCalledWith(expect.objectContaining({spaceId,zoneId:otherTarget.zoneId,path}))
  expect(control).not.toHaveBeenCalled()
  await act(async()=>{
    if (changed) useAppStore.setState({workbenchSpaceSelection:null})
    release(remoteRead)
  })
  if (changed) {
    expect(control).not.toHaveBeenCalled()
    expect(useAppStore.getState().workbenchSpaceSelection).toBeNull()
    return
  }
  await act(async()=>{
    await control.mock.results[0]!.value
    await vi.waitFor(()=>expect(control.mock.calls.map(([req])=>req.operation),String(error.mock.calls)).toEqual(['focus','open.file']),{timeout:3000})
    await control.mock.results[1]!.value
  })
  const state=useAppStore.getState()
  expect(readOriginal).toHaveBeenCalledWith(tree.id,path)
  const {regionId,zoneId}=state.workbenchSpaceSelection!
  expect(zoneId).toBe(otherTarget.zoneId)
  expect(Object.values(state.documentRevealTargets)).toContainEqual({regionId,line:3})
})
