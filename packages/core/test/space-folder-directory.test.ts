import { afterEach, expect, it, vi } from 'vitest'
import { mkdir, writeFile, readFile, rename, realpath, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { AgentMuxSpatialStateStore } from '../src/spatial-state.js'
import { AgentMuxNotesStorage } from '../src/notes-storage.js'
import { readSpaceSnapshot, observeSpace } from '../src/space-authority-stream.js'
import { folderSpaceFacts } from '../src/space-folder.js'
import { folderDirectoryResourceKey, folderWorkspaceBindings } from '../src/space-folder-resources.js'
import { mintObjectId } from '../src/object-id.js'
import { directoryIdentity, homeZoneId } from '../src/space-identity.js'
import { mergeProjectSpace, registerProjectDescription, type AgentMuxSpatialGraph } from '../src/spatial-graph.js'
import { objectCliEnvironment, runCompiledObjectCli } from './helpers/object-cli-rpc.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'
import { createHostWorkspaceResources } from '../../../apps/host/src/workspace-resources.js'
import { createHostFolderDirectoryOwner } from '../../../apps/host/src/folder-directory-owner.js'
import { createHostFolderSpaceResource } from '../../../apps/host/src/folder-space-resource.js'
import { createHostSnapshotObservation } from '../../../apps/host/src/snapshot-observation.js'
import { createHostContent } from '../../../apps/host/src/content-owner.js'
import { SCRATCH_WORKSPACE_ID, scratchTopicDirectoryName } from '../../../apps/host/src/mote-topic-model.js'

import { sourceFolderFixture } from './helpers/space-folder-directory-fixture.js'
const close: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => { for (const work of close.splice(0).reverse()) await work() })
const fixture = () => sourceFolderFixture(close)
it('the original public Source directory inspection and registration reach shared snapshot and real Files without writing config',async()=>{
  const f=await fixture(),before=await readFile(f.configurationPath,'utf8')
  const inspect=await f.rpc.call('space.folder.inspect',{runtimeId:f.source.runtimeId,path:f.directory})
  expect(inspect.resource).toMatchObject({hostId:'local',workspacePath:f.directory,witness:{realPath:await realpath(f.directory)}})
  expect(inspect.registrations).toEqual([]);expect(await f.spatial.read()).toBeNull()
  const saved=await f.rpc.call('space.folder.register',{runtimeId:f.source.runtimeId,directory:inspect.resource!})
  expect(saved.created).toBe(true);expect(saved.diskDurability).toBe('confirmed');expect(saved.workspaceId).toBeTruthy()
  const snapshot=await readSpaceSnapshot(f.rpc,saved.reference)
  expect(snapshot.scope.zones).toContainEqual(expect.objectContaining({zoneId:saved.zoneId,workspaceId:saved.workspaceId,directoryPath:f.directory}))
  const catalogue=await f.rpc.call('app.snapshot',{include:['workspaces']})
  expect(catalogue.workspaces).toContainEqual(expect.objectContaining({workspaceId:saved.workspaceId,path:f.directory,projectId:saved.reference.spaceId}))
  expect(catalogue.unavailable).toEqual([])
  const file=await f.rpc.call('file.read',{zoneId:saved.zoneId,path:'hello.txt',expectedResource:{hostId:'local',workspaceId:saved.workspaceId,workspacePath:f.directory}})
  expect(file.result).toMatchObject({status:'read',document:{content:'Source original file\n'}})
  expect(await readFile(f.configurationPath,'utf8')).toBe(before)
})
it('a wrong Source Runtime refuses directory observation and admission without creating spatial state',async()=>{
  const f=await fixture()
  await expect(f.rpc.call('space.folder.inspect',{runtimeId:'another-core',path:f.directory})).rejects.toMatchObject({code:'RUNTIME_OWNER_MISMATCH'})
  const observed=await f.rpc.call('space.folder.inspect',{runtimeId:f.source.runtimeId,path:f.directory})
  await expect(f.rpc.call('space.folder.register',{runtimeId:'another-core',directory:observed.resource!})).rejects.toMatchObject({code:'RUNTIME_OWNER_MISMATCH'})
  expect(await f.spatial.read()).toBeNull()
})
it('the new canonical Folder participates in the original scoped public watch and normal business edits',async()=>{
  const f=await fixture(), observed=await f.rpc.call('space.folder.inspect',{runtimeId:f.source.runtimeId,path:f.directory})
  const saved=await f.rpc.call('space.folder.register',{runtimeId:f.source.runtimeId,directory:observed.resource!})
  let latest=await readSpaceSnapshot(f.rpc,saved.reference)
  const reader=await observeSpace(f.rpc,{reference:saved.reference},{onChange:value=>{latest=value}});close.push(()=>reader.dispose())
  await f.rpc.call('space.apply',{reference:saved.reference,expectedRevision:saved.revision,changes:{
    tabs:[{tabId:'original-source-tab',zoneId:saved.zoneId,workspaceId:saved.workspaceId,name:'Source work',regionIds:['original-source-region']}],
    regions:[{regionId:'original-source-region',tabId:'original-source-tab',kind:'launcher',agentSessionId:null,runId:null,execution:{hostId:'local',cwd:f.directory,runtimeId:f.source.runtimeId}}]
  }})
  await vi.waitFor(()=>expect(latest.scope.tabs.map(tab=>tab.tabId)).toContain('original-source-tab'))
  expect(latest.reference).toEqual(saved.reference);expect(latest.scope.zones[0]!.workspaceId).toBe(saved.workspaceId)
  expect(f.owner.inner.kernel.stop).not.toHaveBeenCalled()
})
it('relative directory input never borrows an observer, Agent or Core working directory',async()=>{
  const f=await fixture(), current=await f.rpc.call('space.folder.inspect',{runtimeId:f.source.runtimeId,path:'.'})
  expect(current).toMatchObject({resource:null,registrations:[],issue:{code:'INVALID_CONTROL_REQUEST'}})
  const observed=await f.rpc.call('space.folder.inspect',{runtimeId:f.source.runtimeId,path:f.directory})
  await expect(f.rpc.call('space.folder.register',{runtimeId:f.source.runtimeId,directory:{...observed.resource!,workspacePath:'.',projectRootPath:'.'}})).rejects.toMatchObject({code:'INVALID_CONTROL_REQUEST'})
  expect(await f.spatial.read()).toBeNull()
})
it('a replaced physical directory refuses only the frozen registration and leaves the original directory intact',async()=>{
  const f=await fixture(),observed=await f.rpc.call('space.folder.inspect',{runtimeId:f.source.runtimeId,path:f.directory})
  await rename(f.directory,f.directory+'-original');await mkdir(f.directory)
  await expect(f.rpc.call('space.folder.register',{runtimeId:f.source.runtimeId,directory:observed.resource!})).rejects.toMatchObject({code:'SPACE_DIRECTORY_CHANGED'})
  const current=await f.rpc.call('space.folder.inspect',{runtimeId:f.source.runtimeId,path:f.directory,expectedResource:observed.resource!})
  expect(current.resource).toBeNull();expect(current.issue?.code).toBe('SPACE_DIRECTORY_CHANGED')
  expect(await f.spatial.read()).toBeNull();expect(await readFile(join(f.directory+'-original','hello.txt'),'utf8')).toBe('Source original file\n')
})
it('configured and graph resource identities are reused and an unknown write is inspected without remint or replay',async()=>{
  const f=await fixture(),configured={id:'original-config-workspace',hostId:'local',path:f.directory,name:'Original configured name'}
  await writeFile(f.configurationPath,JSON.stringify({workspaces:[configured],executors:{},appearance:{}}))
  const original=await f.spatial.registerFolder(configured),bytes=await readFile(f.configurationPath,'utf8')
  const observed=await f.rpc.call('space.folder.inspect',{runtimeId:f.source.runtimeId,path:f.directory})
  let writes=0
  await expect((async()=>{writes++;await f.rpc.call('space.folder.register',{runtimeId:f.source.runtimeId,directory:observed.resource!});throw Error('Only the original reply was lost')})()).rejects.toThrow('original reply')
  const current=await f.rpc.call('space.folder.inspect',{runtimeId:f.source.runtimeId,path:f.directory,expectedResource:observed.resource!})
  expect(current.registrations).toHaveLength(1);expect(current.registrations[0]).toMatchObject({reference:{spaceId:original.spaceId},zoneId:original.zoneId,workspaceId:configured.id})
  expect(writes).toBe(1);expect(await readFile(f.configurationPath,'utf8')).toBe(bytes)
  expect((await f.spatial.read())!.graph.spaces).toContainEqual(folderSpaceFacts(configured).space)
})
it('a managed caller cannot admit a new root while its healthy Agent stays available',async()=>{
  const f=await fixture(),observed=await f.rpc.call('space.folder.inspect',{runtimeId:f.source.runtimeId,path:f.directory})
  const managed=await connectAgentMuxRpc({endpoint:{transport:'unix',path:f.server.path},credentials:f.owner.credentials});close.push(()=>managed.dispose())
  await expect(managed.call('space.folder.inspect',{runtimeId:f.source.runtimeId,path:f.directory})).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
  await expect(managed.call('space.folder.register',{runtimeId:f.source.runtimeId,directory:observed.resource!})).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
  expect(await f.spatial.read()).toBeNull();expect((await f.owner.client.statusAgent('managed')).run.state).toBe('running')
  expect(f.owner.inner.kernel.stop).not.toHaveBeenCalled()
})

