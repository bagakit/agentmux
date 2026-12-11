import { afterEach, expect, it, vi } from 'vitest'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import * as core from '@agentmux/core'
import { mintObjectId } from '@agentmux/core/object-id'
import { sourceFolderFixture } from '../../../packages/core/test/helpers/space-folder-directory-fixture.js'
import { SCRATCH_WORKSPACE_ID, scratchTopicStorageRoots } from '../src/mote-topic-model.js'
import { categoriesFromSpatial } from '../src/topic-categories.js'
import { rpcOwnerFixture } from '../../../packages/core/test/helpers/public-rpc-owner.js'
import { startAgentMuxHost } from '../src/host.js'

const cleanup: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => { try { for (const close of cleanup.splice(0).reverse()) await close() } finally { vi.restoreAllMocks(); vi.unstubAllEnvs() } })

it('the production Host assembles Source directory admission, snapshot and Files over one original resource owner', async () => {
  const original=await rpcOwnerFixture([],core); cleanup.push(original.close); await original.client.dispose()
  const configurationPath=join(original.root,'config.json'), directory=join(original.root,'explicit-project'), socketPath=join(original.root,'host.sock')
  await mkdir(directory); await writeFile(join(directory,'original.txt'),'Production Host original file')
  await writeFile(configurationPath,JSON.stringify({hosts:[{id:'local',kind:'local',label:'B'}],workspaces:[],executors:{},appearance:{}}))
  const originalConfig=await readFile(configurationPath,'utf8')
  const connect=vi.spyOn(core.AgentMuxClient.prototype,'connect').mockImplementationOnce(async function(this: core.AgentMuxClient){
    const inner=this as unknown as typeof original.inner
    await inner.registry.load('local'); inner.connected=true; inner.kernel.isConnected=()=>false
  })
  let host: Awaited<ReturnType<typeof startAgentMuxHost>>
  try { host=await startAgentMuxHost({store:original.store,socketPath,configurationPath,desktopSocketPath:join(original.root,'no-desktop.sock'),mobileBuildDirectory:join(original.root,'no-mobile')}) }
  finally { connect.mockRestore() }
  cleanup.push(()=>host.dispose())
  const rpc=await core.connectAgentMuxRpc({endpoint:{transport:'unix',path:socketPath}}); cleanup.push(()=>rpc.dispose())
  const identity=await rpc.call('runtime.owner.identity',{})
  const observed=await rpc.call('space.folder.inspect',{runtimeId:identity.owner.runtimeId,path:directory})
  expect(observed.resource).not.toBeNull()
  const saved=await rpc.call('space.folder.register',{runtimeId:identity.owner.runtimeId,directory:observed.resource!})
  const snapshot=await rpc.call('app.snapshot',{include:['workspaces']})
  expect(snapshot.workspaces).toContainEqual(expect.objectContaining({workspaceId:saved.workspaceId,path:directory}))
  const result=await rpc.call('file.read',{zoneId:saved.zoneId,path:'original.txt',expectedResource:{hostId:'local',workspaceId:saved.workspaceId,workspacePath:directory}})
  expect(result.result).toMatchObject({status:'read',document:{content:'Production Host original file'}})
  // The same shared owner must also serve the original configured-register shape.
  // A later object spread must not replace it with a config-only resolver.
  const repeated=await rpc.call('space.folder.register',{runtimeId:identity.owner.runtimeId,workspaceId:saved.workspaceId,
    expectedResource:{hostId:'local',workspacePath:directory,projectRootPath:directory}})
  expect(repeated).toMatchObject({reference:saved.reference,zoneId:saved.zoneId,workspaceId:saved.workspaceId,created:false})
  expect(await readFile(configurationPath,'utf8')).toBe(originalConfig)
})

it.each(['configured', 'directory'])('keeps both project capabilities across rename and partial layout saves · %s', async first => {
  const f = await sourceFolderFixture(cleanup)
  const { runtimeId } = f.source
  const scratch = { id: SCRATCH_WORKSPACE_ID, hostId: 'local', path: join(f.root, 'scratch'), name: 'Topics' }
  const categoryId = mintObjectId()
  const path = join(scratchTopicStorageRoots(scratch.path).topics, 'category--' + categoryId)
  const configured = { id: 'folder', hostId: scratch.hostId, path, name: 'Files' }
  await mkdir(scratch.path)
  await mkdir(path, { recursive: true })
  const workspaces = first === 'configured' ? [scratch, configured] : [scratch]
  const config = JSON.stringify({ workspaces, hosts: [{ id: 'local', kind: 'local', label: 'Local' }] })
  await writeFile(f.configurationPath, config)
  const description = { categoryId, title: 'Research' }
  const create = () => f.rpc.call('topic.category.create', description)
  const initial = first === 'configured' ? await create() : undefined
  const directory = (await f.rpc.call('space.folder.inspect', { runtimeId, path })).resource!
  const saved = await f.rpc.call('space.folder.register', { runtimeId, directory })
  const { category } = initial ?? await create()
  const { spaceId } = category
  expect(saved.reference.spaceId).toBe(spaceId)
  const { topic } = await f.rpc.call('topic.create', { categoryId, topicId: mintObjectId(), title: 'Reading' })
  const before = (await f.spatial.read())!
  const { category: renamed } = await f.rpc.call('topic.category.rename', { categoryId, expectedRevision: category.revision!, title: 'Library' })
  await expect(f.rpc.call('space.commit', { expectedRevision: before.revision, graph: before.graph }))
    .rejects.toMatchObject({ code: 'SPATIAL_STATE_CONFLICT' })
  const current = (await f.spatial.read())!
  expect(categoriesFromSpatial(current.graph)).toEqual([renamed])
  for (const mismatch of [{ hostId: 'another' }, { directoryPath: f.directory }]) {
    const foreign = structuredClone(current.graph)
    foreign.resources['space:' + spaceId] = { kind: 'topic-category', ...renamed, ...mismatch }
    expect(categoriesFromSpatial(foreign)).toEqual([])
  }
  expect(current.graph.zones).toEqual(before.graph.zones)
  expect(current.graph.bindings).toEqual(before.graph.bindings)
  const { graph } = structuredClone(current)
  const space = graph.spaces.find(item => item.spaceId === spaceId)!
  if (first === 'configured') {
    space.kind = 'container'
    space.projectId = null
  } else {
    delete graph.resources['space:' + spaceId]
    space.name = 'Files'
  }
  const { state } = await f.rpc.call('space.commit', { expectedRevision: current.revision, graph })
  expect(state.graph).toEqual(current.graph)
  const projected = structuredClone(state.graph)
  projected.resources['space:' + spaceId] = { kind: 'topic-category', ...categoriesFromSpatial(projected)[0]! }
  const refreshed = await f.rpc.call('space.commit', { expectedRevision: state.revision, graph: projected })
  const original = await readFile(f.spatial.path, 'utf8')
  expect((await f.rpc.call('project.ls', {})).projects).toMatchObject([{
    spaceId, categoryId, projectId: spaceId, name: 'Library', ownedTopicZoneIds: [topic.zoneId], directoryZoneIds: [saved.zoneId]
  }])
  expect(await f.rpc.call('space.folder.register', { runtimeId, directory }))
    .toMatchObject({ created: false, revision: refreshed.state.revision, reference: saved.reference, workspaceId: saved.workspaceId, zoneId: saved.zoneId })
  await create()
  expect(await readFile(f.spatial.path, 'utf8')).toBe(original)
  expect(await readFile(f.configurationPath, 'utf8')).toBe(config)
  expect(await readFile(join(path, 'category.md'), 'utf8')).toBe('# Library\n')
})
