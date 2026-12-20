import { configOwnerFixture } from './helpers/config-owner-fixture.js'
import { describe, expect, it, vi, onTestFinished } from 'vitest'
import { mkdir, mkdtemp, readFile, readdir, stat, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentMuxSpatialStateStore } from '@agentmux/core'
import { createHostFolderDirectoryOwner } from '@agentmux/core/space-folder-owner'
import type { FolderDirectoryInspectInput, FolderDirectoryRegistration } from '@agentmux/core/space-folder'
import { DEFAULT_CONFIG } from '../src/main/config-store.js'
import { backUpProjectWorkface } from '../src/main/project-migration-backup.js'
import { projectMigrations } from '../src/main/project-migration.js'

const source = { kind: 'ssh', id: 'retained', label: 'Build', hostname: 'build.invalid', runtimeId: 'original' } as const
const target = { ...source, id: 'current', runtimeId: 'current-owner' }
const preview = { step: 'preview', source, target } as const
const apply = (planId: string) => ({ ...preview, step: 'apply' as const, planId })

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'amux-projects-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const path = join(root,'folder'), alias = join(root,'alias')
  await mkdir(path)
  await symlink(path,alias)
  const workspaces = [path,alias,join(root,'absent')].map((p,i) =>
    ({ id: 'original-'+i, hostId: source.id, name: 'Project '+i, path:p, kind:'folder' as const }))
  const conf = await configOwnerFixture({ hosts: [...DEFAULT_CONFIG.hosts,source,target], workspaces })
  const original = new AgentMuxSpatialStateStore(join(root,'original.json'))
  for (const w of workspaces) await original.registerFolder(w)
  const saved = (await original.read())!
  const graph = saved.graph, zone = graph.zones.find(z=>z.workspaceId===workspaces[0]!.id)!
  graph.tabs.push({tabId:'view', zoneId:zone.zoneId, workspaceId:zone.workspaceId, name:null, regionIds:['editor']})
  graph.regions.push({regionId:'editor', tabId:'view', kind:'launcher', execution:null, agentSessionId:null, runId:null})
  await original.commitSpaceEdit({expectedRevision:saved.revision,graph})
  const copy = await original.read()
  const current = new AgentMuxSpatialStateStore(join(root,'new.json'))
  const route = {runtimeId:target.runtimeId,ownerInstanceId:'first'}
  const folders = createHostFolderDirectoryOwner({read:async()=>({complete:true,workspaces:[]})},current)
  const user = {read:async()=>JSON.stringify({
    desktopFragments:{launcher:{state:{drafts:{'region:editor':{prompt:'saved'},'region:else':{prompt:'other'}}}}},
    state:{pendingAgentLaunches:{known:{request:{hostId:source.id}},unknown:{request:{hostId:'else'}}},
    agentComposerHistory:{'["original","session"]':['saved'],'["else","session"]':['other']},
    dirtyDocuments:{'original-0\0note.md':true,'other\0note.md':true},agentComposerDrafts:{editor:'preserve',unrelated:'other work'}}})}
  const backup = vi.fn(async () => backUpProjectWorkface(join(root,'backups'),source,workspaces,original,user))
  const register = vi.fn(async (id:string, input:FolderDirectoryRegistration) => {
    expect(id).toBe(target.id)
    return folders.register(input,route)
  })
  const runtime = {inspectProjectDirectory:async (_id:string, input:FolderDirectoryInspectInput) => folders.inspect(input,route),registerFolderSpace:register}
  const migrate = projectMigrations({ config:conf.owner, runtime, backup })
  return {migrate, backup, conf, root, path, current, original, copy, register, runtime}
}