it('a missing directory is an explicit unavailable observation, and a symlink replacement cannot select another root',async()=>{
  const f=await fixture()
  const missing=await f.rpc.call('space.folder.inspect',{runtimeId:f.source.runtimeId,path:join(f.root,'not-present')})
  expect(missing).toMatchObject({resource:null,registrations:[],issue:{code:'ENOENT'}})
  const observed=await f.rpc.call('space.folder.inspect',{runtimeId:f.source.runtimeId,path:f.directory})
  await rename(f.directory,f.directory+'-original'); await mkdir(join(f.root,'another-root')); await symlink(join(f.root,'another-root'),f.directory)
  await expect(f.rpc.call('space.folder.register',{runtimeId:f.source.runtimeId,directory:observed.resource!})).rejects.toMatchObject({code:'SPACE_DIRECTORY_CHANGED'})
  expect(await f.spatial.read()).toBeNull()
})

it('ambiguous original resources need an exact original selection and never accept a client-minted Workspace ID',async()=>{
  const f=await fixture()
  await writeFile(f.configurationPath,JSON.stringify({workspaces:['original-one','original-two'].map(id=>({id,hostId:'local',path:f.directory,name:id})),executors:{}}))
  const observed=await f.rpc.call('space.folder.inspect',{runtimeId:f.source.runtimeId,path:f.directory})
  await expect(f.rpc.call('space.folder.register',{runtimeId:f.source.runtimeId,directory:observed.resource!})).rejects.toMatchObject({code:'SPACE_REGISTRATION_AMBIGUOUS'})
  await expect(f.rpc.call('space.folder.register',{runtimeId:f.source.runtimeId,directory:observed.resource!,workspaceId:'client-made-id'})).rejects.toMatchObject({code:'SPACE_RESOURCE_CHANGED'})
  expect(await f.spatial.read()).toBeNull()
  const saved=await f.rpc.call('space.folder.register',{runtimeId:f.source.runtimeId,directory:observed.resource!,workspaceId:'original-two'})
  expect(saved.workspaceId).toBe('original-two')
})

