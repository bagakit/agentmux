import { builtInAgentProviderLabel } from '@agentmux/core/provider-id'
import type { AgentMuxSpatialGraph } from '@agentmux/core/spatial-graph'
import type { AppState } from '../store'
import { agentSessionPresentationIndex } from '../lib/session-presentation'
import { agentDisplayName } from '../lib/workbench-tabs'
import { spatialDraftKeys } from '../lib/local-retained-inputs'
import type { InputHistoryRecord } from './input-history-feed'

export function inputHistoryMotes(graph: AgentMuxSpatialGraph | null) {
  const names = new Map(graph?.spaces.filter(space => space.kind === 'mote').map(space => [space.spaceId, space.name]))
  const zoneMotes = new Map<string, string | null>()
  for (const { zoneId, spaceId } of graph?.bindings ?? []) {
    if (names.has(spaceId)) zoneMotes.set(zoneId, zoneMotes.has(zoneId) ? null : spaceId)
  }
  const tabZones = new Map(graph?.tabs.map(tab => [tab.tabId, tab.zoneId]))
  const drafts = new Map<string, string | null>()
  if (graph) for (const region of graph.regions) {
    const zone = tabZones.get(region.tabId)
    const mote = zone ? zoneMotes.get(zone) ?? null : null
    for (const key of spatialDraftKeys(graph, region))
      drafts.set(key, drafts.has(key) && drafts.get(key) !== mote ? null : mote)
  }
  return { names, drafts }
}

type ContextState = Pick<AppState, 'sessions' | 'agentNames'>
const shortId = (id: string) => id.length > 14 ? id.slice(0, 8) + '…' + id.slice(-4) : id

export function inputHistoryContext(record: InputHistoryRecord, state: ContextState,
  motes: ReturnType<typeof inputHistoryMotes>, localHostId: string | undefined) {
  const route = record.route
  const sourceHostId = record.sourceHostId ?? route?.hostId
  const local = Boolean(localHostId && sourceHostId === localHostId && route?.hostId === localHostId)
  const agents = route ? agentSessionPresentationIndex(state.sessions).forAgent(route.hostId, route.agentSessionId) : []
  const agent = agents.find(session => session.id === record.draftKey && session.hostId === route?.hostId) ??
    agents.find(session => session.hostId === route?.hostId)
  const provider = record.providerId ?? agent?.providerId
  const providerName = provider ? builtInAgentProviderLabel(provider) : undefined
  const userName = route && local ? state.agentNames[agent?.id ?? route.agentSessionId] : undefined
  const agentName = route ? agentDisplayName({
    userName,
    fallbackLabel: agent?.label || `Agent ${shortId(route.agentSessionId)}`,
    providerLabel: providerName ?? 'Agent',
  }) : 'Agent unknown'
  const moteId = record.moteSource?.spaceId ?? (record.draftKey ? motes.drafts.get(record.draftKey) : undefined) ?? undefined
  const moteName = moteId ? ((local || record.draftKey) && motes.names.get(moteId)) || `Mote ${shortId(moteId)}` : 'Mote unknown'
  return { agentName, providerName, moteName, moteId }
}
