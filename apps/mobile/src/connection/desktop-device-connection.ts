import { connectRelayHostedClient } from '@agentmux/core/relay-hosted'
import { parseConnectionOfferUrl, type ConnectionOffer } from '@agentmux/relay/offer'
import type { KeyPair } from '@agentmux/relay/e2ee'

export type DesktopDeviceOpening = {
  expectedRuntimeId?: string
  paths: { link: string; offer: ConnectionOffer }[]
  admitted(runtimeId: string, link: string): Promise<boolean>
  unavailable(message: string): Promise<void>
}

/** Prefer the saved primary without waiting out its transport timeout. */
export async function openDesktopDeviceWorkface(opening: DesktopDeviceOpening, keyPair: KeyPair, signal: AbortSignal) {
  let startAlternates!: () => void
  const alternates = new Promise<void>(resolve => { startAlternates = resolve })
  const grace = setTimeout(startAlternates, 350)
  signal.addEventListener('abort', startAlternates, { once: true })
  const paths = opening.paths.map(path => ({ ...path, cancel: new AbortController() }))
  type Client = Awaited<ReturnType<typeof connectRelayHostedClient<'summary'>>>
  const opened = new Map<typeof paths[number], Client>()
  let selected: typeof paths[number] | undefined
  try {
    const { path, client } = await Promise.any(paths.map(async (path, index) => {
      if (index !== 0) await alternates
      const reading = AbortSignal.any([signal, path.cancel.signal])
      try {
        reading.throwIfAborted()
        const client = await connectRelayHostedClient({ offer: path.offer, keyPair, sessions: 'summary', signal: reading,
          ...(opening.expectedRuntimeId ? { expectedRuntimeId: opening.expectedRuntimeId } : {}) })
        if (reading.aborted) {
          await client.dispose()
          reading.throwIfAborted()
        }
        opened.set(path, client)
        return { path, client }
      } catch (error) {
        if (index === 0) startAlternates()
        throw new Error(path.offer.relay.endpoint + ' · ' + (error instanceof Error ? error.message : String(error)))
      }
    }))
    signal.throwIfAborted()
    selected = path
    return { offer: path.offer, link: path.link, client }
  } catch (error) {
    if (error instanceof AggregateError) throw new Error(error.errors.map((cause: Error) => cause.message).join('\n'))
    throw error
  } finally {
    signal.removeEventListener('abort', startAlternates)
    clearTimeout(grace)
    for (const path of paths) {
      if (path === selected) continue
      path.cancel.abort()
      void opened.get(path)?.dispose().catch(() => {})
    }
  }
}

type OpeningBridge = Pick<DesktopDeviceOpening, 'admitted' | 'unavailable'>
export function desktopDeviceOpening(value: string): DesktopDeviceOpening {
  const bridge = (window as Window & { amuxRemoteViewOpening?: OpeningBridge }).amuxRemoteViewOpening
  if (!bridge) throw new Error('Open this saved device from AgentMux Desktop.')
  const { expectedRuntimeId, links } = JSON.parse(value) as { expectedRuntimeId?: string; links: string[] }
  const paths = links.map(link => {
    const offer = parseConnectionOfferUrl(link)
    if (!offer) throw new Error('The saved device link has no endpoint identity.')
    return { link, offer }
  })
  return { ...(expectedRuntimeId ? { expectedRuntimeId } : {}), paths, admitted: bridge.admitted, unavailable: bridge.unavailable }
}
