import type { RuntimeSnapshot, SessionSnapshot } from '../../../shared/contracts'
import { sessionPresentationById } from './session-presentation'
import { runtimeSnapshotHostUnavailable } from './session-state'

type AgentSession = Extract<SessionSnapshot, { kind: 'agent' }>

export type MembershipHistoryRequests = {
  initial: boolean
  restoredHosts: Map<string, { sequence: number; read: boolean }>
  sources: Map<string, 'requested' | 'read'>
}

export const savedAgentExecutionKey = (hostId: string, agentSessionId: string) => JSON.stringify([hostId, agentSessionId])

export function membershipHistoryBatches(
  requests: MembershipHistoryRequests,
  snapshot: RuntimeSnapshot,
  cut: number,
  previousSessions: readonly SessionSnapshot[],
  sessions: readonly SessionSnapshot[],
  hasUnconfirmedInput: (id: string) => boolean
): AgentSession[][] {
  const before = sessionPresentationById(previousSessions), current = sessionPresentationById(sessions)
  const availability = new Map<string, boolean>()
  const unavailable = (hostId: string): boolean => {
    const cached = availability.get(hostId)
    if (cached !== undefined) return cached
    const result = runtimeSnapshotHostUnavailable(snapshot, hostId)
    availability.set(hostId, result)
    return result
  }
  const restored = new Set<string>()
  for (const [hostId, request] of requests.restoredHosts) {
    if (request.read || request.sequence > cut || unavailable(hostId)) continue
    request.read = true
    restored.add(hostId)
  }
  const batches = new Map<string, AgentSession[]>()
  for (const session of snapshot.sessions) {
    if (session.kind !== 'agent') continue
    const { id, control: { hostId, agentSessionId } } = session
    const active = current.get(id), original = before.get(id)
    if (active?.kind !== 'agent' || active.control.hostId !== hostId || active.control.agentSessionId !== agentSessionId) continue
    const key = savedAgentExecutionKey(hostId, agentSessionId)
    if (original?.kind !== 'agent' || original.control.hostId !== hostId || original.control.agentSessionId !== agentSessionId) {
      requests.sources.set(key, 'requested')
    }
    if ((requests.restoredHosts.get(hostId)?.sequence ?? 0) > cut) continue
    const source = requests.sources.get(key)
    if (!restored.has(hostId) && source !== 'requested' && (source === 'read' || !requests.initial && !hasUnconfirmedInput(id))) continue
    if (unavailable(hostId)) continue
    const batch = batches.get(hostId)
    if (batch) batch.push(session)
    else batches.set(hostId, [session])
  }
  // An earlier item in the same cut must not suppress another eligible presentation.
  for (const batch of batches.values()) for (const { control: { hostId, agentSessionId } } of batch) {
    requests.sources.set(savedAgentExecutionKey(hostId, agentSessionId), 'read')
  }
  return [...batches.values()]
}
