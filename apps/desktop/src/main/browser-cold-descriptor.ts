import type { AgentMuxBrowserTarget } from '@agentmux/core'
import { parseBrowserSource, projectBrowserTargetAddress, projectBrowserTargetTitle } from '@agentmux/core'
import type { AgentMuxSpatialGraph, SpatialJson } from '@agentmux/core/spatial-graph'
import type { CapsuleInspection } from '@agentmux/core/capsule'
import { cloneBrowserViewport, isBrowserViewport, type BrowserViewport } from '../shared/browser-viewport.js'
import { browserObjectLink } from '../shared/browser-object-link.js'

/** Host resource metadata stays in Core; only Main interprets it as a page to acquire. */
export type BrowserColdDescriptor = {
  id: string
  workspaceId: string
  url: string
  title: string
  mode: 'normal' | 'private'
  profileId?: string
  /** Container provenance survives navigation; it does not grant the current document a bridge. */
  capsuleId?: string
  capsuleOrigin?: string
  capsuleRemote?: import('../shared/contracts.js').CapsuleRemoteSource
  /** Presentation hint only. Reading it cannot change the original owner or storage. */
  capsuleObjectLink?: string
  /** Original presentation requests associated by Main; membership is not completion evidence. */
  capsuleOpenOperationIds?: string[]
  /** Resolved by the original Host when acquiring this exact cold owner; never persisted here. */
  capsule?: CapsuleInspection
  /** Older records did not save a viewport. Absence is not a confirmed responsive setting. */
  viewport?: BrowserViewport
  agent?: import('@agentmux/core').AgentMuxBrowserControl['agent']
  source?: import('@agentmux/core').AgentMuxBrowserSource
  warning?: string
}

const ambiguousBrowserRegion = 'The exact saved Browser Region is unavailable or ambiguous. Keep the original page and retry its connection.'
const unknownBrowserAgent = 'The saved Browser Agent association is unconfirmed. You can use the page. Open Browser activity → Check Agent association, or select Choose Agent to hand over control.'

export function browserColdDescriptor(graph: AgentMuxSpatialGraph | null, id: string): BrowserColdDescriptor {
  if (!graph) throw new Error('Saved Browser ownership is unconfirmed. The original Region is kept; retry its connection.')
  const regions = graph.regions.filter(region => region.kind === 'browser' && region.browserId === id)
  if (regions.length !== 1) throw new Error(ambiguousBrowserRegion)
  const region = regions[0]!
  const placed = graph.tabs.some(tab => tab.tabId === region.tabId && tab.regionIds.includes(region.regionId))
  return readColdBrowserDescriptor(id, graph.resources['region:' + region.regionId], placed)
}

function readColdBrowserDescriptor(id: string, data: SpatialJson | undefined, placed: boolean): BrowserColdDescriptor {
  if (!placed || !data || typeof data !== 'object' || Array.isArray(data) || data.browserId !== id ||
    typeof data.workspaceId !== 'string' || !data.workspaceId || typeof data.url !== 'string' || !data.url ||
    (data.mode !== undefined && data.mode !== 'normal' && data.mode !== 'private') ||
    (data.profileId !== undefined && data.profileId !== null && typeof data.profileId !== 'string') ||
    (data.capsuleId !== undefined && (typeof data.capsuleId !== 'string' || !data.capsuleId.trim())) ||
    (data.capsuleId !== undefined && (typeof data.capsuleOrigin !== 'string' || !isCapsuleOrigin(data.capsuleOrigin))) ||
    (data.capsuleOrigin !== undefined && data.capsuleId === undefined) ||
    (data.capsuleRemote !== undefined && (!data.capsuleId || !isCapsuleRemoteSource(data.capsuleRemote))) ||
    (data.capsuleOpenOperationIds !== undefined && (data.capsuleId === undefined || !Array.isArray(data.capsuleOpenOperationIds) ||
      data.capsuleOpenOperationIds.some(id => typeof id !== 'string' || !id.trim()) || new Set(data.capsuleOpenOperationIds).size !== data.capsuleOpenOperationIds.length)) ||
    (data.capsuleId !== undefined && (data.mode === 'private' || data.profileId != null)) ||
    (data.viewport !== undefined && !isBrowserViewport(data.viewport))) {
    throw new Error('The original Browser resource descriptor is incomplete. Its Region is kept; restore its saved resource before retrying.')
  }
  // The saved association is metadata, never restored input permission or a live Run.
  let agent: BrowserColdDescriptor['agent']
  let warning = data.agent === undefined ? unknownBrowserAgent : undefined
  if (data.agent === null) agent = null
  else if (data.agent !== undefined) {
    if (!data.agent || typeof data.agent !== 'object' || Array.isArray(data.agent) ||
      Object.keys(data.agent).some(key => !['hostId', 'agentSessionId'].includes(key)) ||
      typeof data.agent.hostId !== 'string' || !data.agent.hostId.trim() ||
      typeof data.agent.agentSessionId !== 'string' || !data.agent.agentSessionId.trim()) {
      warning = unknownBrowserAgent
    } else agent = { hostId: data.agent.hostId, agentSessionId: data.agent.agentSessionId }
  }
  const privateMode = data.mode === 'private'
  let source: BrowserColdDescriptor['source']
  if (data.source !== undefined) {
    try { source = parseBrowserSource(data.source) }
    catch { warning = [warning, 'The saved Browser source is unconfirmed. The original page remains usable; inspect its source before returning.'].filter(Boolean).join(' ') }
  }
  return { id, workspaceId: data.workspaceId, url: privateMode ? 'about:blank' : data.url,
    title: privateMode ? 'Private page' : typeof data.title === 'string' ? data.title : '', mode: privateMode ? 'private' : 'normal',
    ...(!privateMode && data.profileId ? { profileId: data.profileId as string } : {}),
    ...(data.capsuleId ? { capsuleId: data.capsuleId as string, capsuleOrigin: data.capsuleOrigin as string } : {}),
    ...(data.capsuleRemote ? { capsuleRemote: structuredClone(data.capsuleRemote) as NonNullable<BrowserColdDescriptor['capsuleRemote']> } : {}),
    ...(data.capsuleRemote && typeof data.capsuleObjectLink === 'string' ? { capsuleObjectLink: data.capsuleObjectLink } : {}),
    ...(Array.isArray(data.capsuleOpenOperationIds) ? { capsuleOpenOperationIds: [...data.capsuleOpenOperationIds] as string[] } : {}),
    ...(data.viewport !== undefined ? { viewport: cloneBrowserViewport(data.viewport as BrowserViewport) } : {}),
    ...(source ? { source } : {}), ...(agent === undefined ? {} : { agent }), ...(warning ? { warning } : {}) }
}

