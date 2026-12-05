import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxControlServer, AgentMuxSpatialStateStore, parseTopicParams, parseTopicResult } from '@agentmux/core'
import { mintObjectId } from '@agentmux/core/object-id'
import { addProjectTopic, projectTopicZoneId } from '@agentmux/core/spatial-graph'
import { objectCliEnvironment, runCompiledObjectCli } from '../../../packages/core/test/helpers/object-cli-rpc.js'
import { createHostContent } from '../src/content-owner.js'
import { OrdinaryWorkspaceFiles } from '../src/ordinary-files.js'

const roots: string[] = []
afterEach(async () => { vi.restoreAllMocks(); for (const path of roots.splice(0)) await rm(path, { recursive: true, force: true }) })

async function project(git = false) {
  const root = await mkdtemp(join(tmpdir(), 'amux-links-'))
  roots.push(root)
  const hostId = 'local', spaceId = 'search', topicId = mintObjectId()
  const zones = ['main', 'experiment'].map(workspaceId => ({ zoneId: workspaceId, hostId, workspaceId,
    kind: git ? 'worktree' as const : 'directory' as const, directoryPath: join(root, workspaceId), branch: git ? workspaceId : null }))
  await mkdir(zones[0]!.directoryPath)
  if (git) {
    const run = (...args: string[]) => execFileSync('git', ['-c','core.hooksPath=/dev/null',...args], { cwd: zones[0]!.directoryPath })
    run('init','-q','-b','main')
    run('-c','user.name=Test','-c','user.email=test@example.invalid','commit','--allow-empty','--no-gpg-sign','--no-verify','-qm','init')
    run('worktree','add','-q','-b','experiment',zones[1]!.directoryPath)
  } else await mkdir(zones[1]!.directoryPath)
  const workspaces = zones.map(z => ({ id: z.workspaceId, path: z.directoryPath, hostId, name: 'Search' }))
  const configurationPath = join(root,'config.json'), statePath = join(root,'spatial.json')
  await writeFile(configurationPath,JSON.stringify({ hosts:[{id:hostId,kind:'local',label:'Local'}],workspaces }))
  const spatial = new AgentMuxSpatialStateStore(statePath)
  const first = await spatial.commit({ expectedRevision: 0, graph: {
    spaces: [{ spaceId, kind:'folder', name: 'Search', directoryPath: zones[0]!.directoryPath, hostId, projectId: spaceId }],
    zones, bindings: zones.map(z => ({ spaceId, zoneId: z.zoneId })), tabs: [], regions: [], layouts: {}, tabLayouts: {}, resources: {}
  } })
  const graph = addProjectTopic(first.graph,{ spaceId, sourceZoneId:'main', topicId, title:'Ranking',expectedRevision:first.revision })
  await spatial.commit({ expectedRevision:first.revision, graph })
  const ordinary = new OrdinaryWorkspaceFiles()
  const open = () => createHostContent({configurationPath,spatial:new AgentMuxSpatialStateStore(statePath),files:ordinary}).topics!
  const zonePath = zones[1]!.directoryPath
  const target = { hostId, workspaceId:'experiment', workspacePath:zonePath, zoneId:'experiment', zonePath }
  const file = join(zonePath, 'design.md')
  await writeFile(file, '# Search\n## Ranking\nExperiment')
  await writeFile(join(zones[0]!.directoryPath,'design.md'), '# Main')
  return { root, open, spatial, ordinary, file, scope: { spaceId, topicZoneId:projectTopicZoneId(topicId) },
    workface:{kind:'workface' as const,target}, section:{kind:'section' as const,target,path:'design.md',heading:'Ranking'} }
}

it.each([false,true])('keeps a workface and a section independent across reopen, git=%s', async git => {
  const { open, ordinary, scope, file, spatial, workface, section } = await project(git)
  const before = (await spatial.read())!.graph
  const reads = vi.spyOn(ordinary,'read')
  const owner = open()
  const add = { ...scope, expectedRevision:0, action:'add' as const, link:workface }
  const saved = await owner.call('topic.project.link', add)
  expect(saved).toMatchObject({revision:1,links:[workface],diskDurability:'confirmed'})
  expect(reads).not.toHaveBeenCalled()
  await expect(owner.call('topic.project.link',{ ...add, link:section })).rejects.toThrow()
  await owner.call('topic.project.link',{ ...add, expectedRevision:1, link:section })
  expect(reads).toHaveBeenCalledTimes(1)
  expect((await open().call('topic.project.links',scope)).links).toEqual([workface,section])
  const { resources, ...after } = (await spatial.read())!.graph
  const { resources: original, ...topology } = before
  expect(after).toEqual(topology)
  expect(resources).toMatchObject(original)
  expect(JSON.stringify(resources)).not.toContain('Experiment')
  await rm(file)
  const removed = await open().call('topic.project.link',{ ...add,action:'remove',expectedRevision:2 })
  expect(removed.links).toEqual([section])
  expect((await open().call('topic.project.link',{...add,link:section,action:'remove',expectedRevision:3})).links).toEqual([])
  expect(reads).toHaveBeenCalledTimes(1)
}, 30000)