it('an unknown new-directory reply is reconciled with its current canonical facts without a second registration',async()=>{
  const f=await fixture(), before=await readFile(f.configurationPath,'utf8')
  const observed=await f.rpc.call('space.folder.inspect',{runtimeId:f.source.runtimeId,path:f.directory})
  const request={runtimeId:f.source.runtimeId,directory:observed.resource!}; let dispatched=0
  const saved=await (async()=>{dispatched++;return f.rpc.call('space.folder.register',request)})()
  // Only readback is delivered to this consumer after the original ACK is lost.
  const bytes=await readFile(f.spatial.path,'utf8')
  const current=await f.rpc.call('space.folder.inspect',{runtimeId:request.runtimeId,path:request.directory.workspacePath,expectedResource:request.directory})
  expect(current.registrations).toHaveLength(1)
  expect(current.registrations[0]).toMatchObject({reference:saved.reference,zoneId:saved.zoneId,workspaceId:saved.workspaceId})
  expect(current.registrations[0]).not.toHaveProperty('created'); expect(current.registrations[0]).not.toHaveProperty('diskDurability')
  expect(dispatched).toBe(1); expect(await readFile(f.spatial.path,'utf8')).toBe(bytes); expect(await readFile(f.configurationPath,'utf8')).toBe(before)
})

it('a new Core instance at the same semantic Runtime accepts the original directory intent while a stale explicit fence refuses only its call',async()=>{
  const f=await fixture(), old={...f.source}
  const observed=await f.rpc.call('space.folder.inspect',{runtimeId:f.source.runtimeId,path:f.directory})
  f.source.ownerInstanceId='restarted-original-B'
  await expect(f.rpc.call('space.folder.register',{runtimeId:f.source.runtimeId,directory:observed.resource!},{runtimeFence:old})).rejects.toMatchObject({code:'RUNTIME_OWNER_MISMATCH'})
  expect(await f.spatial.read()).toBeNull()
  const saved=await f.rpc.call('space.folder.register',{runtimeId:f.source.runtimeId,directory:observed.resource!})
  expect(saved.source).toEqual(f.source)
})

