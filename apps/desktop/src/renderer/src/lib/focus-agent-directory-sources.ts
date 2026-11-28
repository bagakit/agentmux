import { agentTaskStateTime } from '@agentmux/core/agent-time'
import { spaceMountKey } from '../../../shared/space-mount'
import type { AppState } from '../store'
import { focusSourceContextId, focusSourceHistoryNames, focusSourceHostId, focusSourceMembers, focusSourceReadingKey, focusSourceWorkspace } from './focus-source-model'
import { acceptsMountedSnapshot, memberSpaceInputTarget } from './space-mount-view'
import type { FocusAgentDirectoryEntry } from './focus-agent-directory'

type SourceAgent = Pick<FocusAgentDirectoryEntry, 'runtimeId' | 'hostId' | 'agentSessionId' | 'presentationSessionId' |
  'name' | 'hostLabel' | 'projectName' | 'workspacePath' | 'providerId' | 'lastActivityAt' | 'recap'>

/** Resolve runtime aliases from already accepted sources without reading member content. */
export function focusAgentSourceRoutes(state: AppState) {
  const runtimeByHost = new Map<string, string>(), conflictingRoutes = new Set<string>()
  for (const host of state.config?.hosts ?? []) {
    if (host.kind === 'ssh' && host.runtimeId) runtimeByHost.set(host.id, host.runtimeId)
  }
  for (const [hostId, transport] of Object.entries(state.hostTransports ?? {})) {
    if (!transport?.runtimeId) continue
    const configured = runtimeByHost.get(hostId)
    if (configured && configured !== transport.runtimeId) {
      runtimeByHost.delete(hostId)
      conflictingRoutes.add(hostId)
    } else runtimeByHost.set(hostId, transport.runtimeId)
  }

  const observations = Object.entries(state.mountedSpaceObservations).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  const snapshots = observations.flatMap(([key, observation]) => {
    const snapshot = observation.snapshot
    if (!snapshot || spaceMountKey(snapshot.reference) !== key || !snapshot.scope.space) return []
    let target
    try { target = memberSpaceInputTarget(state.mountedSpaceInputs, key) } catch { /* Only a readable locator witnesses its route. */ }
    if (!acceptsMountedSnapshot(target ?? snapshot, snapshot)) return []
    return [{ key, snapshot, route: target?.hostId, current: !observation.error && !observation.reading }]
  })
  // Multiple retained Spaces may have been observed through the same route across a replacement.
  const observedRoutes = new Map<string, Set<string>>()
  for (const { route, snapshot, current } of snapshots) {
    if (!route || !current || conflictingRoutes.has(route) || runtimeByHost.has(route)) continue
    const runtimes = observedRoutes.get(route) ?? new Set<string>()
    runtimes.add(snapshot.reference.runtimeId)
    observedRoutes.set(route, runtimes)
  }
  for (const [hostId, runtimes] of observedRoutes) {
    if (runtimes.size === 1) runtimeByHost.set(hostId, [...runtimes][0]!)
  }
  return { snapshots, runtimeByHost }
}

/** Only read snapshots already accepted by the Desktop. The directory never opens a Source or member. */
export function focusAgentDirectorySources(state: AppState) {
  const { snapshots, runtimeByHost } = focusAgentSourceRoutes(state)
  const members = new Map<string, SourceAgent>()
  const names = focusSourceHistoryNames(state.agentFocus.execution.history)
  for (const { snapshot, key } of snapshots) {
    for (const { member, sid, observed, runtimeId, identity } of focusSourceMembers(snapshot, state.mountedSpaceSessions[key])) {
      const workspace = focusSourceWorkspace(snapshot, member, snapshot, state.config, runtimeByHost)
      const session = observed?.session
      const reading = runtimeId ? state.focusSourceDirectoryReadings.get(key)?.get(focusSourceReadingKey(snapshot, member, runtimeId)) : undefined
      const lastActivityAt = Math.max(reading?.lastActivityAt ?? 0, agentTaskStateTime(session?.semanticStatus) ?? 0) || null
      const prior = members.get(identity)
      if (prior) {
        // All occurrences have this exact Runtime and SID. A second Space may have a newer observation.
        if (lastActivityAt !== null && lastActivityAt > (prior.lastActivityAt ?? 0)) prior.lastActivityAt = lastActivityAt
        prior.providerId ??= session?.providerId
        if (reading) { prior.name = reading.name; prior.recap = reading.recap }
        continue
      }
      const hostId = focusSourceHostId(runtimeId ?? identity)
      const workspacePath = session?.workspacePath ?? member.region.execution?.cwd ?? ''
      members.set(identity, { hostId, runtimeId: runtimeId ?? null, agentSessionId: sid,
        presentationSessionId: runtimeId ? focusSourceContextId(runtimeId, sid) : identity,
        name: reading?.name ?? names.get(identity) ?? `Agent · ${sid}`, hostLabel: runtimeId ?? 'Execution Host unconfirmed',
        projectName: workspace?.name ?? snapshot.scope.space?.name ?? '', workspacePath, providerId: session?.providerId, lastActivityAt, recap: reading?.recap ?? null })
    }
  }
  const routeByRuntime = new Map<string, string | null>()
  for (const [hostId, runtimeId] of runtimeByHost) {
    routeByRuntime.set(runtimeId, routeByRuntime.has(runtimeId) ? null : hostId)
  }
  return { members, runtimeByHost, routeByRuntime }
}
