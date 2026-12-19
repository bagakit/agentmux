import type { AgentMuxAgentSession } from '@agentmux/core'
import { agentTaskCompletionTime, agentTaskStateTime, isKnownAgentTime } from '@agentmux/core/agent-time'
import type { AgentSessionNameMetadata, SessionHistoryReference } from '../../../shared/contracts'

export type SessionNameMetadata = Readonly<Record<string, AgentSessionNameMetadata>>
export const sessionNameMetadataKey = (hostId: string, agentSessionId: string) => JSON.stringify([hostId, agentSessionId])

export type TaskTimes = { lastActivityAt: number | null; lastCompletedAt: number | null }
type TimeEvidence = { lastActivityAt: number | null; lastCompletedAt?: number | null | undefined }
type Retained = Pick<AgentMuxAgentSession, 'retainedTaskActivityAt' | 'retainedTaskCompletedAt'>

export function mergeTaskTimes(first: TimeEvidence, second?: TimeEvidence): TaskTimes {
  const lastCompletedAt = Math.max(first.lastCompletedAt ?? 0, second?.lastCompletedAt ?? 0) || null
  return { lastActivityAt: Math.max(first.lastActivityAt ?? 0, second?.lastActivityAt ?? 0, lastCompletedAt ?? 0) || null, lastCompletedAt }
}

function retainedTimes(entry: Retained, now: number): TaskTimes {
  return {
    lastActivityAt: isKnownAgentTime(entry.retainedTaskActivityAt, now) ? entry.retainedTaskActivityAt : null,
    lastCompletedAt: isKnownAgentTime(entry.retainedTaskCompletedAt, now) ? entry.retainedTaskCompletedAt : null
  }
}

export function sessionTaskTimes(session: Retained & Pick<AgentMuxAgentSession, 'semanticStatus'>, now: number) {
  return mergeTaskTimes(retainedTimes(session, now), {
    lastActivityAt: agentTaskStateTime(session.semanticStatus, now) ?? null,
    lastCompletedAt: agentTaskCompletionTime(session.semanticStatus, now)
  })
}

export function originalSessionNameMetadata(metadata: SessionNameMetadata | undefined, reference: SessionHistoryReference): AgentSessionNameMetadata | undefined {
  return metadata?.[sessionNameMetadataKey(reference.hostId, reference.agentSessionId)]
}

/** The presentation ID is not a historical source. Match the original Host and Session again at consumption. */
export function originalTaskTimes(metadata: SessionNameMetadata | undefined, reference: SessionHistoryReference, now: number) {
  const entry = originalSessionNameMetadata(metadata, reference)
  if (!entry || entry.hostId !== reference.hostId || entry.agentSessionId !== reference.agentSessionId) return
  return { promptTitle: entry.promptTitle, ...mergeTaskTimes(retainedTimes(entry, now)) }
}

export function retainedTaskTime(metadata: SessionNameMetadata | undefined, reference: SessionHistoryReference, now: number) {
  return originalTaskTimes(metadata, reference, now)?.lastActivityAt ?? undefined
}

/** Snapshot-only reading facts. Reuse unchanged entries so unrelated names do not rerender a Tab. */
export function sessionNameMetadataRecord(incoming: readonly AgentSessionNameMetadata[], previous: SessionNameMetadata = {}, hostId?: string): SessionNameMetadata {
  const retained = hostId === undefined ? [] : Object.entries(previous).filter(([, value]) => value.hostId !== hostId)
  const entries = incoming.filter(value => hostId === undefined || value.hostId === hostId).map(value => {
    const key = sessionNameMetadataKey(value.hostId, value.agentSessionId), old = previous[key]
    return [key, old && JSON.stringify(old) === JSON.stringify(value) ? old : value] as const
  })
  return retained.length + entries.length === Object.keys(previous).length && entries.every(([key, value]) => previous[key] === value)
    ? previous : Object.fromEntries([...retained, ...entries])
}

/** Display placement cannot establish execution identity; absent or conflicting Hosts stay unknown. */
export function sessionNameMetadataFor(metadata: SessionNameMetadata, agentSessionId: string, hosts: readonly (string | null | undefined)[]): AgentSessionNameMetadata | undefined {
  const known = new Set(hosts.filter((host): host is string => Boolean(host)))
  const host = known.size === 1 ? [...known][0] : undefined
  return host ? metadata[sessionNameMetadataKey(host, agentSessionId)] : undefined
}

/** A Tab may repeat an ID at different execution Hosts. Only unambiguous references share a name. */
export function sessionNamesForReferences(metadata: SessionNameMetadata, references: readonly {
  agentSessionId: string; presentationId?: string; hosts: readonly (string | null | undefined)[]
}[]): Record<string, AgentSessionNameMetadata> {
  const resolved = new Map<string, AgentSessionNameMetadata | undefined>()
  for (const reference of references) {
    const id = reference.presentationId ?? reference.agentSessionId
    const name = sessionNameMetadataFor(metadata, reference.agentSessionId, reference.hosts)
    resolved.set(id, resolved.has(id) && resolved.get(id) !== name ? undefined : name)
  }
  return Object.fromEntries([...resolved].flatMap(([id, name]) => name ? [[id, name]] : []))
}
