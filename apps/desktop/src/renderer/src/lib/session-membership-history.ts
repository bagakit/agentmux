import type { RuntimeSnapshot, SessionHistoryReference, SessionSnapshot } from '../../../shared/contracts'
import { uniqueSessionPresentation } from './session-presentation'
import { runtimeSnapshotHostUnavailable } from './session-state'

type AgentSession = Extract<SessionSnapshot, { kind: 'agent' }>

export type MembershipHistoryRequests = {
  restoredHosts: Map<string, number>
  readSources: Set<string>
}

export const savedAgentExecutionKey = (hostId: string, agentSessionId: string) => JSON.stringify([hostId, agentSessionId])

type TimelineObservationCut = { host: number; gap: number }
type TimelinePresentationDemand = { readers: number; attempted?: TimelineObservationCut; accepted?: TimelineObservationCut; pending?: boolean }
type TimelineSourceDemand = { gap: number; readers: number; presentations: Map<string, TimelinePresentationDemand> }

/** The Renderer retains only its observation interests, never another copy of history. */
export class SessionTimelineDemand {
  private readonly hosts = new Map<string, number>()
  private readonly sources = new Map<string, TimelineSourceDemand>()
  private readonly readingSources = new Map<string, SessionHistoryReference>()
  private readonly readersChanged = new Set<() => void>()

  activeSources(): readonly SessionHistoryReference[] { return [...this.readingSources.values()] }

  subscribeReaders(listener: () => void): () => void {
    this.readersChanged.add(listener)
    return () => { this.readersChanged.delete(listener) }
  }

  private publishReaders(): void { for (const listener of this.readersChanged) listener() }

  private source(reference: SessionHistoryReference): TimelineSourceDemand {
    const key = savedAgentExecutionKey(reference.hostId, reference.agentSessionId)
    let source = this.sources.get(key)
    if (!source) {
      source = { gap: 0, readers: 0, presentations: new Map() }
      this.sources.set(key, source)
    }
    return source
  }

  private presentation(id: string, source: TimelineSourceDemand): TimelinePresentationDemand {
    let demand = source.presentations.get(id)
    if (!demand) {
      demand = { readers: 0 }
      source.presentations.set(id, demand)
    }
    return demand
  }

  hasReaders(id: string, reference: SessionHistoryReference): boolean {
    return Boolean(this.sources.get(savedAgentExecutionKey(reference.hostId, reference.agentSessionId))?.presentations.get(id)?.readers)
  }

  retain(id: string, reference: SessionHistoryReference): () => void {
    const source = this.source(reference), key = savedAgentExecutionKey(reference.hostId, reference.agentSessionId)
    const demand = this.presentation(id, source)
    demand.readers++
    if (++source.readers === 1) {
      this.readingSources.set(key, { hostId: reference.hostId, agentSessionId: reference.agentSessionId })
      this.publishReaders()
    }
    let held = true
    return () => {
      if (!held) return
      held = false
      demand.readers--
      if (--source.readers === 0 && this.sources.get(key) === source && this.readingSources.delete(key)) this.publishReaders()
    }
  }

  invalidateHost(hostId: string): void {
    this.hosts.set(hostId, (this.hosts.get(hostId) ?? 0) + 1)
  }

  invalidateSource(reference: SessionHistoryReference): void {
    this.source(reference).gap++
  }

  needsRead(id: string, reference: SessionHistoryReference, hasHistory: boolean, hasIssue: boolean): boolean {
    const source = this.sources.get(savedAgentExecutionKey(reference.hostId, reference.agentSessionId))
    const demand = source?.presentations.get(id)
    if (!demand?.readers) return false
    const host = this.hosts.get(reference.hostId) ?? 0, gap = source?.gap ?? 0
    if (demand.attempted?.host === host && demand.attempted.gap === gap && (demand.pending || hasIssue)) return false
    return !hasHistory || host > (demand.accepted?.host ?? 0) || gap > (demand.accepted?.gap ?? 0)
  }

  beginRead(id: string, reference: SessionHistoryReference): { accept(): void; close(): void } {
    const source = this.source(reference), demand = this.presentation(id, source)
    const cut = { host: this.hosts.get(reference.hostId) ?? 0, gap: source.gap }
    demand.attempted = cut
    demand.pending = true
    return {
      accept() {
        const accepted = demand.accepted
        demand.accepted = { host: Math.max(cut.host, accepted?.host ?? 0), gap: Math.max(cut.gap, accepted?.gap ?? 0) }
      },
      close() {
        if (demand.attempted === cut) demand.pending = false
      }
    }
  }

  retire(reference: SessionHistoryReference): void {
    const key = savedAgentExecutionKey(reference.hostId, reference.agentSessionId)
    this.sources.delete(key)
    if (this.readingSources.delete(key)) this.publishReaders()
  }

  clearObservations(): void {
    this.hosts.clear()
    this.sources.clear()
    if (this.readingSources.size) {
      this.readingSources.clear()
      this.publishReaders()
    }
  }
}

export function membershipHistoryBatches(
  requests: MembershipHistoryRequests,
  snapshot: RuntimeSnapshot,
  cut: number,
  sessions: readonly SessionSnapshot[],
  needsHistory: (session: AgentSession) => boolean,
  hasUnconfirmedInput: (id: string) => boolean
): AgentSession[][] {
  const availability = new Map<string, boolean>()
  const unavailable = (hostId: string): boolean => {
    const cached = availability.get(hostId)
    if (cached !== undefined) return cached
    const result = runtimeSnapshotHostUnavailable(snapshot, hostId)
    availability.set(hostId, result)
    return result
  }
  const batches = new Map<string, AgentSession[]>()
  for (const session of snapshot.sessions) {
    if (session.kind !== 'agent') continue
    const { id, control: { hostId, agentSessionId } } = session
    const active = uniqueSessionPresentation(sessions, id)
    if (active?.kind !== 'agent' || active.control.hostId !== hostId || active.control.agentSessionId !== agentSessionId) continue
    const key = savedAgentExecutionKey(hostId, agentSessionId)
    if ((requests.restoredHosts.get(hostId) ?? 0) > cut) continue
    if (!needsHistory(session) && (requests.readSources.has(key) || !hasUnconfirmedInput(id))) continue
    if (unavailable(hostId)) continue
    const batch = batches.get(hostId)
    if (batch) batch.push(session)
    else batches.set(hostId, [session])
  }
  // An earlier item in the same cut must not suppress another eligible presentation.
  for (const batch of batches.values()) for (const { control: { hostId, agentSessionId } } of batch) {
    requests.readSources.add(savedAgentExecutionKey(hostId, agentSessionId))
  }
  return [...batches.values()]
}
