import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createRelayMeshIdentity, signRelayMeshDirectory } from '@agentmux/relay/gateway'
import { CoreMeshNetworks } from '../src/core-mesh-networks.js'
import { durableWriteFile } from '../src/durable-write.js'
import { MeshGroupStore } from '../src/mesh-group-store.js'
import { MeshNetworkIdentity, inspectMeshPeerIdentity } from '../src/mesh-network-identity.js'
import { MeshNetworkState } from '../src/mesh-network-state.js'
import { defaultMeshNetworkConfiguration, type MeshNetworkConfiguration } from '../src/mesh-network.js'
import { acquireMeshPeerOwner } from '../src/mesh-peer-owner.js'

const environment = vi.hoisted(() => ({ root: '' }))
vi.mock('node:os', async load => {
  const actual = await load<typeof import('node:os')>()
  return { ...actual, userInfo: () => ({ uid: process.getuid!(), homedir: environment.root }) }
})

const cores = new Set<CoreMeshNetworks>()
const peer = 'mesh-network-peer.json', anchor = 'mesh-network-identity.json'
const at = (name: string) => join(environment.root, name)
const owner = (runtimeId: string) => ({ runtimeId, ownerInstanceId: crypto.randomUUID() })

beforeEach(async () => { environment.root = await mkdtemp(join(tmpdir(), 'mesh-owner-')) })
afterEach(async () => {
  for (const core of cores) await core.stop()
  cores.clear()
  await rm(environment.root, { recursive: true, force: true })
})
async function copyIdentity(from: string, to: string) {
  await mkdir(to, { recursive: true })
  for (const name of [peer, anchor]) await copyFile(join(from, name), join(to, name))
}
async function start(directory: string, runtimeId: string, write = durableWriteFile) {
  const core = new CoreMeshNetworks(undefined, { directory, owner: owner(runtimeId), write })
  cores.add(core)
  core.start()
  await core.call('mesh.networks', {})
  return core
}
async function stop(core: CoreMeshNetworks) {
  await core.stop()
  cores.delete(core)
}
function config(networkId: string, identity: { peerId: string; publicKey: string }): MeshNetworkConfiguration {
  return { ...defaultMeshNetworkConfiguration(networkId), role: 'participant',
    members: [{ peerId: identity.peerId, publicKey: identity.publicKey }] }
}
async function save(core: CoreMeshNetworks, domain?: string, disabled = false) {
  const scope = domain ? { domain } : {}
  const settings = await core.call('settings.mesh.inspect', scope)
  const configuration = config(domain ?? 'manual', settings.identity!)
  if (disabled) configuration.role = 'disabled'
  return core.call('settings.mesh.configure', { ...scope, configuration, operationId: crypto.randomUUID(), expectedRevision: settings.revision })
}
async function applied(core: CoreMeshNetworks, state: string, domain?: string) {
  await vi.waitFor(async () => {
    expect((await core.call('mesh.inspect', domain ? { domain } : {})).apply.state).toBe(state)
  }, { timeout: 5000 })
}
async function legacy(directory: string, runtimeId: string) {
  const storage = new MeshNetworkState({ directory, owner: owner(runtimeId), validate() {}, adopt() {} })
  const saved = await storage.inspect(undefined, undefined, true)
  const identity = (await inspectMeshPeerIdentity(directory))!
  await storage.configure({ configuration: config('manual', identity), expectedRevision: saved.revision, operationId: 'prior' }, async () => {})
}

it('observes original key custody without creating or repairing files', async () => {
  const directory = at('profile')
  expect(await inspectMeshPeerIdentity(directory)).toBeNull()
  expect(await readdir(environment.root)).toEqual([])
  await new MeshNetworkIdentity({ directory }).initializeIdentity()
  const original = (await inspectMeshPeerIdentity(directory))!
  expect(original).toEqual({ peerId: expect.any(String), publicKey: expect.any(String), boundRuntimeId: null })
  expect(await readdir(environment.root)).toEqual(['profile'])
  const file = join(directory, peer), saved = await readFile(file, 'utf8')
  await writeFile(file, JSON.stringify({ ...JSON.parse(saved), secretKey: 'unavailable' }))
  await expect(inspectMeshPeerIdentity(directory)).rejects.toMatchObject({ code: 'MESH_IDENTITY_UNCONFIRMED' })
  await writeFile(file, saved)
  await unlink(join(directory, anchor))
  await expect(inspectMeshPeerIdentity(directory)).rejects.toMatchObject({ code: 'MESH_IDENTITY_UNCONFIRMED' })
  expect(await readdir(directory)).toEqual([peer])
})

