import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { exportPublicKey, generateKeyPair } from '@agentmux/relay/e2ee'
import { expect, it, onTestFinished } from 'vitest'
import { DeviceAuthority, inspectUpgradeDeviceAuthority } from '../src/device-authority.js'
import { defaultMeshNetworkConfiguration } from '../src/mesh-network.js'
import { MeshNetworkIdentity } from '../src/mesh-network-identity.js'
import { MeshNetworkState } from '../src/mesh-network-state.js'
import { loadOrCreateRelayKeyPair } from '../src/rpc-relay-keypair.js'

const clientKey = () => exportPublicKey(generateKeyPair().publicKey)
const hex = /^[0-9a-f]{64}$/u
const unavailable = { code: 'CONTROL_PROTOCOL_ERROR' }

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'upgrade-device-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const devices = join(root, 'store'), mesh = join(root, 'mesh')
  const state = join(devices, 'agentmux-devices.json'), relay = join(devices, 'agentmux-relay-keypair.json')
  return { root, devices, mesh, state, relay, inspect: (runtimeId?: string | null) => inspectUpgradeDeviceAuthority(devices, mesh, runtimeId) }
}

it('does not initialize an unused device or Mesh owner, even when the device list was opened empty', async () => {
  const f = await fixture()
  const before = await f.inspect()
  expect(before).toEqual({ devices: expect.stringMatching(hex), relay: null })
  expect(await readdir(f.root)).toEqual([])
  const owner = await DeviceAuthority.open(f.state)
  owner.close()
  expect(await f.inspect()).toEqual(before)
  expect(await readdir(f.devices)).toEqual(['agentmux-devices.json'])
  expect(await readdir(f.root)).toEqual(['store'])
})

it('separates first endpoint initialization from grants and retains the original endpoint Host', async () => {
  const f = await fixture()
  const unused = await f.inspect()
  const owner = await DeviceAuthority.open(f.state)
  const key = await loadOrCreateRelayKeyPair(f.relay)
  await owner.adoptDaemonPublicKey(exportPublicKey(key.publicKey))
  owner.close()
  const initialized = await f.inspect()
  expect(initialized).toEqual({ devices: unused.devices, relay: expect.stringMatching(hex) })
  const saved = JSON.parse(await readFile(f.state, 'utf8'))
  await writeFile(f.state, JSON.stringify({ ...saved, hostId: 'another-host' }))
  expect((await f.inspect()).relay).not.toBe(initialized.relay)
})

