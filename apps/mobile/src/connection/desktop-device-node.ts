import type { NodePublishingParams } from '@agentmux/core/node-publishing'
import { HostedRelayRpcPort } from '@agentmux/core/relay-hosted'
import { parseConnectionOfferUrl } from '@agentmux/relay/offer'
import { existingDeviceRelayIdentity } from './relay-identity'

/** The saved device credential authorizes each public read at the original endpoint. */
export async function readPairedDeviceNode({ link, method, params }: {
  link: string
  method: 'node.inspect' | 'node.resources'
  params: NodePublishingParams['node.inspect' | 'node.resources']
}) {
  const offer = parseConnectionOfferUrl(link)
  if (!offer) return null
  const keyPair = await existingDeviceRelayIdentity()
  if (!keyPair) return null
  const rpc = new HostedRelayRpcPort({ offer, keyPair })
  try { return await rpc.forward(method, params, { signal: AbortSignal.timeout(5000) }) }
  finally { rpc.dispose() }
}
