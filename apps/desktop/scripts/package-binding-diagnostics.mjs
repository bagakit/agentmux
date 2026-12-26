import { bindingStatus, placedTabIds } from '../src/shared/workbench-binding-status.ts'
import { originalSourceAgentAddress } from '../src/shared/original-source-address.ts'

// Keep the safety decision independent of display addresses, including for older observations.
function* unresolved(workbench) {
  for (const tab of workbench.tabs) for (const region of tab.regions) {
    if (region.kind === 'agent' && region.phase === 'attached') {
      // An attached Agent can outlive its Session observation. Its SID alone cannot identify a Run.
      if (region.control?.kind !== 'agent' || region.control.agentSessionId !== region.sessionId) yield { tab, region }
    } else if ((region.kind === 'agent' || region.kind === 'terminal') && region.processState === 'running' && !region.control) {
      yield { tab, region }
    }
  }
}

export function unconfirmedRunRegions(workbench) {
  return Array.from(unresolved(workbench), ({ region }) => region.regionId)
}

function indexOnce(index, key, value) {
  index.set(key, index.has(key) ? null : value)
}

// Some clients also report confirmed source Tabs. Absence of that observation never
// establishes authority. A conflicting observation rules out even a display match.
function matchesReceipt(receipt, row, address) {
  if (receipt === undefined) return true
  if (!receipt || receipt.workspaceId !== row.workspaceId || !Array.isArray(receipt.regions)) return false
  const source = receipt.source
  if (!source || source.runtimeId !== address.runtimeId || source.spaceId !== address.spaceId ||
      source.zoneId !== address.zoneId || source.workspaceId !== address.workspaceId || source.tabId !== address.tabId) return false
  const matches = receipt.regions.filter(entry => entry?.regionId === row.regionId || entry?.sourceRegionId === address.regionId)
  return matches.length === 1 && matches[0].regionId === row.regionId && matches[0].sourceRegionId === address.regionId
}

export function unconfirmedBindings(workbench) {
  const tabs = new Map(), regions = new Map(), receipts = new Map()
  for (const tab of workbench.tabs) {
    indexOnce(tabs, tab.id, tab)
    for (const region of tab.regions) indexOnce(regions, region.regionId, region)
  }
  for (const receipt of workbench.sourceTabProjections ?? []) indexOnce(receipts, receipt.tabId, receipt)
  return Array.from(unresolved(workbench), ({ tab, region }) => {
    const { regionId, workspaceId, kind, sessionId } = region
    const row = { tabId: tab.id, regionId, workspaceId, kind, sessionId }
    if (kind !== 'agent' || region.phase !== 'attached' || region.control || tab.workspaceId !== workspaceId ||
        !tabs.get(tab.id) || !regions.get(regionId)) return row
    const projection = originalSourceAgentAddress(row)
    return projection && matchesReceipt(receipts.get(tab.id), row, projection) ? { ...row, projection } : row
  })
}

// The raw control gap is preserved for Runtime handoff. Only this projection
// explains the impact on the workbench. Never use it to prove a Run absent.
export function bindingReview(workbench) {
  const placed = placedTabIds(workbench.layouts)
  const receipts = Array.isArray(workbench.sourceTabProjections) ? new Map() : undefined
  for (const tab of workbench.sourceTabProjections ?? []) indexOnce(receipts, tab.tabId, tab)
  const matches = new Map(), checks = new Map()
  const key = row => JSON.stringify([row.tabId, row.regionId])
  for (const match of workbench.desktop?.mountedRunMatches ?? []) indexOnce(matches, key(match), match)
  for (const check of workbench.desktop?.mountedChecks ?? []) indexOnce(checks, key(check), check)
  const counts = { session: 0, history: 0, device: 0, recovery: 0, checking: 0 }
  const summary = { counts, detached: 0, affected: 0, pending: 0 }
  function record(row, evidence) {
    const inLayout = placed?.has(row.tabId)
    const status = bindingStatus({ ...evidence, placed: inLayout })
    counts[status]++
    if (inLayout === false) summary.detached++
    else if (status === 'device' || status === 'recovery') summary.affected++
    else if (status === 'checking') summary.pending++
    return { status, ...(inLayout !== undefined && { inLayout }) }
  }
  function source(row) {
    if (!row.projection) return {}
    const id = key(row), saved = checks.get(id)?.check
    const source = receipts?.get(row.tabId)?.source
    if (!source?.ownerInstanceId || !Number.isSafeInteger(source.revision) || source.revision < 0) {
      const failed = saved === 'creationUnknown' || saved === 'accessDenied' || saved === 'sourceTimeout' || saved === 'sourceUnavailable'
      return failed && receipts && !receipts.has(row.tabId) ? { check: saved } : {}
    }
    if (matches.get(id) && !checks.has(id)) return { receipt: 'mountedRun', mounted: true }
    return { receipt: 'position', check: saved === 'sourceTimeout' || saved === 'sourceUnavailable' ? undefined : saved }
  }
  return { summary, record, source, receipts }
}

export function bindingDiagnostics(workbench) {
  const rows = unconfirmedBindings(workbench)
  if (!rows.length) return
  const review = bindingReview(workbench)
  for (const row of rows) review.record(row, review.source(row))
  return {
    review: review.summary,
    originalSpaceProjections: rows.filter(row => row.projection),
    otherRegions: rows.filter(row => !row.projection)
  }
}

export function bindingSummary({ originalSpaceProjections, otherRegions, review }) {
  const total = originalSpaceProjections.length + otherRegions.length
  const sample = otherRegions.slice(0, 3).map(row => row.regionId).filter(id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(id))
  const examples = sample.length ? ' (' + sample.join(', ') + ')' : ''
  const impact = review ? `Affected views ${review.affected}, awaiting evidence ${review.pending}, outside layouts ${review.detached}. ` : ''
  return impact + `Direct Run controls unconfirmed at ${total} positions before the update. ` +
    `Original Space projections ${originalSpaceProjections.length}, other Regions ${otherRegions.length}${examples}. ` +
    'Projection addresses identify views only. Check the original bindings with pnpm package:mac:bindings.'
}
