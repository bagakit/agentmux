import { addProjectTopic, projectTopicZoneId } from '@agentmux/core/spatial-graph'
import { AgentMuxControlServer } from '@agentmux/core'
import { objectCliEnvironment, runCompiledObjectCli } from '../../../packages/core/test/helpers/object-cli-rpc.js'
import { afterEach, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { AgentMuxSpatialStateStore, parseTopicParams, parseTopicResult, type ProjectKnowledgeSource } from '@agentmux/core'
import { createHostContent } from '../src/content-owner.js'
import { OrdinaryWorkspaceFiles } from '../src/ordinary-files.js'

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
  const open = () => createHostContent({configurationPath,spatial:new AgentMuxSpatialStateStore(statePath),files:ordinary}).topics!
  const source = (zoneId: string, file=false):ProjectKnowledgeSource => ({
    kind:file?'markdown':'directory',path:file?'docs/search.md':'docs',
    resource:{ hostId,workspaceId,workspacePath,zoneId,zonePath:join(workspacePath,zoneId) }
  })
  const owner = open()
  const change = (source: ProjectKnowledgeSource,expectedRevision: number,action:'add'|'remove'='add') =>
    owner.call('topic.knowledge.source',{spaceId,source,expectedRevision,action})
  return { root,workspacePath,spaceId,spatial,source,change,open,ordinary }
}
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
  const {spaceId,source,change,open,ordinary,workspacePath}=await fixture()
  const payload='x'.repeat(128 * 1024)
  for (const zone of ['first','second']) {
    await writeFile(join(workspacePath,zone,'docs','search.md'),payload)
    for (let i=0;i<17;i++) await writeFile(join(workspacePath,zone,'docs',i+'.md'),payload)
    await change(source(zone),zone === 'first'?0:1)
  }
  const owner=open(), read=vi.spyOn(ordinary,'read')
  const results=await owner.call('topic.knowledge.project',{spaceId,query:'xxx'})
  expect(results.documents).toHaveLength(32)
  expect(results.unavailable.join(' ')).toContain('Content scan limit')
  expect(read).toHaveBeenCalledTimes(32)
  read.mockClear()
  const names=await owner.call('topic.knowledge.project',{spaceId,query:''})
  expect(names.documents).toHaveLength(36)
  expect(read).not.toHaveBeenCalled()
},30000)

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
