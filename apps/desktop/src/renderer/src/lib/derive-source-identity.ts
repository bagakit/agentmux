import { agentRelationKey, prepareAgentDeriveInputs, type AgentDeriveInput, type AgentDeriveSource } from '@agentmux/core/agent-derived-actions'
import type { AppState } from '../store'
import { focusAgentSourceRoutes } from './focus-agent-directory-sources'

// Use the same accepted routes as the Agent directory. No session, member content or timeline scan.
let inputs: readonly unknown[] = []
let routes: ReadonlyMap<string, string>
export function deriveRuntimeRoutes(state: AppState) {
  const next = [state.config?.hosts, state.hostTransports, state.mountedSpaceInputs, state.mountedSpaceObservations]
  if (!inputs.length || !next.every((value, index) => value === inputs[index])) {
    routes = focusAgentSourceRoutes(state).runtimeByHost
    inputs = next
  }
  return routes
}

export function deriveRuntimeId(state: AppState, hostId: string) {
  return deriveRuntimeRoutes(state).get(hostId)
}

/** Once a Runtime was confirmed, the original route must still identify it at delivery. */
export function matchesDeriveRuntime(state: AppState, target: { hostId: string; runtimeId?: string | undefined }) {
  return target.runtimeId === undefined || target.runtimeId === deriveRuntimeId(state, target.hostId)
}

/** Always protect the original Host/SID. A confirmed Runtime also identifies its other routes. */
export function deriveSourceMatcher(sources: readonly AgentDeriveSource[], runtimeByHost?: ReadonlyMap<string, string>) {
  const excluded = new Set<string>()
  for (const source of sources) {
    excluded.add(agentRelationKey(source))
    const runtime = source.runtimeId ?? runtimeByHost?.get(source.hostId)
    if (runtime) excluded.add(agentRelationKey(source, runtime))
  }
  return (hostId: string, agentSessionId: string, runtimeId = runtimeByHost?.get(hostId)) => {
    const target = { hostId, agentSessionId }
    return excluded.has(agentRelationKey(target)) || !!runtimeId && excluded.has(agentRelationKey(target, runtimeId))
  }
}

export function isDeriveSource(state: AppState, sources: readonly AgentDeriveSource[], target: { hostId: string; sessionId: string }) {
  return sources.length > 0 && deriveSourceMatcher(sources, deriveRuntimeRoutes(state))(target.hostId, target.sessionId)
}

/** Resolve late Host observations on the reviewed inputs. Mounted inputs keep their own scoped identity. */
export function confirmDeriveInputs<T extends AgentDeriveInput>(state: AppState,
  prepared: ReturnType<typeof prepareAgentDeriveInputs<T>>, mounted: (item: T) => boolean) {
  const confirmed = prepareAgentDeriveInputs(prepared.items.map(item => {
    if (mounted(item)) return item
    const source = item.source
    const runtimeId = deriveRuntimeId(state, source.hostId)
    if (source.runtimeId && runtimeId !== source.runtimeId) throw new Error('The original Host changed. Check your inputs.')
    return !source.runtimeId && runtimeId ? { ...item, source: { ...source, runtimeId } } : item
  }))
  if (confirmed.itemCount !== prepared.itemCount || confirmed.sourceCount !== prepared.sourceCount)
    throw new Error('Some inputs now identify the same source. Review your selection before sending.')
  return confirmed
}
