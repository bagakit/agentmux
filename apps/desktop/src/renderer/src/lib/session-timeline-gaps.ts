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

  /** Resolve only after the cut has published its current presentation bindings. */
  drain(sessions: readonly SessionSnapshot[], presentationIds = new Set<string>()): Set<string> {
    if (!this.hostsBySession.size) return presentationIds
    const index = agentSessionPresentationIndex(sessions)
    for (const [agentSessionId, hosts] of this.hostsBySession) {
      for (const session of index.get(agentSessionId) ?? []) {
        if (session.control.agentSessionId === agentSessionId && hosts.has(session.control.hostId) &&
            uniqueSessionPresentation(sessions, session.id) === session) presentationIds.add(session.id)
      }
    }
    this.hostsBySession.clear()
    return presentationIds
  }
}