it('ordinary layout saves preserve owned directory facts and unrelated records without making config or sharing writers',async()=>{
  const f=await fixture(), observed=await f.rpc.call('space.folder.inspect',{runtimeId:f.source.runtimeId,path:f.directory})
  const saved=await f.rpc.call('space.folder.register',{runtimeId:f.source.runtimeId,directory:observed.resource!}), first=(await f.spatial.read())!
  await f.spatial.commit({expectedRevision:first.revision,graph:{...first.graph,resources:{'private-unrelated':{draft:'keep exact original bytes'}}}})
  const current=(await f.spatial.read())!, reopened=new AgentMuxSpatialStateStore(f.spatial.path)
  expect((await reopened.read())!.graph.resources).toEqual(current.graph.resources)
  expect((await f.rpc.call('app.snapshot',{include:['workspaces']})).workspaces).toContainEqual(expect.objectContaining({workspaceId:saved.workspaceId,path:f.directory}))
  expect(current.graph.resources['private-unrelated']).toEqual({draft:'keep exact original bytes'})
})
it('the public bulk layout owner preserves a confirmed same-resource Folder identity when an older client projects an unavailable container',async()=>{
  const f=await fixture(), observed=await f.rpc.call('space.folder.inspect',{runtimeId:f.source.runtimeId,path:f.directory})
  const saved=await f.rpc.call('space.folder.register',{runtimeId:f.source.runtimeId,directory:observed.resource!}), current=(await f.spatial.read())!
  const graph=structuredClone(current.graph), folder=graph.spaces.find(space=>space.spaceId===saved.reference.spaceId)!
  folder.kind='container';folder.projectId=null
  const result=await f.rpc.call('space.commit',{expectedRevision:current.revision,graph})
  expect(result.state.graph.spaces.find(space=>space.spaceId===saved.reference.spaceId)).toMatchObject({kind:'folder',projectId:current.graph.spaces[0]!.projectId})
  expect((await f.rpc.call('app.snapshot',{include:['workspaces']})).workspaces).toContainEqual(expect.objectContaining({workspaceId:saved.workspaceId}))
})

it.skipIf(!process.env.SPACE_FOLDER_CLI)('the real CLI inspects, explicitly registers and reads back the same Source-owned canonical directory',async()=>{
  const f=await fixture()
  const invoke=async(args:string[])=>{
    const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith('AGENTMUX_')&&!key.startsWith('CTXMUX_')))
    const child=spawn(process.execPath,[process.env.SPACE_FOLDER_CLI!,'--endpoint','unix:'+f.server.path,...args],{env,stdio:['ignore','pipe','pipe']})
    let stdout='',stderr='';child.stdout.on('data',data=>stdout+=data);child.stderr.on('data',data=>stderr+=data)
    const timer=setTimeout(()=>child.kill('SIGKILL'),12000)
    try{const code=await new Promise<number|null>((resolve,reject)=>{child.once('error',reject);child.once('close',resolve)});expect(code,stderr).toBe(0);return JSON.parse(stdout).result}
    finally{clearTimeout(timer)}
  }
  const inspectPath=join(f.root,'inspect-request.json'), registerPath=join(f.root,'original-registration-request.json')
  await writeFile(inspectPath,JSON.stringify({runtimeId:f.source.runtimeId,path:'.'}))
  expect(await invoke(['space','folder','inspect','--input='+inspectPath])).toMatchObject({resource:null,issue:{code:'INVALID_CONTROL_REQUEST'}})
  await writeFile(inspectPath,JSON.stringify({runtimeId:f.source.runtimeId,path:f.directory}))
  const observed=await invoke(['space','folder','inspect','--input='+inspectPath])
  expect(observed.resource.witness.inode).toBeTruthy()
  await writeFile(registerPath,JSON.stringify({runtimeId:f.source.runtimeId,directory:observed.resource}))
  const saved=await invoke(['space','folder','register','--input',registerPath])
  const snapshot=await invoke(['space','snapshot','--runtime',f.source.runtimeId,'--space',saved.reference.spaceId])
  expect(snapshot.scope.zones).toContainEqual(expect.objectContaining({workspaceId:saved.workspaceId,directoryPath:f.directory}))
  await writeFile(inspectPath,JSON.stringify({runtimeId:f.source.runtimeId,path:f.directory,expectedResource:observed.resource}))
  const current=await invoke(['space','folder','inspect','--input='+inspectPath])
  expect(current.registrations).toHaveLength(1);expect(current.registrations[0].reference).toEqual(saved.reference)
})

