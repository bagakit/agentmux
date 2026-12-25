import { join } from 'node:path'
import { expect, vi } from 'vitest'
import { exportPublicKey, generateKeyPair } from '@agentmux/relay/e2ee'
import { createAgentMuxDeviceAccess } from '../../src/device-access.js'
import { AgentMuxHostedRuntimeService } from '../../src/hosted-runtime-service.js'
import { AgentMuxControlServer } from '../../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../../src/public-rpc-client.js'
import type { nativeHistoryFixture } from '../fixtures/native-history-session.js'
import { hostedTestFence } from './hosted-runtime-port.js'

// The approved key, its original authority and the separate Mesh pin live only in this fixture.
export async function historyRelay(f: Awaited<ReturnType<typeof nativeHistoryFixture>>, cleanup: Pick<Array<() => Promise<unknown>>, 'push'>) {
  const access = createAgentMuxDeviceAccess(f.store)
  cleanup.push(async () => { access.close(); await access.flush() })
  const identity = { ...hostedTestFence, protocolVersion: 2 as const, processId: process.pid, ctxmux: null, availability: 'connected' as const }
  const hosted = new AgentMuxHostedRuntimeService(f.client, f.storePath, () => identity)
  cleanup.push(() => hosted.dispose())
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'c.sock'), meshState: { directory: f.root, owner: hostedTestFence },
    meshEndpoint: access.endpoint, hostedRuntime: () => hosted })
  await server.start(); cleanup.push(() => server.stop())
  const local = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  cleanup.push(() => local.dispose())
  await vi.waitFor(async () => expect((await local.call('settings.mesh.inspect', {})).identity).not.toBeNull())
  const settings = await local.call('settings.mesh.inspect', {})
  const key = generateKeyPair()
  await local.call('settings.mesh.configure', { operationId: 'private-history', expectedRevision: settings.revision, configuration: {
    ...settings.configuration, role: 'gateway', networkId: 'private-history', listen: { host: '127.0.0.1', port: 0 },
    members: [{ peerId: settings.identity!.peerId, publicKey: settings.identity!.publicKey }],
    endpointAccess: { allowedClientKeys: [exportPublicKey(key.publicKey)] }
  } })
  await vi.waitFor(async () => expect((await local.call('mesh.inspect', {})).endpoint.state).toBe('available'), { timeout: 5_000 })
  const { endpoint } = await local.call('mesh.inspect', {})
  if (endpoint.state !== 'available') throw Error('Private Mesh endpoint is unavailable')
  const connect = async (relayKeyPair = key) => {
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'relay', offer: endpoint.offer }, relayKeyPair })
    cleanup.push(() => rpc.dispose())
    return rpc
  }
  return { identity, offer: endpoint.offer, connect, authority: await access.authority(), server }
}
