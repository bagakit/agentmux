import { generateKeyPairSync } from 'node:crypto'
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { connectionOfferUrl } from '@agentmux/relay/offer'
import { AgentMuxFileAgentSessionStore } from '@agentmux/core'
import { createRelayMeshIdentity } from '@agentmux/relay/gateway'
import { localMeshIdentityNamespace } from '../src/main/local-mesh-namespace'
import { readMeshLocalDiagnostics } from '../src/main/mesh-local-diagnostics'
import { WorkbenchUserStateStore } from '../src/main/workbench-user-state'

const cleanup: Array<() => Promise<unknown>> = []
afterEach(async () => {
  try { for (const close of cleanup.splice(0).reverse()) await close() } finally { vi.unstubAllEnvs() }
})
async function originalMac() {
  const directory = await mkdtemp('/tmp/amux-mesh-diag-')
  cleanup.push(() => rm(directory, { recursive: true, force: true }))
  const profile = join(directory, 'profile')
  await mkdir(profile, { mode: 0o700 })
  vi.stubEnv('AGENTMUX_RUNTIME_DIRECTORY', join(directory, 'original-socket'))
  const workbench = new WorkbenchUserStateStore(join(profile, 'workbench-user-state.json'))
  return { profile, storePath: join(profile, 'agent-sessions.json'), build: null, appVersion: 'test', rendererId: null,
    lastRecoveryCheck: null, lastLocalRouteRead: null, savedDevices: () => workbench.meshDiagnosticSettings() }
}
it('returns file and recovery evidence when the original socket is missing, without creating a database or separate identity', async () => {
  const source = await originalMac(), privateText = 'PRIVATE_RECORD_DO_NOT_EXPORT'
  await writeFile(join(source.profile, 'retired-runtime-file.json'), privateText, { mode: 0o600 })
  const before = await readdir(source.profile)
  const text = await readMeshLocalDiagnostics(source), report = JSON.parse(text)
  expect(report.original.value).toMatchObject({ socket: { state: 'missing' }, service: { state: 'unavailable' },
    durableRuntimeId: { state: 'read', value: null } })
  expect(report.separate.value.directory.state).toBe('missing')
  expect(report.savedDevices.value.source).toBe('missing')
  expect(await readdir(source.profile)).toEqual(before)
  expect(text).not.toContain(privateText)
  await chmod(join(source.profile, 'retired-runtime-file.json'), 0o644)
  const next = JSON.parse(await readMeshLocalDiagnostics(source))
  expect(next.original.value.files).not.toHaveProperty('retired-runtime-file.json')
  expect(next.original.value.durableRuntimeId).toEqual({ state: 'read', value: null })
})

it('reports a timed-out saved device source and retains completed local observations', async () => {
  const source = await originalMac()
  const keepAlive = setInterval(() => {}, 1000)
  try {
    const report = JSON.parse(await readMeshLocalDiagnostics({ ...source, savedDevices: () => new Promise(() => {}) }))
    expect(report.savedDevices).toMatchObject({ state: 'unavailable', codes: ['ETIMEDOUT'] })
    expect(report.original.value.socket.state).toBe('missing')
    expect(report.separate.value.directory.state).toBe('missing')
  } finally { clearInterval(keepAlive) }
})