it.each(['configured', 'directory'])('keeps a shared Home eligible for its first claim across same-address registration · %s', async mode => {
  const f = await fixture(), { runtimeId } = f.source, topicId = mintObjectId()
  const scratch = { id: SCRATCH_WORKSPACE_ID, hostId: 'local', path: join(f.root, 'scratch'), name: 'Topics' }
  const path = join(scratch.path, scratchTopicDirectoryName(topicId))
  const configured = { id: 'reference', hostId: scratch.hostId, path, name: 'Files' }
  const workspaces = mode === 'configured' ? [scratch, configured] : [scratch]
  await writeFile(f.configurationPath, JSON.stringify({ workspaces }))
  await mkdir(join(path, '.agents'), { recursive: true })
  const body = '# Original\n\nKeep this paragraph.\n'
  await writeFile(join(path, 'topic.md'), body)
  const { space } = folderSpaceFacts(configured), { spaceId, hostId } = space
  const zoneId = homeZoneId(spaceId), workspaceId = scratch.id
  // Old layouts may retain a non-project Folder and a binding, or just the Home.
  const bound = mode === 'configured'
  const graph: AgentMuxSpatialGraph = {
    spaces: bound ? [{ ...space, projectId: null }] : [],
    zones: [{ zoneId, hostId, workspaceId, directoryPath: path, branch: null, kind: 'home' }],
    resources: { ['zone:' + zoneId]: { spaceId, workspaceId, topicId, contentKind: 'topic' } },
    bindings: bound ? [{ spaceId, zoneId }] : [], tabs: [], regions: [], layouts: {}, tabLayouts: {}
  }
  const display = directoryIdentity(hostId, f.directory)
  registerProjectDescription(graph, { spaceId: display, hostId, directoryPath: f.directory, title: 'Library', categoryId: mintObjectId(), revision: null })
  await f.spatial.commit({ expectedRevision: 0, graph })
  await f.rpc.call('space.bind', { binding: { kind: 'zone-space', zoneId, spaceId: display } })
  const cold = () => new AgentMuxSpatialStateStore(f.spatial.path).read()
  const before = (await cold())!
  const bytes = () => Promise.all([f.spatial.path, f.spatial.path + '.previous'].map(file => readFile(file)))
  const saved = await bytes()
  const inspect = async () => (await f.rpc.call('topic.inspect', { topicId })).topic
  expect(await inspect()).toMatchObject({ zoneId, ownerSpaceId: null, projectSpaceIds: [display] })
  const input = bound ? { runtimeId, workspaceId: configured.id, expectedResource: { hostId, workspacePath: path, projectRootPath: path } }
    : { runtimeId, directory: (await f.rpc.call('space.folder.inspect', { runtimeId, path })).resource! }
  const register = () => f.rpc.call('space.folder.register', input)
  await expect(register()).rejects.toMatchObject({ code: 'PROJECT_TOPIC_AUTHORITY_CONFLICT' })
  const result = await runCompiledObjectCli(['space', 'folder', 'register', '--input', '-'],
    objectCliEnvironment(f.root, { AGENTMUX_RPC_ENDPOINT: 'unix:' + f.server.path }), JSON.stringify(input))
  expect(result.code, result.stderr).toBe(1)
  expect(JSON.parse(result.stderr).error).toMatchObject({ code: 'PROJECT_TOPIC_AUTHORITY_CONFLICT', message: expect.stringContaining('topic move') })
  expect(await bytes()).toEqual(saved)
  expect(await cold()).toEqual(before)
  const move = (targetSpaceId: string, expectedRevision: number) => f.rpc.call('topic.move', { topicId, targetSpaceId, expectedRevision })
  expect((await move(display, before.revision)).topic.ownerSpaceId).toBe(display)
  const registered = await register()
  expect(registered.reference.spaceId).toBe(spaceId)
  if (!bound) await f.rpc.call('space.bind', { binding: { kind: 'zone-space', zoneId, spaceId } })
  expect((await f.rpc.call('project.ls', { spaceId })).projects[0]).toMatchObject({ topicZoneIds: [zoneId], ownedTopicZoneIds: [] })
  const moved = await move(spaceId, (await cold())!.revision)
  expect(await register()).toMatchObject({ created: false, revision: moved.spatialRevision })
  expect(await inspect()).toMatchObject({ zoneId, ownerSpaceId: spaceId, projectSpaceIds: [spaceId] })
  expect(await readFile(join(path, 'topic.md'), 'utf8')).toBe(body)
})

