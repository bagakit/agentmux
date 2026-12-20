import { objectCliEnvironment, runCompiledObjectCli } from './helpers/object-cli-rpc.js'
import { readSpaceSnapshot } from '../src/space-authority-stream.js'
import { chmod, mkdir, readFile, readdir, stat, realpath, writeFile, symlink, unlink, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { exportPublicKey, generateKeyPair } from '@agentmux/relay/e2ee'
import { createRelayMeshIdentity, startRelayGateway } from '@agentmux/relay/gateway'
import { parseConnectionOffer } from '@agentmux/relay/offer'
import { connectAgentMuxRpc, type AgentMuxRpcClient } from '../src/public-rpc-client.js'
import { headlessFixture, until } from './helpers/headless-runtime-fixture.js'

it('an admitted Mesh device registers and reopens the same folder on a standalone headless Core', async ({ onTestFinished }) => {
  const scope = await headlessFixture()
  onTestFinished(() => scope.cleanup())
  const { runtimeId, ownerInstanceId } = scope.owner
  const path = join(scope.root, 'Source project')
  await mkdir(path)
  await writeFile(join(path, 'original.txt'), 'On the original device\n')

  // Use the Unix owner only to configure the private network and obtain its published offer.
  const local = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: scope.socketPath } })
  onTestFinished(() => local.dispose())
  const settings = await until(() => local.call('settings.mesh.inspect', {}), value => !!value.identity, 'private Mesh identity')
  const { peerId, publicKey } = settings.identity!
  const key = generateKeyPair(), identity = { ...createRelayMeshIdentity(), epoch: 1 }
  const networkId = 'headless-folders'
  const members = [{ peerId, publicKey }, { peerId: identity.peerId, publicKey: identity.publicKey }]
  const gateway = await startRelayGateway({ host: '127.0.0.1', port: 0, publishers: [],
    mesh: { networkId, identity, members, peers: [{ peerId, endpoints: [] }] } })
  onTestFinished(() => gateway.stop())
  const relay = { endpoint: '127.0.0.1:' + gateway.port, useTls: false }
  const configured = await local.call('settings.mesh.configure', {
    expectedRevision: settings.revision, operationId: 'admit-private-folder-reader',
    configuration: { ...settings.configuration, role: 'participant', networkId, members,
      peers: [{ peerId: identity.peerId, endpoints: [relay] }], endpointAccess: { allowedClientKeys: [exportPublicKey(key.publicKey)] } }
  })
  expect(configured.diskDurability).toBe('confirmed')
  const { endpoint } = await until(() => local.call('mesh.inspect', {}),
    value => value.activeRevision === configured.settings.revision && value.endpoint.state === 'available', 'private folder endpoint')
  if (endpoint.state !== 'available') throw Error('Private endpoint unavailable')
  const offer = parseConnectionOffer({ ...endpoint.offer, relay })
  await local.dispose()

  async function connect() {
    await until(() => gateway.resolvePublisher(offer.serverId), Boolean, 'original private Mesh publisher')
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'relay', offer }, relayKeyPair: key })
    onTestFinished(() => rpc.dispose())
    const { owner } = await rpc.call('runtime.owner.identity', { expectedRuntimeId: runtimeId })
    expect(owner).toMatchObject({ runtimeId, ownerInstanceId: scope.owner.ownerInstanceId })
    return rpc
  }

  const remote = await connect()
  await expect(remote.call('settings.workspaces.migrate', { input: { step: 'preview',
    source: { id: 'old', runtimeId: 'original' }, target: { id: 'new', runtimeId } } })).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  const observed = await remote.call('space.folder.inspect', { runtimeId, path })
  expect(observed).toMatchObject({ source: { runtimeId, ownerInstanceId }, registrations: [],
    resource: { hostId: 'local', workspacePath: path, witness: { realPath: await realpath(path) } } })
  const input = { runtimeId, directory: observed.resource! }
  const saved = await remote.call('space.folder.register', input)
  expect(saved).toMatchObject({ source: observed.source, created: true, diskDurability: 'confirmed', directory: observed.resource })
  const { reference, zoneId, workspaceId } = saved
  const { spaceId } = reference
  const expectedResource = { hostId: 'local', workspaceId, workspacePath: path }

  async function verify(rpc: AgentMuxRpcClient) {
    const current = await rpc.call('space.folder.inspect', { runtimeId, path, expectedResource: input.directory })
    expect(current).toMatchObject({ source: { runtimeId, ownerInstanceId: scope.owner.ownerInstanceId }, resource: input.directory,
      registrations: [{ reference, zoneId, workspaceId }] })
    const { catalog } = await rpc.call('space.ls', { target: {}, directory: true })
    expect(catalog.spaces).toContainEqual(expect.objectContaining({ spaceId, kind: 'folder', directoryPath: path }))
    expect(catalog.zones).toContainEqual(expect.objectContaining({ zoneId, workspaceId, directoryPath: path }))
    expect(catalog.bindings).toContainEqual({ spaceId, zoneId })
    const snapshot = await rpc.call('app.snapshot', { include: ['spaces', 'zones', 'workspaces', 'projects'] })
    expect(snapshot.unavailable).toEqual([])
    expect(snapshot.projects).toContainEqual(expect.objectContaining({projectId:spaceId,path,activeAgentSessionIds:[]}))
    expect(snapshot.spaces).toContainEqual(expect.objectContaining({ spaceId, directoryPath: path }))
    expect(snapshot.zones).toContainEqual(expect.objectContaining({ zoneId, workspaceId, directoryPath: path }))
    expect(snapshot.workspaces).toContainEqual(expect.objectContaining({ workspaceId, path, projectId: spaceId }))
    const target = { spaceId, zoneId, expectedResource }
    const spatial = await readSpaceSnapshot(rpc, reference)
    expect(spatial.scope.zones).toContainEqual(expect.objectContaining({zoneId,workspaceId}))
    const root = await rpc.call('file.stat', { ...target, path: '.' })
    expect(root).toMatchObject({resource:expectedResource,result:{status:'observed',observation:{entry:{kind:'directory'}}}})
    const listing = await rpc.call('file.list', { ...target, mode: 'directory', path: '.' })
    expect(listing).toMatchObject({ resource: expectedResource, result: { status: 'directory-listed', complete: true,
      entries: [{ name: 'original.txt', isDirectory: false }] } })
    const read = await rpc.call('file.read', { ...target, path: 'original.txt' })
    expect(read).toMatchObject({ resource: expectedResource, result: { status: 'read', document: { content: 'On the original device\n' } } })
  }

  await verify(remote)
  const target = {spaceId, zoneId, expectedResource}
  const recursive = await remote.call('file.list', {...target, path:'.'})
  expect(recursive.result).toMatchObject({status:'listed',files:['original.txt']})
  await symlink(scope.root, join(path,'outside'))
  await expect(remote.call('file.list',{...target,path:'outside',mode:'directory'})).rejects.toMatchObject({code:'SPACE_DIRECTORY_CHANGED'})
  await unlink(join(path,'outside'))
  await expect(remote.call('file.read',{...target,zoneId:'other',path:'original.txt'})).rejects.toMatchObject({code:'SPACE_DIRECTORY_CHANGED'})
  const original = await remote.call('file.read', { ...target, path: 'original.txt' })
  if (original.result.status !== 'read' || !original.resource) throw Error('Missing original file')
  const edit = { ...target, path: 'original.txt', expectedResource: original.resource,
    expectedRevision: original.result.document.revision, content: 'Original draft' }
  await chmod(join(path, edit.path), 0o751)
  const peer = await connect()
  const writes = await Promise.all([remote.call('file.write', edit), peer.call('file.write', { ...edit, content: 'Concurrent draft' })])
  expect(writes.map(x => x.result.status).sort()).toEqual(['conflict', 'written'])
  const committed = writes.find(x => x.result.status === 'written')!.result
  if (committed.status !== 'written') throw Error('No confirmed save')
  const kept = writes[0]!.result.status === 'written' ? edit.content : 'Concurrent draft'
  expect(await readFile(join(path, edit.path), 'utf8')).toBe(kept)
  expect((await stat(join(path, edit.path))).mode & 0o777).toBe(0o751)
  await expect(remote.call('file.write',edit)).resolves.toMatchObject({result:{status:'conflict',observedRevision:committed.revision}})
  const fresh = { ...target, path: 'new 文本.md' }
  const absent = await remote.call('file.read', fresh)
  expect(absent.result).toEqual({status:'deleted'})
  expect((await remote.call('file.stat',fresh)).result).toMatchObject({status:'observed',observation:{entry:{kind:'absent'}}})
  const create = { ...fresh, expectedResource: absent.resource!, content: '第一行\n第二行\n', expectedRevision: null }
  const creations = await Promise.all([remote.call('file.create',create), peer.call('file.create',create)])
  expect(creations.map(x=>x.result.status).sort()).toEqual(['conflict','written'])
  expect((await readdir(path)).sort()).toEqual([fresh.path,edit.path])
  await symlink(scope.root,join(path,'escape'))
  const escape = 'escape/not-allowed'
  await expect(remote.call('file.create',{...create,path:escape,expectedResource:{...create.expectedResource,path:escape}}))
    .rejects.toMatchObject({code:'SPACE_DIRECTORY_CHANGED'})
  await expect(stat(join(scope.root,'not-allowed'))).rejects.toMatchObject({code:'ENOENT'})
  await unlink(join(path,'escape'))
  await expect(remote.call('file.write',{...edit,expectedResource:{...original.resource,zonePath:scope.root}})).rejects.toBeDefined()
  await peer.dispose()
  await remote.dispose()
  const restarted = await scope.restart()
  expect(restarted.owner.runtimeId).toBe(runtimeId)
  expect(restarted.owner.ownerInstanceId).not.toBe(ownerInstanceId)
  const restored = await connect()
  // Read before any write so a re-registration cannot conceal a lost original.
  const reread = await restored.call('file.read',{...target,path:edit.path})
  expect(reread.result).toMatchObject({status:'read',document:{revision:committed.revision,content:kept}})
  expect((await restored.call('file.read',fresh)).result).toMatchObject({status:'read',document:{content:create.content}})
  await expect(restored.call('file.write',{...edit,expectedRevision:committed.revision,content:original.result.document.content}))
    .resolves.toMatchObject({result:{status:'written',revision:edit.expectedRevision}})
  const cli = objectCliEnvironment(scope.root, { AGENTMUX_RPC_ENDPOINT: 'unix:' + scope.socketPath })
  const created = await restored.call('file.read', fresh)
  if (created.result.status !== 'read') throw Error('Missing created text')
  const savedCli = await runCompiledObjectCli(['file', 'write', '--zone', zoneId, '--space', spaceId,
    '--path', fresh.path, '--resource', JSON.stringify(created.resource),
    '--expected-revision', created.result.document.revision], cli, 'Saved from CLI')
  expect(savedCli.code, savedCli.stderr).toBe(0)
  expect((await restored.call('file.read', fresh)).result).toMatchObject({status:'read',document:{content:'Saved from CLI'}})
  await unlink(join(path, fresh.path))
  const createdCli = await runCompiledObjectCli(['file', 'create', '--input', '-'], cli, JSON.stringify(create))
  expect(createdCli.code, createdCli.stderr).toBe(0)
  expect(await readFile(join(path, fresh.path),'utf8')).toBe(create.content)
  await unlink(join(path, fresh.path))
  await verify(restored)
  await expect(restored.call('space.folder.register', input)).resolves.toMatchObject({
    reference, zoneId, workspaceId, revision: saved.revision, created: false, diskDurability: 'confirmed' })
  await rename(path, path+'-prior')
  await mkdir(path)
  await expect(restored.call('file.create',create)).rejects.toMatchObject({code:'SPACE_DIRECTORY_CHANGED'})
  expect(await readdir(path)).toEqual([])
  await expect(restored.call('file.list',{...target,path:'.',mode:'directory'})).rejects.toMatchObject({code:'SPACE_DIRECTORY_CHANGED'})
}, 120_000)
