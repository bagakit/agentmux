import { join } from 'node:path'
import { exportPublicKey } from '@agentmux/relay/e2ee'
import { createRelayMeshIdentity, startRelayGateway } from '@agentmux/relay/gateway'
import type { AgentMuxRpcClient } from '../../src/public-rpc-client.js'
import { loadOrCreateRelayKeyPair } from '../../src/rpc-relay-keypair.js'
import { until } from './headless-runtime-fixture.js'

type CoreFixture = { scope: { env: NodeJS.ProcessEnv }; rpc: AgentMuxRpcClient }
const relayClientKey = async ({ scope }: CoreFixture) => exportPublicKey((await loadOrCreateRelayKeyPair(join(scope.env.HOME!, '.agentmux', 'relay-client-keypair.json'))).publicKey)

export async function originalGateway(receivers: CoreFixture[], cleanup: Array<() => Promise<void> | void>) {
  const identity = { ...createRelayMeshIdentity(), epoch: 1 }
  const settings = await Promise.all(receivers.map(({ rpc }) => until(() => rpc.call('settings.mesh.inspect', {}), value => value.identity !== null, 'receiver Mesh identity')))
  const peers = settings.map(value => ({ peerId: value.identity!.peerId, endpoints: [] }))
  const members = [identity, ...settings.map(value => value.identity!)].map(({ peerId, publicKey }) => ({ peerId, publicKey }))
  const networkId = 'original-route-relay-network'
  const gateway = await startRelayGateway({ host: '127.0.0.1', port: 0, publishers: [], mesh: { networkId, identity, members, peers } })
  cleanup.push(() => gateway.stop())
  const relay = { endpoint: `127.0.0.1:${gateway.port}`, useTls: false }
  return async (receiver: CoreFixture, client: CoreFixture) => {
    const original = settings[receivers.indexOf(receiver)]!
    await receiver.rpc.call('settings.mesh.configure', { expectedRevision: original.revision, operationId: 'adopt-receiver-mesh', configuration: {
      ...original.configuration, role: 'participant', networkId, members, peers: [{ peerId: identity.peerId, endpoints: [relay] }],
      endpointAccess: { allowedClientKeys: [await relayClientKey(client)] },
    } })
    const published = await until(() => receiver.rpc.call('mesh.inspect', {}), value => value.endpoint.state === 'available', 'receiver business endpoint')
    if (published.endpoint.state !== 'available') throw Error('Original receiver did not publish')
    const offer = { ...published.endpoint.offer, relay }
    await until(() => gateway.resolvePublisher(offer.serverId), Boolean, 'original gateway publisher')
    return offer
  }
}