it.each(['configured', 'directory', 'retained', 'folder-first'])('registers both capabilities on the same original Project · %s', async mode => {
  const f = await fixture(), runtimeId = f.source.runtimeId
  const configured = { id: 'registered', hostId: 'local', path: f.directory, name: 'Source' }
  const { space, zone } = folderSpaceFacts(configured)
  const { spaceId, hostId, directoryPath } = space
  const category = { ...space, kind: 'container' as const, projectId: null, name: 'Library' }
  const homePath = join(f.root, 'notes'), content = directoryIdentity(hostId, homePath)
  const home = homeZoneId(content), topicId = mintObjectId()
  if (mode === 'configured') await writeFile(f.configurationPath, JSON.stringify({ workspaces: [configured] }))
  const inspect = () => f.rpc.call('space.folder.inspect', { runtimeId, path: f.directory })
  const directory = (await inspect()).resource!
  const input = mode === 'configured' ? { runtimeId, workspaceId: configured.id, expectedResource: {
    hostId, workspacePath: directoryPath, projectRootPath: directoryPath
  } } : { runtimeId, directory }
  const register = () => f.rpc.call('space.folder.register', input)
  const first = mode === 'folder-first' ? await register() : undefined
  const graph: AgentMuxSpatialGraph = (await f.spatial.read())?.graph ?? {
    spaces: [], zones: [], tabs: [], regions: [], bindings: [], layouts: {}, tabLayouts: {}, resources: {}
  }
  graph.spaces[0] = mergeProjectSpace(graph.spaces[0], category)
  graph.resources['space:' + spaceId] = { spaceId, hostId, directoryPath, title: category.name, kind: 'topic-category', categoryId: 'library' }
  graph.zones.push({ zoneId: home, hostId, workspaceId: 'notes', kind: 'home', directoryPath: homePath, branch: null })
  graph.bindings.push({ zoneId: home, spaceId })
  graph.resources['zone:' + home] = { workspaceId: 'notes', spaceId: content, topicId, contentKind: 'topic' }
  if (mode === 'retained') {
    graph.zones.push(zone)
    graph.bindings.push({ zoneId: zone.zoneId, spaceId })
  }
  const before = await f.spatial.commit({ expectedRevision: first?.revision ?? 0, graph })
  const saved = await register()
  expect(saved).toMatchObject({ reference: { runtimeId, spaceId }, created: !first, revision: before.revision + (first ? 0 : 1) })
  if (first) expect(saved.workspaceId).toBe(first.workspaceId)
  if (mode === 'configured' || mode === 'retained') expect(saved.workspaceId).toBe(configured.id)
  const created = await f.rpc.call('space.project-topic.create', {
    spaceId, sourceZoneId: saved.zoneId, topicId: mintObjectId(), title: 'Directory topic', expectedRevision: saved.revision
  })
  const result = await f.rpc.call('project.ls', {})
  expect(result.projects).toMatchObject([{ spaceId, name: category.name, projectId: spaceId, categoryId: 'library',
    directoryZoneIds: [saved.zoneId, created.zoneId], topicZoneIds: [home, created.zoneId], ownedTopicZoneIds: [home, created.zoneId] }])
  expect(result.topics).toMatchObject([{ ownerSpaceId: spaceId, topicId }, { ownerSpaceId: spaceId, topicId: created.topicId }])
  expect((await inspect()).registrations.map(r => r.zoneId)).toEqual([saved.zoneId])
  expect(await f.rpc.call('space.folder.register', { runtimeId, directory })).toMatchObject({
    created: false, workspaceId: saved.workspaceId, zoneId: saved.zoneId, revision: created.revision
  })
  const reopened = await new AgentMuxSpatialStateStore(f.spatial.path).read()
  expect(reopened!.graph.resources['zone:' + home]).toEqual(graph.resources['zone:' + home])
  expect(reopened!.graph.spaces).toEqual([{ ...space, name: category.name }])
  expect((await f.rpc.call('file.read', { spaceId, zoneId: saved.zoneId, path: 'hello.txt',
    expectedResource: { hostId, workspaceId: saved.workspaceId, workspacePath: directoryPath } })).result)
    .toMatchObject({ status: 'read', document: { content: 'Source original file\n' } })
})

it('retains a previously admitted Workspace address and ignores its other display binding', async () => {
  const f = await fixture(), runtimeId = f.source.runtimeId
  const inspect = () => f.rpc.call('space.folder.inspect', { runtimeId, path: f.directory })
  const directory = (await inspect()).resource!
  const resource = { id: 'existing', hostId: 'local', path: f.directory, name: 'Original', kind: 'folder' }
  const { space, zone } = folderSpaceFacts(resource)
  const zoneId = 'original-zone', spaceId = space.spaceId
  const display = { ...space, spaceId: 'display', projectId: 'other', directoryPath: join(f.root, 'different') }
  const base = await f.spatial.commit({ expectedRevision: 0, graph: {
    spaces: [space, display], zones: [{ ...zone, zoneId }], tabs: [], regions: [],
    bindings: [{ spaceId, zoneId }, { spaceId: display.spaceId, zoneId }], layouts: {}, tabLayouts: {}, resources: {}
  } })
  const { state } = await f.spatial.commitOwnedResource({ key: folderDirectoryResourceKey(resource.id), expectedRevision: base.revision,
    value: { runtimeId, resource, directory, spaceId, zoneId } })
  expect(await inspect()).toMatchObject({ resource: directory, registrations: [{ reference: { spaceId }, zoneId, workspaceId: resource.id }] })
  expect(await f.rpc.call('space.folder.register', { runtimeId, directory })).toMatchObject({
    created: false, revision: state.revision, reference: { spaceId }, zoneId, workspaceId: resource.id
  })
  expect(await f.rpc.call('space.folder.register', { runtimeId, workspaceId: resource.id, expectedResource: {
    hostId: resource.hostId, workspacePath: resource.path, projectRootPath: resource.path
  } })).toMatchObject({ created: false, revision: state.revision, reference: { spaceId }, zoneId, workspaceId: resource.id })
  expect(await f.spatial.read()).toEqual(state)
})

