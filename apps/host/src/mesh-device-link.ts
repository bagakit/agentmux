import { parseConnectionOfferUrl } from '@agentmux/relay/offer'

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

export type DeviceRoute = ReturnType<typeof readMeshDeviceLink>
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** Only an already saved endpoint with an explicit Runtime binding participates. */
export function savedDeviceRoutes(links: unknown, runtimeId: string): DeviceRoute[] {
  if (!object(links) || !Array.isArray(links.saved) || !object(links.bindings)) return []
  const result: DeviceRoute[] = []
  for (const value of new Set(links.saved)) {
    if (typeof value !== 'string') continue
    try {
      const route = readMeshDeviceLink(value), binding = links.bindings[meshDeviceMapId(route.offer)]
      if (object(binding) && binding.runtimeId === runtimeId) result.push(route)
    } catch { /* An unreadable link does not exclude other saved routes. */ }
  }
  return result
}
