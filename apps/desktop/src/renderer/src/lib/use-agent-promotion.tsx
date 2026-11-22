import { useState } from 'react'
import type { AgentMuxSpatialGraph } from '@agentmux/core/spatial-graph'
import type { SessionSnapshot } from '../../../shared/contracts'
import type { WorkbenchProjectionSelection } from './workbench-projection'
import { focusAgentMenuLocation, requireFocusAgentMenuLocation } from './focus-agent-menu-location'
import { agentMenuRunMatches, agentMenuSession } from './agent-menu-target'
import type { TakeoverSource } from './session-takeover'
import { SessionTakeoverSurface } from '../components/SessionTakeoverSurface'
import { currentCoreSpatialGraph, useAppStore } from '../store'
import { desktopAgentExecutionFromSpatial, desktopAgentPresentationFromSpatial } from './desktop-agent-presentation'

type AgentSession = Extract<SessionSnapshot, { kind: 'agent' }>
type SpatialRegion = AgentMuxSpatialGraph['regions'][number]
const moteRegionsByGraph = new WeakMap<AgentMuxSpatialGraph, Map<string, SpatialRegion[]>>()

/** Use original Session facts. Display placement and Handson links do not confer membership. */
function belongsToMote(session: AgentSession): boolean {
  if (session.creation?.takeover?.destination.organization?.kind === 'mote') return true
  const graph = currentCoreSpatialGraph()
  if (!graph) return false
  let bySession = moteRegionsByGraph.get(graph)
  if (!bySession) {
    bySession = new Map()
    const motes = new Set(graph.spaces.filter(space => space.kind === 'mote' && space.topicId && !space.issue).map(space => space.spaceId))
    const zones = new Set(graph.bindings.filter(binding => motes.has(binding.spaceId)).map(binding => binding.zoneId))
    const tabs = new Map(graph.tabs.filter(tab => tab.zoneId && zones.has(tab.zoneId)).map(tab => [tab.tabId, new Set(tab.regionIds)]))
    for (const region of graph.regions) {
      if (region.kind !== 'agent' || !region.agentSessionId || !tabs.get(region.tabId)?.has(region.regionId)) continue
      const regions = bySession.get(region.agentSessionId) ?? []
      regions.push(region)
      bySession.set(region.agentSessionId, regions)
    }
    moteRegionsByGraph.set(graph, bySession)
  }
  return bySession.get(session.control.agentSessionId)?.some(region => {
    const original = desktopAgentPresentationFromSpatial(graph, region)
    return original ? original.sessionId === session.id && original.hostId === session.control.hostId
      : desktopAgentExecutionFromSpatial(region, session) !== null
  }) ?? false
}

/** Promotion selects a Mote in the original Takeover surface; it has no separate creation path. */
export function useAgentPromotion(session: AgentSession | null | undefined,
  title: string, reference?: WorkbenchProjectionSelection, regionId?: string, onOpenHere?: (trigger?: HTMLElement) => void) {
  const [selection, setSelection] = useState<{ source: TakeoverSource; trigger: HTMLElement | null } | null>(null)
  function open(trigger?: HTMLElement) {
    if (!session) return
    try {
      const state = useAppStore.getState(), current = agentMenuSession(state.sessions, session)
      if (!current || !agentMenuRunMatches(current, session.control)) throw new Error('The original Agent or Run changed. Reopen its menu to choose the current work.')
      if (belongsToMote(current)) throw new Error('This Agent already belongs to a Mote. Use Take over to hand off its work.')
      const location = focusAgentMenuLocation(state, session, reference)
      const candidates = location.references.filter(value => !regionId || value.regionId === regionId)
      const exact = reference ?? (candidates.length === 1 ? candidates[0] : undefined)
      if (exact) {
        requireFocusAgentMenuLocation(state, session, exact)
        if (onOpenHere) { onOpenHere(trigger); return }
        if (!state.focusExecutionSession(current.id, exact)) return
        state.requestRegionDerivedAction({ tabId: exact.tabId, regionId: exact.regionId, sessionId: current.id,
          runId: current.control.run.runId, actionId: 'mote-promotion' })
        return
      }
      setSelection({ trigger: trigger ?? null, source: { kind: 'session', agentSessionId: current.control.agentSessionId, presentationSessionId: current.id,
        hostId: current.control.hostId, expectedRun: { ...current.control.run }, cwd: current.workspacePath,
        executorId: current.executorId, label: title, diagnostic: current.status.detail ?? '',
        origin: { sessionId: current.id }, destinationKind: 'club' } })
    } catch (cause) { useAppStore.getState().reportError(cause) }
  }
  const dismiss = () => setSelection(null)
  return { open: session ? open : undefined, dismiss, available: () => Boolean(session && !belongsToMote(session)), feedback: null,
    dialog: selection ? <SessionTakeoverSurface source={selection.source} returnTrigger={selection.trigger} active onClose={dismiss} /> : null }
}