it('tracks device bindings and durable revocations independently of connection, activity and order', async () => {
  const f = await fixture()
  const owner = await DeviceAuthority.open(f.state)
  const key = await loadOrCreateRelayKeyPair(f.relay)
  await owner.adoptDaemonPublicKey(exportPublicKey(key.publicKey))
  const original = clientKey(), device = await owner.authorizeKey(original)
  const before = await f.inspect()
  expect(before).toEqual({ devices: expect.stringMatching(hex), relay: expect.stringMatching(hex) })
  await owner.hello(device.deviceId, 'Renamed')
  owner.observe(device, { userAgent: 'Test client' }).dispose()
  await owner.recordOperation({ ...device, hostId: owner.hostId }, 'agent.inspect', [], 'confirmed', 'read')
  await owner.flush()
  expect(await f.inspect()).toEqual(before)
  await owner.authorizeKey(clientKey())
  const added = await f.inspect()
  expect(added.devices).not.toBe(before.devices)
  await owner.revoke(device.deviceId)
  await expect(owner.authorizeKey(original)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  owner.close()
  await owner.flush()
  const revoked = await f.inspect()
  expect(revoked.devices).not.toBe(added.devices)
  expect(revoked.relay).toBe(before.relay)
  const saved = JSON.parse(await readFile(f.state, 'utf8'))
  saved.devices.reverse()
  await writeFile(f.state, JSON.stringify(saved))
  expect(await f.inspect()).toEqual(revoked)
  const replacement = structuredClone(saved)
  replacement.devices[0].credentialHash = createHash('sha256').update(clientKey()).digest('hex')
  await writeFile(f.state, JSON.stringify(replacement))
  expect((await f.inspect()).devices).not.toBe(revoked.devices)
  saved.devices.pop()
  await writeFile(f.state, JSON.stringify(saved))
  expect((await f.inspect()).devices).not.toBe(revoked.devices)
})

it('rejects missing and conflicting endpoint identities without replacing any files or exposing the input', async () => {
  const f = await fixture()
  const owner = await DeviceAuthority.open(f.state)
  const first = await loadOrCreateRelayKeyPair(f.relay)
  await owner.adoptDaemonPublicKey(exportPublicKey(first.publicKey))
  owner.close()
  const before = await f.inspect()
  await unlink(f.relay)
  await expect(f.inspect()).rejects.toMatchObject(unavailable)
  expect(await readdir(f.devices)).toEqual(['agentmux-devices.json'])
  const other = await loadOrCreateRelayKeyPair(f.relay)
  await expect(f.inspect()).rejects.toMatchObject(unavailable)
  const state = JSON.parse(await readFile(f.state, 'utf8'))
  await writeFile(f.state, JSON.stringify({ ...state, daemonPublicKeyB64: exportPublicKey(other.publicKey) }))
  expect((await f.inspect()).relay).not.toBe(before.relay)
  await unlink(f.state)
  await expect(f.inspect()).rejects.toMatchObject(unavailable)
  const broken = 'private-invalid-input'
  await writeFile(f.state, broken)
  const error = await f.inspect().catch(cause => cause)
  expect(error).toMatchObject(unavailable)
  expect(String(error)).not.toContain(broken)
  expect(String(error)).not.toContain(f.root)
  expect(await readFile(f.state, 'utf8')).toBe(broken)
})

async function meshFixture(initialize = true) {
  const f = await fixture()
  const owner = { runtimeId: 'original', ownerInstanceId: 'instance' }
  const identity = new MeshNetworkIdentity({ directory: f.mesh })
  if (initialize) await identity.initializeIdentity()
  async function save(networkId: string, keys: string[], secondary = false, role: 'participant' | 'gateway' | 'disabled' = 'participant') {
    const directory = secondary ? join(f.mesh, 'mesh-domains', createHash('sha256').update(networkId).digest('hex')) : f.mesh
    if (secondary) {
      await mkdir(directory, { recursive: true })
      await writeFile(join(directory, 'domain.json'), JSON.stringify({ schema: 'agentmux.mesh-domain.v1', runtimeId: owner.runtimeId, domain: networkId }))
    }
    const state = new MeshNetworkState({ directory, owner, identity, validate() {}, adopt() {} })
    const expectedRevision = (await state.inspect(undefined, undefined, true)).revision
    const result = await state.configure({ expectedRevision, operationId: expectedRevision, configuration:
      { ...defaultMeshNetworkConfiguration(networkId), role, endpointAccess: { allowedClientKeys: keys } } }, async () => {})
    expect(result.diskDurability).toBe('confirmed')
    return join(directory, 'mesh-network.json')
  }
  return { ...f, save, identity, peer: join(f.mesh, 'mesh-network-peer.json'), anchor: join(f.mesh, 'mesh-network-identity.json') }
}

it('does not require or create a Mesh identity before any enabled domain has grants', async () => {
  const f = await meshFixture(false)
  const empty = await f.inspect()
  await f.save('unused', [])
  expect(await f.inspect()).toEqual(empty)
  await f.save('inactive', [clientKey()], true, 'disabled')
  expect((await f.inspect()).devices).not.toBe(empty.devices)
  await expect(readFile(f.peer)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(readFile(f.anchor)).rejects.toMatchObject({ code: 'ENOENT' })
})

it.each([false, true])('checks the original shared Mesh key and anchor but excludes boot epochs (secondary=%s)', async secondary => {
  const f = await meshFixture()
  await f.save('domain', [clientKey()], secondary)
  const initial = await f.inspect('original')
  expect((await f.identity.reserveEpoch()).epoch).toBe(1)
  const peer = await readFile(f.peer, 'utf8'), anchor = await readFile(f.anchor, 'utf8')
  expect(await f.inspect('original')).toEqual(initial)
  expect(await readFile(f.peer, 'utf8')).toBe(peer)
  for (const [path, bytes] of [[f.peer, peer], [f.anchor, anchor]] as const) {
    await unlink(path)
    await expect(f.inspect('original')).rejects.toMatchObject(unavailable)
    await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
    await writeFile(path, bytes)
  }
  const other = await meshFixture()
  const replacement = await readFile(other.peer, 'utf8')
  await writeFile(f.peer, JSON.stringify({ ...JSON.parse(peer), secretKey: JSON.parse(replacement).secretKey }))
  await expect(f.inspect('original')).rejects.toMatchObject(unavailable)
  await writeFile(f.peer, replacement)
  await expect(f.inspect('original')).rejects.toMatchObject(unavailable)
  await writeFile(f.anchor, await readFile(other.anchor))
  expect((await f.inspect('original')).devices).not.toBe(initial.devices)
})

it('covers both Mesh allowlists and roles independently of revisions and key order', async () => {
  const f = await meshFixture(), { save } = f
  const empty = await f.inspect()
  const a = clientKey(), b = clientKey()
  const path = await save('primary', [a, b])
  const granted = await f.inspect()
  expect(granted.devices).not.toBe(empty.devices)
  await save('primary', [b, a])
  expect(await f.inspect()).toEqual(granted)
  await save('primary', [a, b], false, 'gateway')
  const gateway = await f.inspect()
  expect(gateway.devices).not.toBe(granted.devices)
  await save('primary', [a, b], false, 'disabled')
  expect((await f.inspect()).devices).not.toBe(granted.devices)
  await save('primary', [a])
  expect((await f.inspect()).devices).not.toBe(granted.devices)
  await save('primary', [b, clientKey()])
  expect((await f.inspect()).devices).not.toBe(granted.devices)
  await save('primary', [a, b])
  const second = await save('secondary', [b], true)
  const both = await f.inspect()
  expect(both.devices).not.toBe(granted.devices)
  await save('secondary', [], true)
  const original = await readFile(second, 'utf8')
  const record = JSON.parse(original)
  record.configuration.peers = 'unavailable'
  await writeFile(second, JSON.stringify(record))
  expect(await f.inspect()).toEqual(granted)
  record.configuration.endpointAccess.allowedClientKeys = ['invalid']
  await writeFile(second, JSON.stringify(record))
  await expect(f.inspect()).rejects.toMatchObject(unavailable)
  await writeFile(second, original)
  await unlink(path)
  await expect(f.inspect()).rejects.toMatchObject(unavailable)
})

it.each([false, true])('requires the current Mesh save on its original Runtime without reconfirming it (secondary=%s)', async secondary => {
  const f = await meshFixture()
  const key = clientKey()
  await f.save('domain', [key], secondary)
  const path = await f.save('domain', [key], secondary)
  const confirmed = await f.inspect('original')
  expect(await f.inspect()).toEqual(confirmed)
  await expect(f.inspect(null)).rejects.toMatchObject(unavailable)
  await expect(f.inspect('another-runtime')).rejects.toMatchObject(unavailable)
  const { operationId } = JSON.parse(await readFile(path, 'utf8'))
  const operation = join(dirname(path), 'mesh-network-operations', createHash('sha256').update(JSON.stringify(operationId)).digest('hex') + '.json')
  const saved = JSON.parse(await readFile(operation, 'utf8'))
  for (const change of [{ revision: 'another-revision' }, { status: 'unknown' }]) {
    const bytes = JSON.stringify({ ...saved, result: { ...saved.result, ...change } })
    await writeFile(operation, bytes)
    await expect(f.inspect('original')).rejects.toMatchObject(unavailable)
    expect(await readFile(operation, 'utf8')).toBe(bytes)
  }
  await unlink(operation)
  await expect(f.inspect('original')).rejects.toMatchObject(unavailable)
  await expect(readFile(operation)).rejects.toMatchObject({ code: 'ENOENT' })
})