it('only the minting Runtime may use a copied key, even if the copy is the first publisher', async () => {
  const first = await start(at('minted'), 'original')
  const identity = await inspectMeshPeerIdentity(at('minted'))
  expect(identity?.boundRuntimeId).toBe('original')
  await copyIdentity(at('minted'), at('copy'))
  await stop(first)
  const copy = await start(at('copy'), 'other')
  const before = await readFile(at('copy/' + peer), 'utf8')
  await expect(save(copy)).rejects.toMatchObject({ code: 'MESH_PEER_OWNER_MISMATCH' })
  const settings = await copy.call('settings.mesh.inspect', {})
  await expect(copy.call('mesh.group.create', { configuration: { ...defaultMeshNetworkConfiguration('group'), role: 'participant' },
    operationId: 'create', expectedRevision: settings.revision, validUntil: Date.now() + 60_000 })).rejects.toMatchObject({ code: 'MESH_PEER_OWNER_MISMATCH' })
  expect(await readFile(at('copy/' + peer), 'utf8')).toBe(before)
  expect((await copy.call('settings.mesh.inspect', {})).revision).toBe(settings.revision)
  const original = await start(at('minted'), 'original')
  await save(original)
  await applied(original, 'active')
  expect(await inspectMeshPeerIdentity(at('minted'))).toEqual(identity)
  await save(copy, undefined, true)
  await applied(copy, 'disabled')
})

it('prevents concurrent legacy publication without awarding the key to the first starter', async () => {
  await new MeshNetworkIdentity({ directory: at('one') }).initializeIdentity()
  await copyIdentity(at('one'), at('two'))
  await legacy(at('one'), 'first')
  await legacy(at('two'), 'second')
  const first = await start(at('one'), 'first')
  await applied(first, 'active')
  const before = await readFile(at('two/' + peer), 'utf8')
  const competing = await start(at('two'), 'second')
  await applied(competing, 'unavailable')
  expect((await competing.call('mesh.inspect', {})).apply.issue?.code).toBe('MESH_PEER_OWNER_BUSY')
  expect(await readFile(at('two/' + peer), 'utf8')).toBe(before)
  expect((await inspectMeshPeerIdentity(at('one')))?.boundRuntimeId).toBeNull()
  await expect(save(competing)).rejects.toMatchObject({ code: 'MESH_PEER_OWNER_BUSY' })
  await applied(first, 'active')
  await stop(first)
  await save(competing)
  await applied(competing, 'active')
  await stop(competing)
  expect((await inspectMeshPeerIdentity(at('one')))?.boundRuntimeId).toBe('second')
  const other = await start(at('one'), 'first')
  await applied(other, 'unavailable')
  expect((await other.call('mesh.inspect', {})).apply.issue?.code).toBe('MESH_PEER_OWNER_MISMATCH')
})

it('shares one epoch across domains and retains the peer until the last domain stops', async () => {
  const original = await start(at('original'), 'runtime')
  await save(original)
  await applied(original, 'active')
  await Promise.all(['extra', 'another'].map(domain => save(original, domain)))
  for (const domain of ['extra', 'another']) await applied(original, 'active', domain)
  const identity = (await original.call('mesh.inspect', {})).identity
  expect((await original.call('mesh.inspect', { domain: 'extra' })).identity).toEqual(identity)
  await save(original, undefined, true)
  await applied(original, 'disabled')
  await copyIdentity(at('original'), at('copy'))
  const duplicate = await start(at('copy'), 'runtime')
  await expect(save(duplicate)).rejects.toMatchObject({ code: 'MESH_PEER_OWNER_BUSY' })
  await stop(duplicate)
  await stop(original)
  const restarted = await start(at('original'), 'runtime')
  await applied(restarted, 'active', 'extra')
  expect((await restarted.call('mesh.inspect', { domain: 'extra' })).identity).toEqual({ ...identity, epoch: identity!.epoch + 1 })
})

it('excludes a simultaneous manual publisher of a signed member without adopting a legacy peer from a query', async () => {
  const member = at('member'), other = at('manual')
  await new MeshNetworkIdentity({ directory: member }).initializeIdentity()
  await copyIdentity(member, other)
  const { peerId, publicKey } = (await inspectMeshPeerIdentity(member))!
  const issuer = { ...createRelayMeshIdentity(), epoch: 1 }
  const group = { networkId: 'signed', authorityPublicKey: issuer.publicKey }
  const store = new MeshGroupStore(member, 'member')
  try {
    store.adopt(group, signRelayMeshDirectory({ networkId: group.networkId, revision: 1, validUntil: Date.now() + 60_000,
      members: [{ peerId: issuer.peerId, publicKey: issuer.publicKey }, { peerId, publicKey }] }, issuer))
  } finally { store.close() }
  const signed = await start(member, 'member')
  const manual = await start(other, 'manual')
  const { revision } = await signed.call('settings.mesh.inspect', {})
  const configuration: MeshNetworkConfiguration = { ...defaultMeshNetworkConfiguration(group.networkId), role: 'participant',
    group: { authorityPublicKey: issuer.publicKey } }
  await expect(signed.call('settings.mesh.configure', { operationId: 'stale', expectedRevision: 'stale', configuration }))
    .rejects.toMatchObject({ code: 'MESH_REVISION_CHANGED' })
  expect((await inspectMeshPeerIdentity(member))?.boundRuntimeId).toBeNull()
  await signed.call('settings.mesh.configure', { expectedRevision: revision, operationId: 'adopt', configuration })
  await applied(signed, 'active')
  await expect(save(manual)).rejects.toMatchObject({ code: 'MESH_PEER_OWNER_BUSY' })
  await stop(signed)
  await expect(save(manual)).rejects.toMatchObject({ code: 'MESH_PEER_OWNER_MISMATCH' })
  const resumed = await start(member, 'member')
  await applied(resumed, 'active')
  expect((await resumed.call('mesh.group.inspect', {})).group?.issuer).toBe(false)
})

