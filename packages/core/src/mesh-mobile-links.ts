import { connectionOfferUrl, parseConnectionOffer } from '@agentmux/relay/offer'
import type { MeshNetworkInspection } from './mesh-network.js'

export type MeshMobileLink = {
  domain: string
  gatewayPeerId: string
  endpoint: string
  url: string
  observedAt: number
}

/** Local candidates only. The remote gateway, mobile page and device admission remain unconfirmed. */
export function meshMobileLinks(view: MeshNetworkInspection): MeshMobileLink[] {
  const { network, identity, endpoint, observedAt } = view
  if (network?.state !== 'active' || !network.networkId || !view.activeRevision || endpoint.state !== 'available' ||
      !identity || identity.peerId !== network.identity?.peerId || identity.epoch !== network.identity.epoch ||
      identity.publicKey !== network.identity.publicKey) return []
  const domain = network.networkId
  if (view.domain !== undefined && view.domain !== domain || network.membership && network.membership.validUntil <= observedAt) return []

  const { offer } = endpoint
  try { parseConnectionOffer(offer) } catch { return [] }
  if (offer.originPeerId !== undefined && offer.originPeerId !== identity.peerId) return []
  // A manual gateway can prefer a different publisher for the same server ID.
  const local = network.routes.find(route => route.serverId === offer.serverId && route.originPeerId === identity.peerId)
  if (!local || local.path.length !== 1 ||
      local.path[0] !== identity.peerId || local.endpoint && (local.endpoint.runtimeId !== view.owner.runtimeId ||
        local.endpoint.daemonPublicKeyB64 !== offer.daemonPublicKeyB64)) return []

  // Use the producer's paths, including transit gateways. A forwarding-only neighbor
  // can also confirm the current direct connection without publishing its own endpoint.
  const connected = new Map(network.peers.filter(peer => peer.state === 'connected').map(peer => [peer.peerId, peer.connectionId]))
  const routed = new Set<string>()
  for (const { path } of network.routes) {
    if (path[0] !== identity.peerId || !path[1] || !connected.has(path[1])) continue
    for (const peerId of path) routed.add(peerId)
  }
  const links: MeshMobileLink[] = []
  for (const record of network.records) {
    const gatewayPeerId = record.originPeerId
    if (record.networkId !== domain) continue
    if (gatewayPeerId === identity.peerId) {
      if (view.gateway.state !== 'listening' || record.epoch !== identity.epoch) continue
    } else if (!routed.has(gatewayPeerId) && !record.neighbors.some(peer => peer.peerId === identity.peerId &&
      peer.peerEpoch === identity.epoch && peer.connectionId === connected.get(gatewayPeerId))) continue
    const seen = new Set<string>()
    for (const relay of record.advertisedIngress) {
      if (!relay.useTls || seen.has(relay.endpoint)) continue
      seen.add(relay.endpoint)
      try {
        const url = connectionOfferUrl(`https://${relay.endpoint}/`, { ...offer, originPeerId: identity.peerId, relay })
        if (new URL(url).host === relay.endpoint) links.push({ domain, gatewayPeerId, endpoint: relay.endpoint, url, observedAt })
      } catch { /* An invalid ingress does not hide other candidates. */ }
    }
  }
  return links
}
