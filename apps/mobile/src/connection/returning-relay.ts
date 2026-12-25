import { prepareAgentMuxRpcRelay, relayDeviceKeyFingerprint } from '@agentmux/core/public-rpc-relay'
import { parseConnectionOffer } from '@agentmux/relay/offer'
import type { StartupWorkface } from '../recovery/startup-workface'
import { OFFER_KEY } from './offer-key'
import { existingDeviceRelayIdentity } from './relay-identity'

/** Only the original HTTPS gateway can start a handshake. No new key, pairing, RPC or fallback route. */
export async function prepareReturningRelay(startup: StartupWorkface, signal: AbortSignal) {
  const binding = startup.returningHost()
  if (!binding || signal.aborted || location.hash || location.protocol !== 'https:') return
  const saved = localStorage.getItem(OFFER_KEY)
  if (!saved) return
  const offer = parseConnectionOffer(JSON.parse(saved))
  if (offer.serverId !== binding.hostId || !offer.relay.useTls || offer.relay.endpoint !== location.host) return
  const keyPair = await existingDeviceRelayIdentity()
  if (signal.aborted || location.hash || localStorage.getItem(OFFER_KEY) !== saved ||
      !keyPair || relayDeviceKeyFingerprint(keyPair.publicKey) !== binding.deviceKeyFingerprint) return
  const opening = prepareAgentMuxRpcRelay({ offer, keyPair })
  signal.addEventListener('abort', () => opening.dispose(), { once: true })
  return { saved, recordId: binding.recordId, runtimeId: binding.runtimeId, opening }
}

export type ReturningRelay = NonNullable<Awaited<ReturnType<typeof prepareReturningRelay>>>
