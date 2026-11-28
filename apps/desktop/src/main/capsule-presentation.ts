import { AGENTMUX_CONTROL_SCHEMA_VERSION, AgentMuxError, parseAgentMuxControlRequest,
  formatAmuxObjectLink, parseAmuxObjectLink, type AgentMuxControlRequest, type AgentMuxControlResult, type AgentMuxRpcCallContext, type AgentMuxRpcServiceOptions } from '@agentmux/core'
import type { AgentMuxSpatialGraph } from '@agentmux/core/spatial-graph'
import type { CapsuleCallContext, CapsuleInspection, CapsuleOpenResult, CapsuleParamsMap } from '@agentmux/core/capsule'
import { browserColdDescriptor } from './browser-cold-descriptor.js'
import { desktopWorkbenchObservationSchema } from '../shared/client-observation.js'
import type { BrowserSnapshot, CapsuleRemoteSource } from '../shared/contracts.js'
import type { BrowserViewManager } from './browser-view-manager.js'
import { setTimeout as delay } from 'node:timers/promises'
import { capsulePlacementOccurrence, type ObjectLinkOccurrence } from '../shared/object-link-source.js'

/** The single native Capsule acquisition path, shared by all Desktop page presentations. */
export async function createCapsuleBrowserDocument(ports: { inspect(capsuleId: string): Promise<CapsuleInspection>; browsers: Pick<BrowserViewManager, 'create'> },
  input: { id: string; url: string; workspaceId: string | null; rememberedProfileId?: string | undefined; mode?: import('@agentmux/core').AgentMuxBrowserMode | undefined;
    viewport?: import('../shared/contracts.js').BrowserViewport | undefined; capsuleId: string; operationId?: string | undefined }) {
  if (input.mode === 'private' || input.rememberedProfileId !== undefined) throw new Error('Capsule storage belongs to its original page, independently of Browser user Profiles.')
  const capsule = await ports.inspect(input.capsuleId)
  if (capsule.endpoint.status !== 'available') throw new Error(capsule.endpoint.issue.message)
  const endpoint = new URL(capsule.endpoint.url)
  let address: URL
  if (/^amux:/iu.test(input.url)) {
    const target = parseAmuxObjectLink(input.url)
    if (target.kind !== 'capsule' || target.capsuleId !== input.capsuleId) throw new Error('The requested object is not the original Capsule. Its page and container are kept.')
    address = endpoint
  } else address = new URL(input.url)
  if (address.origin !== endpoint.origin) throw new Error('The requested address is not the original Capsule endpoint.')
  return await ports.browsers.create(input.id, address.href, input.workspaceId, undefined, 'normal', input.viewport, {
    agent: null, capsule, capsuleOrigin: endpoint.origin, ...(input.operationId ? { capsuleOpenOperationIds: [input.operationId] } : {}) })
}

type OpenParams = CapsuleParamsMap['capsule.open']
type BrowserLocation = { browserId: string; regionId: string; tabId: string; workspaceId?: string }
type CapsuleWorkface = { url: string; capsuleId?: string | undefined; capsuleOrigin?: string | undefined; capsuleRemote?: CapsuleRemoteSource | undefined }
export interface CapsulePresentationPorts {
  inspect(capsuleId: string): Promise<CapsuleInspection>
  /** Main's byte carrier location; the result still reports the original Capsule endpoint. */
  presentationUrl?(inspection: CapsuleInspection): string
  graph(): Promise<AgentMuxSpatialGraph | null>
  current(browserId: string): CapsuleWorkface | null
  hasOccurrence(browserId: string, reference: ObjectLinkOccurrence): boolean
  runtimeId?: string
  ensure(browserId: string): Promise<BrowserSnapshot>
  recordOpen(browserId: string, capsuleId: string, operationId: string, objectLink?: string): BrowserSnapshot
  execute(request: AgentMuxControlRequest, signal?: AbortSignal): Promise<AgentMuxControlResult>
  observe(signal?: AbortSignal): Promise<Record<string, unknown>>
  original: NonNullable<AgentMuxRpcServiceOptions['callOriginalCore']>
}