export function isCapsuleRemoteSource(value: unknown): value is import('../shared/contracts.js').CapsuleRemoteSource {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(key => key === 'hostId' || key === 'runtimeId') &&
    ['hostId', 'runtimeId'].every(key => typeof Reflect.get(value, key) === 'string' && Reflect.get(value, key).trim() && !/[\0\r\n]/u.test(Reflect.get(value, key))))
}

function isCapsuleOrigin(value: string): boolean {
  try { const url = new URL(value); return url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.origin === value }
  catch { return false }
}

/** Resolve all unknown owners in one graph pass, preserving ambiguity per Browser. */
export function* coldBrowserDescriptors(graph: AgentMuxSpatialGraph, known: Pick<ReadonlySet<string>, 'has'>) {
  const occurrences = new Map<string, AgentMuxSpatialGraph['regions'][number] | null>()
  for (const region of graph.regions) {
    const id = region.browserId
    if (region.kind !== 'browser' || !id || known.has(id)) continue
    occurrences.set(id, occurrences.has(id) ? null : region)
  }
  if (!occurrences.size) return
  const members = new Map(graph.tabs.map(tab => [tab.tabId, new Set(tab.regionIds)]))
  for (const [id, region] of occurrences) {
    try {
      if (!region) throw new Error(ambiguousBrowserRegion)
      const saved = readColdBrowserDescriptor(id, graph.resources['region:' + region.regionId],
        members.get(region.tabId)?.has(region.regionId) === true)
      yield { id, saved }
    } catch (error) { yield { id, error } }
  }
}

/** Discovery never acquires a native page and never replaces an existing Main fact.
 * labelOf reads Main's committed Profile list. Unknown labels stay absent. */
export function coldBrowserTargets(graph: AgentMuxSpatialGraph | null, live: readonly AgentMuxBrowserTarget[],
  labelOf: (profileId: string) => string | undefined = () => undefined): AgentMuxBrowserTarget[] {
  if (!graph) return []
  const known = new Set(live.map(target => target.id))
  return Array.from(coldBrowserDescriptors(graph, known), ({ id, saved, error }): AgentMuxBrowserTarget => {
    try {
      if (!saved) throw error
      const objectLink = browserObjectLink(saved)
      const label = saved.mode === 'normal' && !saved.capsuleId && saved.profileId ? labelOf(saved.profileId) : undefined
      return projectBrowserTargetAddress({ id, workspaceId: saved.workspaceId, source: 'embedded', mode: saved.mode,
        ...(label === undefined ? {} : { profile: { id: saved.profileId!, label } }),
        ...(saved.source ? { openedFrom: saved.source } : {}),
        status: 'unavailable', url: saved.url, ...(objectLink ? { objectLink } : {}), title: projectBrowserTargetTitle(saved.title), capabilities: [],
        control: { owner: 'unknown', activeOperationId: null, revision: 0, inputIsolation: 'unconfirmed',
          ...(saved.agent === undefined ? {} : { agent: saved.agent }) },
        warning: [saved.warning, 'The saved page has no confirmed native owner. Display it or run a Browser operation to restore this same identity.'].filter(Boolean).join(' ') })
    } catch (error) {
      return { id, workspaceId: null, source: 'embedded', status: 'unavailable',
        url: '', title: '', capabilities: [], warning: error instanceof Error ? error.message : String(error) }
    }
  })
}