async function retainedDirectory(variant: 'directory' | 'topic' | 'home' | 'other-zone' | 'ambiguous' | 'other-host') {
  const f = await fixture()
  const configured = { id: 'retained-id', hostId: 'local', path: f.directory, name: 'Retained name' }
  const { space, zone } = folderSpaceFacts(configured)
  space.kind = 'container'
  space.projectId = null
  space.issue = 'Discovery pending'
  if (variant === 'topic') space.topicId = 'original-topic'
  if (variant === 'home') zone.kind = 'home'
  if (variant === 'other-zone') zone.zoneId = 'other-location'
  if (variant === 'other-host') zone.hostId = 'another-host'
  const zones = variant === 'ambiguous' ? [zone, folderSpaceFacts({ ...configured, id: 'second-id' }).zone] : [zone]
  const before = await f.spatial.commit({ expectedRevision: 0, graph: {
    spaces: [space], zones, bindings: zones.map(item => ({ spaceId: space.spaceId, zoneId: item.zoneId })),
    tabs: [], regions: [], layouts: {}, tabLayouts: {}, resources: { 'private-unrelated': { draft: 'preserve' } }
  } })
  const runtimeId = f.source.runtimeId
  const observed = await f.rpc.call('space.folder.inspect', { runtimeId, path: f.directory })
  expect(observed.resource?.workspacePath).toBe(f.directory)
  expect(observed.registrations).toEqual([])
  expect((await f.spatial.read())!.revision).toBe(before.revision)
  return { ...f, space, zone, before, packet: { runtimeId, directory: observed.resource! } }
}

it('restores a retained directory on explicit admission with the original Space, Zone, Workspace and Files', async () => {
  const f = await retainedDirectory('directory')
  const config = await readFile(f.configurationPath, 'utf8')
  const saved = await f.rpc.call('space.folder.register', f.packet)
  expect(saved).toMatchObject({ reference: { spaceId: f.space.spaceId }, workspaceId: f.zone.workspaceId,
    zoneId: f.zone.zoneId, diskDurability: 'confirmed', created: true })
  const snapshot = await readSpaceSnapshot(f.rpc, saved.reference)
  expect(snapshot.scope.space).toEqual({ ...folderSpaceFacts({ id: f.zone.workspaceId, hostId: 'local',
    path: f.directory, name: f.space.name }).space })
  expect(snapshot.scope.zones).toEqual(f.before.graph.zones)
  const file = await f.rpc.call('file.read', { zoneId: saved.zoneId, spaceId: saved.reference.spaceId, path: 'hello.txt',
    expectedResource: { hostId: 'local', workspaceId: f.zone.workspaceId, workspacePath: f.directory } })
  expect(file.result).toMatchObject({ status: 'read', document: { content: 'Source original file\n' } })
  const observed = await f.rpc.call('space.folder.inspect', { runtimeId: f.source.runtimeId, path: f.directory, expectedResource: f.packet.directory })
  expect(observed.registrations.map(r => r.workspaceId)).toEqual([f.zone.workspaceId])
  const reopened = await new AgentMuxSpatialStateStore(f.spatial.path).read()
  expect(reopened!.graph.resources['private-unrelated']).toEqual({ draft: 'preserve' })
  expect(reopened!.graph.bindings).toEqual(f.before.graph.bindings)
  expect(await f.rpc.call('space.folder.register', f.packet)).toMatchObject({ created: false, revision: saved.revision, workspaceId: saved.workspaceId })
  expect(await readFile(f.configurationPath, 'utf8')).toBe(config)
})

it.each(['topic', 'home', 'other-zone', 'other-host', 'ambiguous'] as const)('never converts an unrelated or disputed container · %s', async variant => {
  const f = await retainedDirectory(variant)
  await expect(f.rpc.call('space.folder.register', f.packet)).rejects.toMatchObject({
    code: variant === 'ambiguous' ? 'SPACE_REGISTRATION_AMBIGUOUS' : 'SPACE_RESOURCE_CHANGED'
  })
  expect(await f.spatial.read()).toEqual(f.before)
})