it('rejects mismatched targets and ambiguous or missing section titles without saving',async () => {
  const { open, scope, file, workface, section } = await project()
  const owner = open()
  const change = {...scope,action:'add' as const,expectedRevision:0,link:section}
  for (const text of ['# Ranking\n## Ranking','\x60\x60\x60\n# Ranking\n\x60\x60\x60']) {
    await writeFile(file,text)
    await expect(owner.call('topic.project.link',change)).rejects.toMatchObject({code:'PROJECT_SECTION_UNCONFIRMED'})
    expect(await readFile(file,'utf8')).toBe(text)
  }
  for (const target of [{ ...workface.target,zonePath:'/elsewhere' },{ ...workface.target,hostId:'other' },
    { ...workface.target,workspacePath:'/elsewhere' }, { ...workface.target,zoneId:'missing' }])
    await expect(owner.call('topic.project.link',{ ...change,link:{...workface,target} })).rejects.toThrow()
  expect(()=>parseTopicParams('topic.project.link',{...change,link:{...section,path:'../design.md'}})).toThrow()
  expect(()=>parseTopicParams('topic.project.link',{...change,link:{...workface,target:{...workface.target,zoneId:scope.topicZoneId}}})).toThrow()
  expect(()=>parseTopicResult('topic.project.link',{...scope,revision:1,diskDurability:'confirmed',links:[workface]},change)).toThrow()
  expect(await owner.call('topic.project.links',scope)).toEqual({...scope,revision:0,links:[]})
})

it('round trips the same reference through the shipping CLI and Host owner',async () => {
  const { root,open,scope,section } = await project()
  const server = new AgentMuxControlServer({ socketPath:join(root,'control.sock'),coreClients:()=>[],topics:open() })
  await server.start()
  try {
    const cli = async (args:string[],input?:unknown) => {
      const response = await runCompiledObjectCli(['topic','project',...args],objectCliEnvironment(root), input ? JSON.stringify(input):'')
      expect(response.code,response.stderr).toBe(0)
      return JSON.parse(response.stdout).result
    }
    const change = {...scope,link:section,expectedRevision:0,action:'add'}
    const added = await cli(['link','--input','-'],change)
    expect(added).toMatchObject({diskDurability:'confirmed',revision:1,links:[section]})
    const read = await cli(['links','--space',scope.spaceId,'--zone',scope.topicZoneId])
    expect(read.links).toEqual([section])
    expect((await cli(['link','--input','-'],{...change,expectedRevision:read.revision,action:'remove'})).links).toEqual([])
  } finally { await server.stop() }
},60000)

it('uses the original workface while offline and never substitutes an unbound Zone', async () => {
  const { open, scope, spatial, workface, section, file } = await project()
  await rm(workface.target.zonePath, { recursive: true })
  const input = { ...scope, expectedRevision:0, action:'add' as const, link:workface }
  expect((await open().call('topic.project.link', input)).links).toEqual([workface])
  await expect(open().call('topic.project.link', { ...input, expectedRevision:1, link:section })).rejects.toThrow()
  await expect(readFile(file)).rejects.toMatchObject({ code:'ENOENT' })
  const owner = open()
  const { graph, revision } = (await spatial.read())!
  const target = graph.zones.find(z => z.zoneId === workface.target.zoneId)!
  target.directoryPath += '/moved'
  await spatial.commit({ expectedRevision:revision, graph })
  const retained = await owner.call('topic.project.links', scope)
  expect(retained.links).toEqual([workface])
  expect((await owner.call('topic.project.link', { ...input, action:'remove', expectedRevision:retained.revision })).links).toEqual([])
  await expect(owner.call('topic.project.link', { ...input, expectedRevision:2 })).rejects.toMatchObject({code:'PROJECT_LINK_CHANGED'})
})

it('keeps a single winner for two simultaneous changes against the same revision', async () => {
  const { scope, open, workface, section } = await project()
  const changes = await Promise.allSettled([workface, section].map(link => open().call('topic.project.link',
    { ...scope, link, action:'add', expectedRevision:0 })))
  expect(changes.filter(item => item.status === 'fulfilled')).toHaveLength(1)
  expect(changes.find(item => item.status === 'rejected')).toMatchObject({ reason:{code:'PROJECT_LINK_CHANGED'} })
  const read = await open().call('topic.project.links', scope)
  expect(read.revision).toBe(1)
  expect(read.links).toHaveLength(1)
})