describe('Project migration through the original directory and durable configuration owners',()=>{
 it.each([0, 512])('does no extra target reads or writes for %d unrelated projects',async count=>{
  const f = await fixture()
  const inspect = vi.spyOn(f.runtime, 'inspectProjectDirectory')
  if (count) await f.conf.owner.update(c => ({ ...c, workspaces: [...c.workspaces,
    ...Array.from({length:count}, (_,i)=>({id:'local-'+i,kind:'folder' as const,name:'Local '+i,hostId:'local',path:join(f.root,'local-'+i)}))] }))
  f.conf.save.mockClear()
  const plan = await f.migrate(preview)
  expect(inspect).toHaveBeenCalledTimes(3)
  const migrated = await f.migrate(apply(plan.planId))
  expect(inspect).toHaveBeenCalledTimes(7)
  expect(f.register).toHaveBeenCalledTimes(1)
  expect(f.conf.save).toHaveBeenCalledTimes(1)
  expect(JSON.parse(await readFile(migrated.backupPath!,'utf8')).payload.workspaces).toHaveLength(3)
 })
 it('rejects a receipt for another original Zone and preserves the source backup',async()=>{
  const f=await fixture()
  const real=f.register.getMockImplementation()!
  f.register.mockImplementationOnce(async (...args)=>({...await real(...args),zoneId:'different'}))
  const result = await f.migrate(apply((await f.migrate(preview)).planId))
  expect(result.items[0]?.status).toBe('skipped')
  expect(JSON.parse(await readFile(result.backupPath!,'utf8')).payload.graph.regions).toEqual(f.copy!.graph.regions)
  expect(f.conf.save).not.toHaveBeenCalled()
 })
 it('preserves scoped history, collapses physical aliases and verifies both stores after reopening',async()=>{
  const f=await fixture()
  const plan=await f.migrate(preview)
  expect(plan.items.map(i=>i.status)).toEqual(['ready','duplicate','skipped'])
  expect(f.backup).not.toHaveBeenCalled()
  expect(await f.current.read()).toBeNull()
  const done=await f.migrate(apply(plan.planId))
  expect(done.items.map(i=>i.status)).toEqual(['added','duplicate','skipped'])
  expect(f.backup.mock.invocationCallOrder[0]).toBeLessThan(f.register.mock.invocationCallOrder[0]!)
  const backup=JSON.parse(await readFile(done.backupPath!,'utf8'))
  expect(backup.payload.graph.regions).toEqual(f.copy!.graph.regions)
  expect(Object.keys(backup.payload.client.pendingAgentLaunches)).toEqual(['known'])
  expect(Object.values(backup.payload.client.agentComposerHistory)).toEqual([['saved']])
  expect(backup.payload.launcher.drafts).toEqual({'region:editor':{prompt:'saved'}})
  expect(backup.payload.client.dirtyDocuments).toEqual({'original-0\0note.md':true})
  expect(backup.payload.client.agentComposerDrafts).toEqual({editor:'preserve'})
  expect(await f.original.read()).toEqual(f.copy)
  const disk=await f.conf.disk()
  expect(disk.workspaces.filter(w=>w.hostId===source.id)).toHaveLength(3)
  expect(disk.workspaces.filter(w=>w.hostId===target.id)).toMatchObject([{name:'Project 0',path:f.path}])
  expect((await new AgentMuxSpatialStateStore(join(f.root,'new.json')).read())!.graph.zones).toHaveLength(1)
  const next=await f.migrate(preview)
  expect(next.items.map(i=>i.status)).toEqual(['existing','duplicate','skipped'])
  expect((await f.migrate(apply(next.planId))).backupPath).toBe(done.backupPath)
  expect(await readdir(join(f.root,'backups'))).toHaveLength(1)
  expect((await stat(done.backupPath!)).mode & 0o777).toBe(0o600)
  expect(f.register).toHaveBeenCalledTimes(1)
  expect(f.conf.save).toHaveBeenCalledTimes(1)
  await writeFile(done.backupPath!,'damaged')
  await expect(f.migrate(apply(next.planId))).rejects.toThrow('verification failed')
  expect(await readFile(done.backupPath!,'utf8')).toBe('damaged')
 })
 it('refuses changed directory and failed backup before any destination mutation',async()=>{
  const f=await fixture(), first=await f.migrate(preview)
  await rename(f.path,join(f.root,'removed'))
  await mkdir(f.path)
  await expect(f.migrate(apply(first.planId))).rejects.toThrow('changed')
  const next=await f.migrate(preview)
  f.backup.mockRejectedValueOnce(Error('no space'))
  await expect(f.migrate(apply(next.planId))).rejects.toThrow('no space')
  expect(f.register).not.toHaveBeenCalled()
  expect(f.conf.save).not.toHaveBeenCalled()
 })
 it('recovers a lost registration response by exact observation without a second remote write',async()=>{
  const f=await fixture(), first=await f.migrate(preview)
  const real=f.register.getMockImplementation()!
  f.register.mockImplementationOnce(async (...args)=>{await real(...args);throw Error('lost receipt')})
  const interrupted=await f.migrate(apply(first.planId))
  expect(interrupted.items[0]).toMatchObject({status:'skipped',detail:'lost receipt'})
  expect(f.conf.save).not.toHaveBeenCalled()
  const check=await f.migrate(preview)
  const result=await f.migrate(apply(check.planId))
  expect(result.items[0]?.status).toBe('added')
  expect(result.backupPath).toBe(interrupted.backupPath)
  expect(f.register).toHaveBeenCalledTimes(1)
  expect(f.conf.save).toHaveBeenCalledTimes(1)
 })
})