it('recovers the same retained folder through configured admission without changing the directory owner', async () => {
  const f = await retainedDirectory('directory')
  const { runtimeId, directory } = f.packet
  const workspace = { id: f.zone.workspaceId, hostId: directory.hostId, path: directory.workspacePath, name: 'Configured label' }
  await writeFile(f.configurationPath, JSON.stringify({ workspaces: [workspace] }))
  const input = { runtimeId, workspaceId: workspace.id, expectedResource: {
    hostId: workspace.hostId, workspacePath: workspace.path, projectRootPath: workspace.path
  } }
  const saved = await f.rpc.call('space.folder.register', input)
  expect(saved).toMatchObject({ created: true, reference: { spaceId: f.space.spaceId }, zoneId: f.zone.zoneId })
  const current = (await f.spatial.read())!
  expect(current.graph.spaces).toEqual([{ ...folderSpaceFacts(workspace).space, name: f.space.name }])
  expect(current.graph.resources).toEqual(f.before.graph.resources)
  for (const request of [input, f.packet]) {
    expect(await f.rpc.call('space.folder.register', request)).toMatchObject({
      created: false, revision: saved.revision, workspaceId: workspace.id, zoneId: f.zone.zoneId
    })
  }
  expect(await new AgentMuxSpatialStateStore(f.spatial.path).read()).toEqual(current)
})

it('resolves a retained worktree from its project description after a conflicting configuration is corrected', async () => {
  const f = await fixture(), runtimeId = f.source.runtimeId
  const workspace = { id: 'checkout', hostId: 'local', name: 'Checkout', path: f.directory,
    repoPath: join(f.root, 'original-project'), kind: 'worktree', branch: 'original' }
  const { space, zone } = folderSpaceFacts(workspace)
  const { spaceId, hostId, directoryPath } = space
  const category = { kind: 'topic-category', spaceId, hostId, directoryPath, categoryId: 'reading', title: 'Reading' }
  const before = await f.spatial.commit({ expectedRevision: 0, graph: {
    spaces: [{ ...space, kind: 'container', projectId: null, name: category.title }], zones: [zone], bindings: [{ spaceId, zoneId: zone.zoneId }],
    tabs: [], regions: [], layouts: {}, tabLayouts: {}, resources: { ['space:' + spaceId]: category }
  } })
  const inspect = () => f.rpc.call('space.folder.inspect', { runtimeId, path: f.directory })
  const observation = await inspect()
  expect(observation).toMatchObject({ resource: { projectRootPath: workspace.repoPath }, registrations: [] })
  const request = { runtimeId, directory: observation.resource! }
  await writeFile(f.configurationPath, JSON.stringify({ workspaces: [{ ...workspace, kind: 'folder' }] }))
  await expect(f.rpc.call('space.folder.register', request)).rejects.toMatchObject({ code: 'SPACE_RESOURCE_CHANGED' })
  expect(await f.spatial.read()).toEqual(before)
  await writeFile(f.configurationPath, JSON.stringify({ workspaces: [] }))
  const saved = await f.rpc.call('space.folder.register', request)
  expect(saved).toMatchObject({ reference: { spaceId }, workspaceId: workspace.id, zoneId: zone.zoneId, created: true })
  expect(await inspect()).toMatchObject({ registrations: [{ reference: saved.reference, workspaceId: workspace.id, zoneId: zone.zoneId }] })
  const reopened = await new AgentMuxSpatialStateStore(f.spatial.path).read()
  expect(reopened!.graph.spaces).toEqual([{ ...space, name: category.title }])
  expect(reopened!.graph.zones).toEqual([zone])
  expect(await f.rpc.call('space.folder.register', request)).toMatchObject({ created: false, revision: saved.revision })
  expect((await f.rpc.call('file.read', { spaceId, zoneId: zone.zoneId, path: 'hello.txt',
    expectedResource: { workspaceId: workspace.id, hostId, workspacePath: workspace.path } })).result)
    .toMatchObject({ status: 'read', document: { content: 'Source original file\n' } })
})

it.each([0, 512])('inspects only relevant descriptions when resolving a directory among %i unrelated projects', async count => {
  const f = await retainedDirectory('directory')
  const graph = structuredClone(f.before.graph)
  let unrelated = 0, target = 0
  const { spaceId, hostId, directoryPath } = f.space
  const category = { spaceId, hostId, directoryPath, kind: 'topic-category', categoryId: 'library', title: 'Library' }
  Object.defineProperty(graph.resources, 'space:' + spaceId, { enumerable: true, get() { target++; return category } })
  for (let index = 0; index < count; index++) {
    const { space, zone } = folderSpaceFacts({ hostId, id: 'other-' + index, path: join(f.root, 'other-' + index), name: 'Other' })
    graph.spaces.push({ ...space, kind: 'container', projectId: null })
    graph.zones.push(zone)
    graph.bindings.push({ spaceId: space.spaceId, zoneId: zone.zoneId })
    Object.defineProperty(graph.resources, 'space:' + space.spaceId, { enumerable: true, get() {
      unrelated++
      return { ...category, spaceId: space.spaceId, directoryPath: space.directoryPath }
    } })
  }
  const { workspaces } = folderWorkspaceBindings(graph, f.packet.directory)
  expect(workspaces).toMatchObject([{ space: { spaceId }, zone: { zoneId: f.zone.zoneId } }])
  expect(unrelated).toBe(0)
  expect(target).toBe(1)
})
