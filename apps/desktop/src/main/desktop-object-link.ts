import { parseAmuxObjectLink } from '@agentmux/core'
import { objectLinkSourceSchema } from '../shared/object-link-source.js'
import type { BrowserViewManager } from './browser-view-manager.js'
import type { SpatialLinkIngress } from './spatial-link-ingress.js'

export async function openDesktopObjectLink(ingress: SpatialLinkIngress | undefined,
  browsers: Pick<BrowserViewManager, 'currentCapsuleAddress'>, url: string, input?: unknown): Promise<void> {
  const source = objectLinkSourceSchema.optional().parse(input)
  if (source?.browserId && browsers.currentCapsuleAddress(source.browserId, parseAmuxObjectLink(url))) return
  if (!ingress) throw new Error('Object link navigation requires the main Desktop window. Retry this link there.')
  const issue = await ingress.receive(url, source?.occurrence)
  if (issue) throw new Error(issue)
}
