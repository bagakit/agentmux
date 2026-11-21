import { openRelayHostedWorkface } from '@agentmux/core/relay-hosted'
import { MAX_ALTERNATE_RELAYS, parseConnectionOfferUrl, type ConnectionOffer } from '@agentmux/relay/offer'
import type { KeyPair } from '@agentmux/relay/e2ee'
import type { ConnectionFailure } from '@agentmux/core/remote-transport-observation'

export type DesktopDeviceOpening = {
  expectedRuntimeId?: string
  paths: { link: string; offer: ConnectionOffer }[]
  admitted(runtimeId: string, link: string, failures: ConnectionFailure<number>[]): Promise<boolean>
  observeFailures(failures: ConnectionFailure<number>[]): Promise<void>
  unavailable(message: string, failures?: ConnectionFailure<number>[]): Promise<void>
}

export async function openDesktopDeviceWorkface(opening: DesktopDeviceOpening, keyPair: KeyPair, signal: AbortSignal,
  observeOpeningFailures: (failures: ConnectionFailure<number>[]) => void) {
  const [primary, ...backups] = opening.paths
  if (!primary) throw new Error('Choose a saved device connection.')
  const alternateRelays: ConnectionOffer['relay'][] = []
  const originalPosition = [0]
  for (const [index, { offer: { relay } }] of backups.entries()) {
    if (alternateRelays.length === MAX_ALTERNATE_RELAYS) break
    if ([primary.offer.relay, ...alternateRelays].some(saved => saved.endpoint === relay.endpoint && saved.useTls === relay.useTls)) continue
    alternateRelays.push(relay)
    originalPosition.push(index + 1)
  }
  const originalFailures = (failures: ConnectionFailure<number>[]) =>
    failures.map(failure => ({ ...failure, candidate: originalPosition[failure.candidate]! }))
  const { client, relay, failures, readCurrentWorkface } = await openRelayHostedWorkface({
    offer: { ...primary.offer, alternateRelays },
    keyPair, signal, sessions: 'summary', ...(opening.expectedRuntimeId ? { expectedRuntimeId: opening.expectedRuntimeId } : {}),
    observeOpeningFailures: failures => observeOpeningFailures(originalFailures(failures)),
  })
  // Core returns an actual selected carrier. The document returns its exact
  // saved URL so Main can verify the original opening intent.
  const path = opening.paths.find(({ offer }) => offer.relay.endpoint === relay.endpoint && offer.relay.useTls === relay.useTls)
  if (!path) {
    await client.dispose()
    throw new Error('The workface opened on an unrecognized device connection.')
  }
  return { ...path, client, failures: originalFailures(failures), readCurrentWorkface }
}

export type ReadCurrentDesktopWorkface = Awaited<ReturnType<typeof openDesktopDeviceWorkface>>['readCurrentWorkface']

type OpeningBridge = Pick<DesktopDeviceOpening, 'admitted' | 'observeFailures' | 'unavailable'>
export function desktopDeviceOpening(value: string): DesktopDeviceOpening {
  const bridge = (window as Window & { amuxRemoteViewOpening?: OpeningBridge }).amuxRemoteViewOpening
  if (!bridge) throw new Error('Open this saved device from AgentMux Desktop.')
  const { expectedRuntimeId, links } = JSON.parse(value) as { expectedRuntimeId?: string; links: string[] }
  const paths = links.map(link => {
    const offer = parseConnectionOfferUrl(link)
    if (!offer) throw new Error('The saved device link has no endpoint identity.')
    return { link, offer }
  })
  return { ...(expectedRuntimeId ? { expectedRuntimeId } : {}), paths, admitted: bridge.admitted,
    observeFailures: bridge.observeFailures, unavailable: bridge.unavailable }
}