it('reports the independent active Host, a real rejected gateway upgrade, original identity loss and the saved unbound device on the same Mac', async () => {
  const source = await originalMac(), scope = await localMeshIdentityNamespace(source.profile)
  const { privateCore } = createRequire(import.meta.url)(resolve('apps/desktop/scripts/fixtures/mesh-settings/private-core.mjs'))
  await mkdir(scope.profile, { mode: 0o700 })
  cleanup.push(() => rm(scope.runtime, { recursive: true, force: true }))
  const child = await privateCore({ namespace: scope, host: true })
  cleanup.push(() => child.close())
  const gateway = createRelayMeshIdentity(), http = createServer()
  http.on('upgrade', (_request, socket) => socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'))
  http.listen(0, '127.0.0.1')
  await once(http, 'listening')
  cleanup.push(() => new Promise<void>(resolve => http.close(() => resolve())))
  const address = http.address()
  if (!address || typeof address === 'string') throw Error('Private gateway did not bind a TCP port')
  const endpoint = { endpoint: '127.0.0.1:' + address.port, useTls: false }
  const settings = await child.client.call('settings.mesh.inspect', {})
  const originalPeer = { peerId: settings.identity.peerId, publicKey: settings.identity.publicKey }
  await child.client.call('settings.mesh.configure', { expectedRevision: settings.revision, operationId: 'diagnostic-test-join',
    configuration: { ...settings.configuration, role: 'participant', networkId: 'diagnostic-fixture', members: [originalPeer,
      { peerId: gateway.peerId, publicKey: gateway.publicKey }], peers: [{ peerId: gateway.peerId, endpoints: [endpoint] }],
      endpointAccess: { allowedClientKeys: [child.devicePublicKey] } } })
  await vi.waitFor(async () => {
    const snapshot = await child.client.call('mesh.inspect', { peerId: gateway.peerId })
    expect(snapshot.peerDial?.lastFailure?.httpStatus).toBe(403)
  }, { timeout: 15000 })
  const offer = { v: 2 as const, serverId: 'saved-device', daemonPublicKeyB64: child.devicePublicKey, relay: endpoint }
  const link = connectionOfferUrl('http://' + endpoint.endpoint + '/', offer)
  const workbench = new WorkbenchUserStateStore(join(source.profile, 'workbench-user-state.json'))
  await workbench.write(JSON.stringify({ version: 1, state: { meshGatewayRuntimeId: settings.owner.runtimeId,
    meshDeviceLinks: { saved: [link], draft: 'PRIVATE_DRAFT' } } }))
  await writeFile(join(source.profile, 'agent-creation-identity.json'), 'PRIVATE_ORIGINAL', { mode: 0o600 })
  // A normal settings read can reconfirm an uncertain directory ACK. A support report must preserve it.
  const operations = join(scope.profile, 'mesh-network-operations')
  const receipts = await readdir(operations)
  expect(receipts).toHaveLength(1)
  const receiptPath = join(operations, receipts[0]!)
  const receipt = JSON.parse(await readFile(receiptPath, 'utf8'))
  receipt.result.status = 'unknown'
  const unconfirmed = JSON.stringify(receipt)
  await writeFile(receiptPath, unconfirmed)
  const primary = join(source.profile, 'semantic-runtime.json')
  const output = await readMeshLocalDiagnostics({ ...source, lastRecoveryCheck: { observedAt: 1, result: { state: 'connecting', code: 'CONTROL_UNAVAILABLE' } } })
  const report = JSON.parse(output)
  expect(report.original.value.durableRuntimeId.value).toBeNull()
  expect(report.original.value.service.state).toBe('unavailable')
  expect(report.separate.value.durableRuntimeId.value).toBe(settings.owner.runtimeId)
  const service = report.separate.value.service.value
  expect(service.authorityHistory).toMatchObject({ state: 'read', value: { history: 'available', observations: { signer: 'confirmed' } } })
  expect(output).not.toContain('previousFingerprint')
  expect(service.settings.value.lastSave).toMatchObject({ operationId: 'diagnostic-test-join', status: 'unknown' })
  expect(await readFile(receiptPath, 'utf8')).toBe(unconfirmed)
  expect(service.owner.runtimeId).toBe(settings.owner.runtimeId)
  expect(service.node.value.runtimeId).toBe(settings.owner.runtimeId)
  expect(service.mesh.value).toMatchObject({ peerId: originalPeer.peerId, endpoint: { state: 'available' }, network: { networkId: 'diagnostic-fixture' } })
  expect(service.dial[0].observation.value.lastFailure).toMatchObject({ stage: 'websocket-upgrade', httpStatus: 403 })
  expect(report.savedDevices.value).toMatchObject({ source: 'database', savedSeparateRuntimeId: settings.owner.runtimeId,
    links: [{ serverId: 'saved-device', gateway: endpoint.endpoint, boundRuntimeId: null }] })
  for (const secret of [child.devicePublicKey, link, 'PRIVATE_DRAFT', 'PRIVATE_ORIGINAL', originalPeer.publicKey]) expect(output).not.toContain(secret)
  expect(await lstat(primary).catch(e => e.code)).toBe('ENOENT')
  expect(await readFile(join(source.profile, 'agent-creation-identity.json'), 'utf8')).toBe('PRIVATE_ORIGINAL')
})

it('distinguishes duplicate peers from ordinary offline profiles without repairing a missing anchor', async () => {
  const source = await originalMac(), separate = await localMeshIdentityNamespace(source.profile)
  await mkdir(separate.profile, { mode: 0o700 })
  const shared = createRelayMeshIdentity()
  const signer = generateKeyPairSync('ed25519')
  const publicKey = signer.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url')
  const privateKey = signer.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url')
  async function putPeer(profile: string, key: typeof shared) {
    await writeFile(join(profile, 'mesh-network-peer.json'),
      JSON.stringify({ schema: 'agentmux.mesh-peer.v1', ...key, epoch: 0, reservationId: null }), { mode: 0o600 })
    await writeFile(join(profile, 'mesh-network-identity.json'),
      JSON.stringify({ schema: 'agentmux.mesh-identity.v1', peerId: key.peerId, publicKey: key.publicKey }), { mode: 0o600 })
  }
  for (const [scope, runtimeId] of [[source, 'original-runtime'], [separate, 'other-runtime']] as const) {
    await new AgentMuxFileAgentSessionStore(scope.storePath).initializeRuntimeAddress(async () => ({
      runtimeId, signerPublicKey: publicKey
    }))
    await putPeer(scope.profile, shared)
  }
  const original = await readdir(source.profile)
  const report = await readMeshLocalDiagnostics(source)
  const result = JSON.parse(report)
  expect(result.identityComparison).toEqual({ state: 'conflict', code: 'MESH_PEER_SHARED_BY_RUNTIMES',
    peerId: shared.peerId, runtimeIds: ['original-runtime', 'other-runtime'] })
  expect(result.original.value.signingIdentity).toEqual({ state: 'read', value: 'missing' })
  expect(await readdir(source.profile)).toEqual(original)
  for (const secret of [shared.publicKey, shared.secretKey]) expect(report).not.toContain(secret)
  const primary = join(source.profile, 'agent-creation-identity.json')
  await writeFile(primary + '.original', JSON.stringify({ schema: 'agentmux.agent-creation-authority.v1',
    runtimeId: 'original-runtime', publicKey, privateKey }), { mode: 0o600 })
  const recovered = await readMeshLocalDiagnostics(source)
  expect(JSON.parse(recovered).original.value.signingIdentity.value).toBe('recovery-copy-only')
  await expect(lstat(primary)).rejects.toMatchObject({ code: 'ENOENT' })
  for (const secret of [publicKey, privateKey]) expect(recovered).not.toContain(secret)
  await putPeer(separate.profile, createRelayMeshIdentity())
  expect(JSON.parse(await readMeshLocalDiagnostics(source)).identityComparison.state).toBe('distinct')
  const anchor = join(separate.profile, 'mesh-network-identity.json')
  await rm(anchor)
  const incomplete = JSON.parse(await readMeshLocalDiagnostics(source))
  expect(incomplete.identityComparison.state).toBe('unknown')
  expect(incomplete.separate.value.meshIdentity.codes).toContain('MESH_IDENTITY_UNCONFIRMED')
  await expect(lstat(anchor)).rejects.toMatchObject({ code: 'ENOENT' })
})
