import type { SessionSnapshot } from '../../../shared/contracts'
import { agentSessionPresentationIndex, uniqueSessionPresentation } from './session-presentation'

/** A membership cut can replace Runtime facts, but cannot replace a lost history mutation. */
export class SessionTimelineGaps {
  private readonly hostsBySession = new Map<string, Set<string>>()

  add(hostId: string, agentSessionId: string): void {
    const hosts = this.hostsBySession.get(agentSessionId)
    if (hosts) hosts.add(hostId)
    else this.hostsBySession.set(agentSessionId, new Set([hostId]))
  }

  /** Unresolved sources stay with this recovery until a later cut can place them. */
  drain(sessions: readonly SessionSnapshot[], presentationIds = new Set<string>()): Set<string> {
    if (!this.hostsBySession.size) return presentationIds
    const index = agentSessionPresentationIndex(sessions)
    for (const [agentSessionId, hosts] of this.hostsBySession) {
      const matches = index.get(agentSessionId)
      if (!matches) continue
      const remaining = new Set(hosts)
      for (const session of matches) {
        if (session.control.agentSessionId === agentSessionId && hosts.has(session.control.hostId) &&
            uniqueSessionPresentation(sessions, session.id) === session) {
          presentationIds.add(session.id)
          remaining.delete(session.control.hostId)
        }
      }
      if (remaining.size) this.hostsBySession.set(agentSessionId, remaining)
      else this.hostsBySession.delete(agentSessionId)
    }
    return presentationIds
  }
}
