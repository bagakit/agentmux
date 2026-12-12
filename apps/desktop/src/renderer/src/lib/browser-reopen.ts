import type { SpaceCloseReceipt } from '@agentmux/core/space-close'
import type { AppState } from '../store'
import { isSystemWebUrl } from '../../../shared/system-web-url'

/** A session-local address for a new GET. No document, form, Agent or native owner. */
export type ClosedBrowserPage = { workspaceId: string; profileId: string; url: string; survey: boolean }
export type ReopenTarget = { profileId: string; survey: true } |
  { profileId: string; survey: false; workspaceId: string; displayWorkspaceId: string; groupId: string }

export function closingBrowserPages(state: Pick<AppState, 'tabs' | 'surveyPageReferences'>, record: SpaceCloseReceipt) {
  const { target, projection } = record.plan
  const tab = state.tabs[target.tabId]
  if (!tab || !projection.closesView) return []
  return projection.surfaces.flatMap(({ owner }) => {
    if (owner.kind !== 'browser') return []
    const page = tab.regions[owner.regionId]
    if (page?.kind !== 'browser' || page.browserId !== owner.browserId || page.mode !== 'normal' ||
      page.capsuleId || !page.profileId || !isSystemWebUrl(page.url)) return []
    const url = new URL(page.url)
    if (url.username || url.password) return []
    const survey = state.surveyPageReferences.some(ref => ref.regionId === page.regionId && ref.browserId === page.browserId)
    return [{ owner, page: { workspaceId: page.workspaceId, profileId: page.profileId, url: page.url, survey } }]
  })
}

export function acknowledgedBrowserPages(candidates: ReturnType<typeof closingBrowserPages>, result: SpaceCloseReceipt) {
  return candidates.flatMap(({ owner, page }) => {
    const original = result.resources.find(resource => resource.key === 'browser:' + owner.browserId)
    const receipt = original?.receipt
    return original?.outcome === 'acknowledged' && receipt && 'kind' in receipt && receipt.kind === 'browser-closed' &&
      receipt.browserId === owner.browserId && result.clientProjection.removedRegions.includes(owner.regionId) ? [page] : []
  })
}

export function lastClosedPage(pages: readonly ClosedBrowserPage[], target: ReopenTarget) {
  return pages.find(page => page.profileId === target.profileId && page.survey === target.survey &&
    (target.survey || page.workspaceId === target.workspaceId))
}
