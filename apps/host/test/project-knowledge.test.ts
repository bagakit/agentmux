import { addProjectTopic, projectTopicZoneId } from '@agentmux/core/spatial-graph'
import { AgentMuxControlServer, connectAgentMuxRpc } from '@agentmux/core'
import { objectCliEnvironment, runCompiledObjectCli } from '../../../packages/core/test/helpers/object-cli-rpc.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { AgentMuxSpatialStateStore, parseTopicParams, parseTopicResult, type ProjectKnowledgeSource } from '@agentmux/core'
import { createHostContent } from '../src/content-owner.js'
import { OrdinaryWorkspaceFiles } from '../src/ordinary-files.js'
import { changeProjectSource, projectKnowledge } from '../src/project-knowledge.js'

const roots: string[] = []
afterEach(async () => { vi.restoreAllMocks(); for (const root of roots.splice(0)) await rm(root, { recursive:true, force:true }) })
async function fixture(git = false) {
  const root = await mkdtemp(join(tmpdir(), 'amux-knowledge-')); roots.push(root)
  const workspacePath = join(root,'workspace'), hostId = 'local', workspaceId = 'w', spaceId = 's'
  const workspace = { id: workspaceId, name:'Project', hostId, path:workspacePath }
  const configurationPath = join(root,'config.json'), statePath = join(root,'spatial.json')
  await writeFile(configurationPath,JSON.stringify({ hosts:[{id:hostId,kind:'local',label:'Local'}],workspaces:[workspace] }))
  const spatial = new AgentMuxSpatialStateStore(statePath)
  const zones = ['first','second'].map(zoneId => ({zoneId,workspaceId,hostId,kind:git?'worktree' as const:'directory' as const,branch:git?zoneId:null,directoryPath:join(workspacePath,zoneId)}))
  if (git) {
    const cwd = zones[0]!.directoryPath
    await mkdir(cwd,{recursive:true})
    const run = (...args:string[]) => execFileSync('git',['-c','core.hooksPath=/dev/null',...args],{cwd})
    run('init','-q','-b','first')
    run('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','--no-gpg-sign','-qm','fixture')
    run('worktree','add','-q','-b','second',zones[1]!.directoryPath)
  }
  for (const z of zones) {
    await mkdir(join(z.directoryPath,'docs'),{recursive:true})
    await writeFile(join(z.directoryPath,'docs','search.md'),'# Evidence ' + z.zoneId)
    await writeFile(join(z.directoryPath,'docs','ignored.txt'),'private')
  }
  await spatial.commit({expectedRevision:0,graph:{
    spaces:[{spaceId, kind:'folder',name:'Project',hostId,directoryPath:workspacePath,projectId:spaceId}],
    zones, bindings:zones.map(({ zoneId })=>({ spaceId, zoneId })), tabs:[],regions:[],layouts:{},tabLayouts:{},resources:{}
  }})
  const ordinary = new OrdinaryWorkspaceFiles()
  const content = createHostContent({configurationPath,spatial:new AgentMuxSpatialStateStore(statePath),files:ordinary})
  const open = () => createHostContent({configurationPath,spatial:new AgentMuxSpatialStateStore(statePath),files:ordinary}).topics!
  const source = (zoneId: string, file=false):ProjectKnowledgeSource => ({
    kind:file?'markdown':'directory',path:file?'docs/search.md':'docs',
    resource:{ hostId,workspaceId,workspacePath,zoneId,zonePath:join(workspacePath,zoneId) }
  })
  const owner = open()
  const change = (source: ProjectKnowledgeSource,expectedRevision: number,action:'add'|'remove'='add') =>
    owner.call('topic.knowledge.source',{spaceId,source,expectedRevision,action})
  return { root,workspacePath,spaceId,spatial,source,change,open,ordinary,files:content.files }
}
describe('work-knowledge', () => {
it.each([false,true])('retains the original subdirectory across reopen and never copies Markdown (git %s)',async git => {
  const {spaceId,source,change,open,workspacePath,ordinary}=await fixture(git)
  expect(await change(source('first'),0)).toMatchObject({revision:1,diskDurability:'confirmed'})
  await expect(change(source('second'),0)).rejects.toThrow()
  await change(source('second'),1)
  await change(source('first',true),2)
  const read = vi.spyOn(ordinary,'read')
  const owner = open()
  const saved = await owner.call('topic.knowledge.project',{spaceId})
  expect(saved.sources).toEqual([source('first'),source('second'),source('first',true)])
  const names = await owner.call('topic.knowledge.project',{spaceId,query:''})
  expect(names.documents).toEqual([{sourceIndex:0,path:'docs/search.md',snippet:null},{sourceIndex:1,path:'docs/search.md',snippet:null}])
  expect(read).not.toHaveBeenCalled()
  const input = { spaceId,query:'evidence' }
  const result = parseTopicResult('topic.knowledge.project',await owner.call('topic.knowledge.project',input),input)
  expect(result.documents,result.unavailable.join(' ')).toEqual([
    {path:'docs/search.md',sourceIndex:0,snippet:'# Evidence first'},
    {path:'docs/search.md',sourceIndex:1,snippet:'# Evidence second'}
  ])
  expect(read).toHaveBeenCalledTimes(2)
  const first=join(workspacePath,'first','docs')
  await change(source('first'),3,'remove')
  expect(await readdir(first)).toEqual(['ignored.txt','search.md'])
  expect(await readFile(join(first,'search.md'),'utf8')).toEqual('# Evidence first')
  await rm(join(first,'search.md'))
  const expired = await owner.call('topic.knowledge.project',{spaceId,query:''})
  expect(expired.documents).toEqual([{path:'docs/search.md',sourceIndex:0,snippet:null}])
  expect(expired.unavailable.length).toBeGreaterThan(0)
  const partial = await owner.call('topic.knowledge.project',{spaceId,query:'evidence'})
  expect(partial.documents,partial.unavailable.join(' ')).toEqual([{path:'docs/search.md',sourceIndex:0,snippet:'# Evidence second'}])
  expect(partial.unavailable.length).toBeGreaterThan(0)
},30000)
it('keeps the saved reference when the original Zone is repointed',async()=>{
  const {spaceId,source,change,open,spatial,workspacePath}=await fixture()
  await change(source('first'),0)
  const {revision,graph}=(await spatial.read())!
  graph.zones[0]!.directoryPath=join(workspacePath,'second')
  await spatial.commit({expectedRevision:revision,graph})
  const stale=await open().call('topic.knowledge.project',{spaceId,query:'evidence'})
  expect(stale.documents).toEqual([])
  expect(stale.unavailable[0]).toMatch(/changed/)
  expect(stale.sources).toEqual([source('first')])
  expect(()=>parseTopicParams('topic.knowledge.source',{spaceId,action:'add',source:{...source('first'),path:'../docs'},expectedRevision:1})).toThrow()
  expect(()=>parseTopicResult('topic.knowledge.project',{...stale,documents:[{path:'private.md',sourceIndex:0,snippet:null}]},{spaceId})).toThrow()
})
it('preserves the source set on stale changes and rejects an exact duplicate add',async()=>{
  const {spaceId,source,change,open}=await fixture()
  const first=source('first')
  await change(first,0)
  await expect(change(first,1)).rejects.toThrow(/already included/i)
  await expect(change(source('second'),0)).rejects.toThrow()
  expect(await open().call('topic.knowledge.project',{spaceId})).toMatchObject({revision:1,sources:[first]})
})
it('keeps a standalone Markdown source discoverable and removable without touching its file',async()=>{
  const {spaceId,source,change,open,workspacePath}=await fixture()
  const file=source('first',true)
  await change(file,0)
  const listed=await open().call('topic.knowledge.project',{spaceId,query:''})
  expect(listed.documents).toEqual([{sourceIndex:0,path:'docs/search.md',snippet:null}])
  const found=await open().call('topic.knowledge.project',{spaceId,query:'evidence first'})
  expect(found.documents).toEqual([{sourceIndex:0,path:'docs/search.md',snippet:'# Evidence first'}])
  await change(file,1,'remove')
  expect(await readFile(join(workspacePath,'first','docs','search.md'),'utf8')).toBe('# Evidence first')
})
it('rejects an incorrect Files resource during project discovery',async()=>{
  const f=await fixture(), source=f.source('first')
  await f.change(source,0)
  const wrong={...source.resource,zonePath:join(f.workspacePath,'second'),path:'second/docs'}
  const files={
    list:async()=>({resource:wrong,result:{status:'listed',files:['search.md'],complete:true,omitted:'none',partialReason:null}}),
    stat:async()=>({resource:wrong,result:{status:'observed',observation:{entry:{kind:'directory'}}}}),
    read:async()=>({resource:wrong,result:{status:'read',document:{path:'second/docs/search.md',content:'# Wrong',revision:'sha256:'+'0'.repeat(64)}}})
  }
  const result=await projectKnowledge({spaceId:f.spaceId,query:'search'},files as never,f.spatial)
  expect(result.documents).toEqual([])
  expect(result.unavailable.join(' ')).toContain('changed')
  expect(await f.open().call('topic.knowledge.project',{spaceId:f.spaceId})).toMatchObject({revision:1,sources:[source]})
  await expect(changeProjectSource({spaceId:f.spaceId,source:f.source('second'),action:'add',expectedRevision:1},
    { stat:async()=>({resource:wrong,result:{status:'observed',observation:{entry:{kind:'directory'}}}}) } as never,f.spatial)).rejects.toThrow(/changed/)
})
it('rejects a plain directory Space without a Project owner before reading or writing resources', async () => {
  const f = await fixture()
  const current = (await f.spatial.read())!
  const orphanSpaceId = 'orphan-directory-space'
  const orphanZoneId = 'orphan-directory-zone'
  const orphanPath = join(f.workspacePath, 'orphan')
  await mkdir(join(orphanPath, 'docs'), { recursive: true })
  await writeFile(join(orphanPath, 'docs', 'search.md'), '# Orphan')
  await f.spatial.commit({ expectedRevision: current.revision, graph: {
    ...current.graph,
    spaces: [...current.graph.spaces, { spaceId: orphanSpaceId, kind: 'folder', name: 'Orphan', hostId: 'local', directoryPath: orphanPath, projectId: null }],
    zones: [...current.graph.zones, { zoneId: orphanZoneId, workspaceId: 'w', hostId: 'local', kind: 'directory', directoryPath: orphanPath, branch: null }],
    bindings: [...current.graph.bindings, { spaceId: orphanSpaceId, zoneId: orphanZoneId }]
  } })
  const owner = f.open()
  await expect(owner.call('topic.knowledge.project', { spaceId: orphanSpaceId })).rejects.toMatchObject({ code: 'PROJECT_KNOWLEDGE_RESOURCE_CHANGED' })
  const orphanSource: ProjectKnowledgeSource = { kind: 'directory', path: 'docs', resource: {
    hostId: 'local', workspaceId: 'w', workspacePath: f.workspacePath, zoneId: orphanZoneId, zonePath: orphanPath
  } }
  await expect(owner.call('topic.knowledge.source', { spaceId: orphanSpaceId, source: orphanSource, expectedRevision: 0, action: 'add' }))
    .rejects.toMatchObject({ code: 'PROJECT_KNOWLEDGE_RESOURCE_CHANGED' })
  const after = (await f.spatial.read())!
  expect(after.graph.resources['owned:project-knowledge:' + orphanSpaceId]).toBeUndefined()
})
it('serves add, search and removal through the compiled CLI and original Host', async () => {
  const f = await fixture()
  const server = new AgentMuxControlServer({socketPath:join(f.root,'control.sock'),coreClients:()=>[],topics:f.open()})
  await server.start()
  const cli = async (args:string[], input?:unknown) => {
    const reply = await runCompiledObjectCli(['topic','knowledge',...args],objectCliEnvironment(f.root),input ? JSON.stringify(input) : '')
    expect(reply.code,reply.stderr).toBe(0)
    return JSON.parse(reply.stdout).result
  }
  try {
    const {spaceId}=f
    const {revision}=await cli(['project','--space',spaceId])
    const source={...f.source('second'),path:'.'}
    const added=await cli(['source','--input','-'],{spaceId,source,action:'add',expectedRevision:revision})
    expect(added.diskDurability).toBe('confirmed')
    const listing=await cli(['project','--space',spaceId,'--query','Evidence'])
    expect(listing.documents).toEqual([{sourceIndex:0,path:'docs/search.md',snippet:'# Evidence second'}])
    expect(listing.sources).toEqual([source])
    const removed=await cli(['source','--input','-'],{spaceId,source,action:'remove',expectedRevision:added.revision})
    expect(removed.sources).toEqual([])
  } finally { await server.stop() }
},60000)

it('bounds body reads across sources and keeps filename discovery usable after truncation',async()=>{
  const f=await fixture(), {spaceId,source,change,open,ordinary,workspacePath}=f
  const payload='x'.repeat(128 * 1024)
  for (const zone of ['first','second']) {
    await writeFile(join(workspacePath,zone,'docs','search.md'),payload)
    for (let i=0;i<17;i++) await writeFile(join(workspacePath,zone,'docs',i+'.md'),payload)
    await change(source(zone),zone === 'first'?0:1)
  }
  const owner=open(), read=vi.spyOn(ordinary,'read')
  const results=await projectKnowledge({spaceId,query:'xxx'},f.files as never,f.spatial)
  expect(results.documents).toHaveLength(32)
  expect(results.unavailable.join(' ')).toContain('Content scan limit')
  expect(results.nextCursor).toEqual(expect.any(String))
  expect(read).toHaveBeenCalledTimes(32)
  const continued=await projectKnowledge({spaceId,query:'xxx',cursor:results.nextCursor!},f.files as never,f.spatial)
  expect(continued.documents).toHaveLength(4)
  expect(continued.nextCursor ?? null).toBeNull()
  read.mockClear()
  const names=await owner.call('topic.knowledge.project',{spaceId,query:''})
  expect(names.documents).toHaveLength(36)
  expect(read).not.toHaveBeenCalled()
},30000)

it('finds Markdown after a large non-Markdown prefix without reading irrelevant bodies',async()=>{
  const {spaceId,source,change,open,ordinary,workspacePath}=await fixture()
  const directory=join(workspacePath,'first','docs')
  await rm(join(directory,'search.md'))
  for (let index=0;index<700;index++) await writeFile(join(directory,`${String(index).padStart(4,'0')}.txt`),'irrelevant')
  await writeFile(join(directory,'target.md'),'# Incremental evidence')
  await change(source('first'),0)
  const read=vi.spyOn(ordinary,'read')
  const result=await open().call('topic.knowledge.project',{spaceId,query:'target'})
  expect(result.documents).toEqual([{sourceIndex:0,path:'docs/target.md',snippet:null}])
  expect(read).not.toHaveBeenCalled()
})

it('rejects a concurrent source mutation after its original observation and keeps the winner',async()=>{
  const f=await fixture(), first=f.source('first'), second=f.source('second')
  let entered!:()=>void, release!:()=>void
  const enteredPromise=new Promise<void>(resolve=>{entered=resolve}), releasePromise=new Promise<void>(resolve=>{release=resolve})
  const stat=vi.spyOn(f.ordinary,'statPath')
  let blocked=false
  stat.mockImplementation(async(...args)=>{
    if (!blocked) { blocked=true; entered(); await releasePromise }
    return await OrdinaryWorkspaceFiles.prototype.statPath.apply(f.ordinary,args)
  })
  const pending=f.change(first,0)
  await enteredPromise
  await f.change(second,0)
  release()
  await expect(pending).rejects.toThrow()
  expect(await f.open().call('topic.knowledge.project',{spaceId:f.spaceId})).toMatchObject({revision:1,sources:[second]})
})

it('returns the exact original file through RPC and preserves later bytes on a stale write',async()=>{
  const f=await fixture(), source=f.source('first')
  await f.change(source,0)
  if (!f.files) throw new Error('The Project fixture must expose the original Files owner.')
  const server=new AgentMuxControlServer({socketPath:join(f.root,'file-write.sock'),coreClients: () => [],topics:f.open(),files:f.files})
  await server.start()
  const client=await connectAgentMuxRpc({endpoint:{transport:'unix',path:join(f.root,'file-write.sock')}})
  try {
    const listing=await client.call('topic.knowledge.project',{spaceId:f.spaceId,query:'evidence'})
    const document=listing.documents[0]!, originalSource=listing.sources[document.sourceIndex]!
    const target={zoneId:originalSource.resource.zoneId,spaceId:f.spaceId,path:document.path,
      expectedResource:{hostId:originalSource.resource.hostId,workspaceId:originalSource.resource.workspaceId,workspacePath:originalSource.resource.workspacePath}}
    const original=await client.call('file.read',target)
    expect(original.result).toMatchObject({status:'read',document:{path:'first/docs/search.md',content:'# Evidence first'}})
    if (original.result.status!=='read' || !original.resource) throw new Error('The original Markdown read was not confirmed.')
    const saved=await client.call('file.write',{...target,expectedResource:original.resource,expectedRevision:original.result.document.revision,content:'# External edit'})
    expect(saved.result).toMatchObject({status:'written'})
    const stale=await client.call('file.write',{...target,expectedResource:original.resource,expectedRevision:original.result.document.revision,content:'# Stale Agent edit'})
    expect(stale.result).toMatchObject({status:'conflict'})
    const current=await client.call('file.read',target)
    expect(current.result).toMatchObject({status:'read',document:{content:'# External edit'}})
  } finally { await client.dispose(); await server.stop() }
},60000)

it.each([false, true])('repairs an explicitly reselected source after its Topic left the Project (file %s)', async file => {
  const { spaceId, spatial, open, source, root } = await fixture()
  const initial = (await spatial.read())!, targetSpaceId = 'research', topicId = '23456789ABCD'
  initial.graph.spaces.push({ ...initial.graph.spaces[0]!, spaceId: targetSpaceId, projectId: targetSpaceId,
    directoryPath: join(root, 'research') })
  const before = await spatial.commit({ expectedRevision: initial.revision, graph: initial.graph })
  const server = new AgentMuxControlServer({ coreClients: () => [], topics: open(), spatialState: spatial })
  const context = { transport: 'unix', principal: { kind: 'user', id: 'local-user:test' } } as const
  try {
    const { zoneId } = await server.callRpc('space.project-topic.create', {
      spaceId, topicId, sourceZoneId: 'first', expectedRevision: before.revision, title: 'Research'
    }, context)
    const original = source('first', file), viaTopic = { ...original, resource: { ...original.resource, zoneId } }
    const add = (source: ProjectKnowledgeSource, expectedRevision: number) =>
      server.callRpc('topic.knowledge.source', { spaceId, source, expectedRevision, action: 'add' }, context)
    await add(viaTopic, 0)
    await add(source('second'), 1)
    await expect(add(original, 2)).rejects.toMatchObject({ code: 'PROJECT_KNOWLEDGE_SOURCE_INCLUDED' })
    await server.callRpc('space.project-topic.transfer', { spaceId, targetSpaceId, topicId,
      confirmation: 'transfer', expectedRevision: (await spatial.read())!.revision }, context)
    const partial = await server.callRpc('topic.knowledge.project', { spaceId, query: 'Evidence' }, context)
    expect(partial.sources).toEqual([viaTopic, source('second')])
    expect(partial.unavailable).toHaveLength(1)
    expect(partial.documents).toMatchObject([{ sourceIndex: 1, snippet: '# Evidence second' }])
    await expect(add(original, 1)).rejects.toMatchObject({ code: 'PROJECT_KNOWLEDGE_RESOURCE_CHANGED' })
    const repaired = await add(original, 2)
    expect(repaired).toMatchObject({ revision: 3, sources: [original, source('second')], diskDurability: 'confirmed' })
    const reopened = await open().call('topic.knowledge.project', { spaceId, query: 'Evidence' })
    expect(reopened.unavailable).toEqual([])
    expect(reopened.documents).toMatchObject([{ sourceIndex: 0, snippet: '# Evidence first' }, { sourceIndex: 1, snippet: '# Evidence second' }])
    expect((await open().call('topic.knowledge.project', { spaceId: targetSpaceId })).sources).toEqual([])
  } finally { await server.stop() }
})

it('keeps the original source when its binding returns during revalidation', async () => {
  const { spatial, open, change, ordinary, source, spaceId } = await fixture()
  const original = source('first'), binding = { kind: 'zone-space' as const, spaceId, zoneId: 'first' }
  await change(original, 0)
  const before = (await spatial.read())!, topicId = '23456789ABCD'
  const graph = addProjectTopic(before.graph, { spaceId, sourceZoneId: 'first', topicId, title: 'Shared', expectedRevision: before.revision })
  await spatial.commit({ expectedRevision: before.revision, graph })
  await spatial.bind(binding, true)
  vi.spyOn(ordinary, 'statPath').mockImplementationOnce(async (...args) => {
    await spatial.bind(binding, false)
    return await OrdinaryWorkspaceFiles.prototype.statPath.apply(ordinary, args)
  })
  const replacement = { ...original, resource: { ...original.resource, zoneId: projectTopicZoneId(topicId) } }
  await expect(change(replacement, 1)).rejects.toMatchObject({ code: 'PROJECT_KNOWLEDGE_RESOURCE_CHANGED' })
  const saved = await open().call('topic.knowledge.project', { spaceId, query: 'Evidence' })
  expect(saved).toMatchObject({ revision: 1, sources: [original], unavailable: [], documents: [{ snippet: '# Evidence first' }] })
})

it('shares a source across sibling Topics without changing its original Zone or reading overlapping Markdown twice',async()=>{
  const {spaceId,source,change,open,ordinary,spatial}=await fixture()
  const {revision,graph}=(await spatial.read())!
  const topicId='23456789ABCD'
  const withTopic=addProjectTopic(graph,{spaceId,sourceZoneId:'first',topicId,title:'Research',expectedRevision:revision})
  await spatial.commit({expectedRevision:revision,graph:withTopic})
  const original=source('first')
  const resource={...original.resource,zoneId:projectTopicZoneId(topicId)}
  await change(original,0)
  await expect(change({...original,resource},1)).rejects.toThrow(/already included/i)
  const owner=open()
  expect(await owner.call('topic.knowledge.project',{spaceId})).toMatchObject({revision:1,sources:[original]})
  const file={...source('first',true),resource}
  await change(file,1)
  await change(source('second'),2)
  const read=vi.spyOn(ordinary,'read')
  const results=await owner.call('topic.knowledge.project',{spaceId,query:'evidence'})
  expect(results.unavailable).toEqual([])
  expect(results.documents).toEqual([
    {path:'docs/search.md',sourceIndex:0,snippet:'# Evidence first'},
    {path:'docs/search.md',sourceIndex:2,snippet:'# Evidence second'}
  ])
  expect(read).toHaveBeenCalledTimes(2)
  await change(original,3,'remove')
  const remaining=await owner.call('topic.knowledge.project',{spaceId,query:''})
  expect(remaining.sources).toEqual([file,source('second')])
  expect(remaining.documents).toHaveLength(2)
})
})