it('serializes competing first saves and retains just the confirmed owner', async () => {
  await new MeshNetworkIdentity({ directory: at('left') }).initializeIdentity()
  await copyIdentity(at('left'), at('right'))
  const pair = await Promise.all(['left', 'right'].map(name => start(at(name), name)))
  const attempts = await Promise.allSettled(pair.map(core => save(core)))
  expect(attempts.filter(item => item.status === 'fulfilled')).toHaveLength(1)
  const winner = attempts.findIndex(item => item.status === 'fulfilled')
  expect(attempts[1 - winner]).toMatchObject({ reason: { code: expect.stringMatching(/^MESH_PEER_OWNER_(BUSY|MISMATCH)$/u) } })
  await applied(pair[winner]!, 'active')
  expect((await inspectMeshPeerIdentity(at('left')))?.boundRuntimeId).toBe(winner ? 'right' : 'left')
  expect((await pair[1 - winner]!.call('settings.mesh.inspect', {})).operation).toBeNull()
})

it.each(['absent', 'foreign', 'other-peer', 'bound'])('reconfirms an interrupted save only with its original peer and Runtime (%s)', async state => {
  const directory = at('pending'), operationId = 'pending-save'
  await new MeshNetworkIdentity({ directory }).initializeIdentity()
  const before = await inspectMeshPeerIdentity(directory)
  const first = await start(directory, 'original', async (path, bytes, options) => {
    if (state === 'bound' && path.includes('mesh-network-operations') && JSON.parse(String(bytes)).result.status === 'confirmed')
      throw new Error('Confirmation interrupted after the peer binding')
    await durableWriteFile(path, bytes, options)
    if (state !== 'bound' && path === join(directory, 'mesh-network.json'))
      throw new Error('Interrupted between configuration replacement and binding')
  })
  const settings = await first.call('settings.mesh.inspect', {})
  const request = { operationId, expectedRevision: settings.revision, configuration: config('manual', settings.identity!) }
  const saved = await first.call('settings.mesh.configure', request)
  expect(saved.diskDurability).toBe('unknown')
  await stop(first)
  expect((await inspectMeshPeerIdentity(directory))?.boundRuntimeId).toBe(state === 'bound' ? 'original' : null)
  if (state === 'foreign') {
    await copyIdentity(directory, at('foreign'))
    const foreign = await start(at('foreign'), 'foreign')
    await save(foreign)
    await applied(foreign, 'active')
    await stop(foreign)
  } else if (state === 'other-peer') {
    await stop(await start(at('replacement'), 'original'))
    await copyIdentity(at('replacement'), directory)
  }
  const observed = await inspectMeshPeerIdentity(directory)
  if (state === 'other-peer') expect(observed?.peerId).not.toBe(before?.peerId)
  const restarted = await start(directory, 'original')
  const result = state === 'bound' ? 'confirmed' : 'unknown'
  expect((await restarted.call('settings.mesh.inspect', { operationId, observationOnly: true })).operation?.status).toBe('unknown')
  expect((await restarted.call('settings.mesh.inspect', { operationId })).operation?.status).toBe(result)
  expect((await restarted.call('settings.mesh.configure', request)).diskDurability).toBe(result)
  expect((await restarted.call('settings.mesh.inspect', { operationId, observationOnly: true })).operation?.status).toBe(result)
  expect(await inspectMeshPeerIdentity(directory)).toEqual(observed)
  await applied(restarted, state === 'bound' ? 'active' : 'unavailable')
})

it('retains an original signed issuer across restarts and rejects a different issuer', async () => {
  const directory = at('issuer')
  const issuer = await start(directory, 'original')
  const original = await issuer.call('settings.mesh.inspect', {})
  const result = await issuer.call('mesh.group.create', { operationId: 'create', expectedRevision: original.revision,
    configuration: { ...defaultMeshNetworkConfiguration('group'), role: 'participant' }, validUntil: Date.now() + 60_000 })
  expect(result.group?.issuer).toBe(true)
  await applied(issuer, 'active')
  await stop(issuer)
  await expect(acquireMeshPeerOwner('group', original.identity!.publicKey, original.identity!.peerId, 'other'))
    .rejects.toMatchObject({ code: 'MESH_GROUP_ISSUER_MISMATCH' })
  const restarted = await start(directory, 'original')
  await applied(restarted, 'active')
  const renewed = await restarted.call('mesh.group.renew', { validUntil: Date.now() + 120_000 })
  expect(renewed.group?.issuer).toBe(true)
})