/** The client acquires original Browser identities; it never owns Capsule content or configuration. */
export function capsulePresentation(ports: CapsulePresentationPorts): NonNullable<AgentMuxRpcServiceOptions['capsules']> {
  const open = async (params: OpenParams, context?: CapsuleCallContext): Promise<CapsuleOpenResult> => {
    const source = capsulePlacementOccurrence(params.placement)
    const signal = context?.signal
    const inspection = await ports.inspect(params.capsuleId)
    const unavailable = (reason: string): CapsuleOpenResult => ({ operationId: params.operationId, capsuleId: params.capsuleId,
      endpoint: inspection.endpoint, rendering: { status: 'unavailable', reason } })
    const available = (location: BrowserLocation): CapsuleOpenResult => ({ operationId: params.operationId, capsuleId: params.capsuleId,
      endpoint: inspection.endpoint, rendering: { status: 'available', ...location } })
    signal?.throwIfAborted()
    const control = { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId: params.operationId }
    const tab = source ? await ports.execute({ ...control, requestId: params.operationId + ':source', operation: 'inspect.tab',
      target: { kind: 'tab', tabId: source.tabId } }, signal) : undefined
    const anchor = tab?.operation === 'inspect.tab' ? tab.tab.regions.find(region => region.regionId === source?.regionId) : undefined
    if (source && !anchor) return unavailable('The source Region changed Tabs. Open this link again from its current position.')
    const persisted = source ? undefined : await ports.graph()
    const regions = tab?.operation === 'inspect.tab' ? tab.tab.regions : persisted?.regions ?? []
    const browsers = regions.flatMap(region => region.kind === 'browser' && region.browserId
      ? [{ region, browserId: region.browserId, current: ports.current(region.browserId) }] : [])
    const graph = source && browsers.some(browser => !browser.current) ? await ports.graph() : persisted
    const matches = (page: CapsuleWorkface | null) => page?.capsuleId === params.capsuleId &&
      page.capsuleRemote?.runtimeId === ports.runtimeId && page.capsuleOrigin !== undefined &&
      URL.parse(page.url)?.origin === page.capsuleOrigin
    const candidates = browsers.flatMap<BrowserLocation>(({ region, browserId, current }) => {
      let page: CapsuleWorkface | null = current
      let workspaceId = 'workspaceId' in region ? region.workspaceId : undefined
      if (!page) {
        const resource = graph?.resources['region:' + region.regionId]
        if (!resource || typeof resource !== 'object' || Array.isArray(resource) || resource.capsuleId !== params.capsuleId) return []
        try {
          const saved = browserColdDescriptor(graph ?? null, browserId)
          page = saved
          workspaceId = saved.workspaceId
        } catch { return [] }
      }
      return matches(page) ? [{ browserId, regionId: region.regionId, tabId: region.tabId,
        ...(workspaceId === undefined ? {} : { workspaceId }) }] : []
    })
    const candidate = candidates.find(region => region.regionId === source?.regionId) ?? (candidates.length === 1 ? candidates[0] : undefined)
    const regionLink = (regionId: string) => formatAmuxObjectLink({ kind: 'region', regionId })
    if (!candidate && candidates.length > 1) return unavailable('This Capsule has multiple Browser Regions: ' +
      candidates.map(region => regionLink(region.regionId)).join(', ') + '. Open an exact Region to continue.')
    let location: BrowserLocation
    if (candidate) {
      if (!ports.current(candidate.browserId) && inspection.endpoint.status !== 'available') return unavailable(inspection.endpoint.issue.message)
      const browser = await ports.ensure(candidate.browserId)
      if (browser.id !== candidate.browserId || !matches(ports.current(candidate.browserId)))
        return unavailable('The original Browser document changed while this Capsule was opening. Its current page is retained.')
      ports.recordOpen(candidate.browserId, params.capsuleId, params.operationId)
      location = candidate
    } else {
      if (inspection.endpoint.status !== 'available') return unavailable(inspection.endpoint.issue.message)
      const presentationUrl = ports.presentationUrl?.(inspection) ?? inspection.endpoint.url
      let destination = source && anchor ? { kind: 'split', direction: anchor.bounds.width >= anchor.bounds.height ? 'right' : 'down',
        region: { kind: 'region', regionId: source.regionId, tabId: source.tabId } } : params.placement
      if (destination === undefined) {
        if (context?.caller?.agentSessionId) destination = { kind: 'new-tab', after: { kind: 'self' } }
        else {
          const observed = desktopWorkbenchObservationSchema.parse(await ports.observe(context?.signal))
          const selected = observed.desktop.selection
          const layout = observed.activeWorkspaceId ? observed.layouts[observed.activeWorkspaceId] : undefined
          const tabId = selected.space?.tabId ?? layout?.groups.find(group => group.id === layout.activeGroupId)?.activeTabId
          if (!tabId) return unavailable('Choose a Tab or an exact placement before opening this Capsule. The original page is retained.')
          destination = { kind: 'new-tab', after: { kind: 'tab', tabId } }
        }
      }
      const request = parseAgentMuxControlRequest({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId: params.operationId,
        operation: 'open.browser', url: presentationUrl, capsuleId: params.capsuleId, destination,
        ...(context?.caller?.agentSessionId ? { caller: { hostId: context.caller.hostId, agentSessionId: context.caller.agentSessionId } } : {}) })
      const result = await ports.execute(request, context?.signal)
      if (result.operation !== 'open.browser' || !result.region.browserId) throw new AgentMuxError('The original Browser owner returned another operation.', 'CONTROL_PROTOCOL_ERROR')
      location = { browserId: result.region.browserId, regionId: result.region.regionId, tabId: result.region.tabId,
        ...(result.region.workspaceId ? { workspaceId: result.region.workspaceId } : {}) }
    }
    signal?.throwIfAborted()
    if (source) {
      const occurrence = { ...source, regionId: location.regionId }
      // Only this observation is bounded; placement is already committed by the
      // original Browser owner. A late mount neither changes focus nor repeats it.
      const deadline = performance.now() + 2_000
      do {
        if (ports.hasOccurrence(location.browserId, occurrence) && matches(ports.current(location.browserId))) return available(location)
        await delay(30, undefined, { signal })
      } while (performance.now() < deadline)
      return unavailable(`Browser ${location.browserId} is in the original Tab ${location.tabId}. Its visibility is unconfirmed; use ${regionLink(location.regionId)} to find it.`)
    }
    const result = await ports.execute({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId: params.operationId + ':show',
      operation: 'focus', target: { kind: 'space', regionId: location.regionId, tabId: location.tabId }, inputPolicy: 'preserve' }, context?.signal)
    if (result.operation !== 'focus' || !['applied', 'unchanged'].includes(result.navigation.state) ||
      result.presentation.provenance !== 'observed' || result.presentation.tabId !== location.tabId ||
      result.presentation.regionId !== location.regionId || result.presentation.blockers.length !== 0 ||
      !['main-visible', 'floating', 'window'].includes(result.presentation.state))
      return unavailable('The original Browser exists, but its presentation is unconfirmed. Inspect the original open operation and Region; no creation was repeated.')
    return available(location)
  }
  return { call: async (method, params, context, originalContext) => {
    if (method === 'capsule.open') return await open(params as OpenParams, context) as never
    const origin: AgentMuxRpcCallContext = originalContext ?? { transport: 'unix', ...(context?.principal ? { principal: context.principal } : {}) }
    if (context?.caller && !originalContext?.caller) throw new AgentMuxError('The original Agent transport binding is missing. No authority was inferred from its Session ID.', 'CONTROL_PERMISSION_DENIED')
    return await ports.original('local', method, params as never, origin) as never
  } }
}

/** A saved external address retains its isolated container and never regains the Capsule bridge. */
export function resolveCapsuleColdDocument(saved: ReturnType<typeof browserColdDescriptor>, inspection: CapsuleInspection) {
  if (saved.capsuleId !== inspection.record.capsuleId) throw new AgentMuxError('The saved Capsule identity changed.', 'CONTROL_PROTOCOL_ERROR')
  if (inspection.endpoint.status !== 'available') throw new AgentMuxError(inspection.endpoint.issue.message, 'CONTROL_UNAVAILABLE')
  const original = new URL(saved.url)
  const url = original.origin === saved.capsuleOrigin
    ? new URL(original.pathname + original.search + original.hash, inspection.endpoint.url).href : saved.url
  return { ...saved, url, capsule: inspection }
}
