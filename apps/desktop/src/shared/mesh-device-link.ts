import { parseConnectionLinkUrl, parseConnectionOfferUrl } from '@agentmux/relay/offer'
import type { NodeIdentity } from '@agentmux/core/node-publishing'
import type { ConnectionFailure } from '@agentmux/core/remote-transport-observation'

export type SavedDeviceBinding = Pick<NodeIdentity, 'runtimeId' | 'alias' | 'displayName'>

export type RemoteViewCandidate = { hostId: string } | { relayEdgeId: string } | { deviceLinks: string[] }
export type RemoteViewTarget = string | { hostId: string; expectedRuntimeId?: string } | { relayEdgeId: string; expectedRuntimeId: string }
  | { deviceLinks: string[]; expectedRuntimeId?: string }
  | { candidates: RemoteViewCandidate[]; expectedRuntimeId: string }
export type RemoteViewConnectionFailure = ConnectionFailure<number> & { deviceLink?: string }
export type RemoteViewOpeningReceipt = { runtimeId: string; link: string; failures?: RemoteViewConnectionFailure[] }
export type RemoteViewSelection = { runtimeId: string; candidate: number; link?: string; transport?: 'ssh' | 'tailcat'; failures?: RemoteViewConnectionFailure[] }
export type RemoteViewOpeningFailure = { unavailable: string; failures: RemoteViewConnectionFailure[] }
export type RemoteViewOpeningResult = RemoteViewOpeningReceipt | RemoteViewSelection | RemoteViewOpeningFailure

/** An unbound link can start pairing; a bound link must open its original Runtime. */
export function savedDeviceLinkTarget(link: string, runtimeId?: string): RemoteViewTarget {
  return runtimeId ? { deviceLinks: [link], expectedRuntimeId: runtimeId } : link
}

export function readPinnedMeshDeviceLink(input: string) {
  const url = new URL(input.trim())
  const link = parseConnectionLinkUrl(url.href)
  return link?.kind === 'pin' && url.pathname === '/' ? { url: url.href, pin: link.pin, endpoint: url.host } : undefined
}

/** A gateway issues a complete endpoint offer at its own advertised origin. */
export function readMeshDeviceLink(input: string) {
  const url = new URL(input.trim())
  const offer = parseConnectionOfferUrl(url.href)
  if (!offer || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search ||
      url.pathname !== '/' || url.host !== offer.relay.endpoint || (url.protocol === 'https:') !== offer.relay.useTls) {
    throw new Error('Paste the complete access link issued by the gateway.')
  }
  return { url: url.href, offer }
}

/** Endpoint identity is independent of its path through a gateway. */
export function meshDeviceMapId(offer: { serverId: string; daemonPublicKeyB64: string }) {
  return 'device:' + JSON.stringify([offer.serverId, offer.daemonPublicKeyB64])
}
