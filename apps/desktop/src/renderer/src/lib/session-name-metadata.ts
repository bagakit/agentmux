import { isKnownAgentTime } from '@agentmux/core/agent-time'
import type { AgentSessionNameMetadata, SessionHistoryReference } from '../../../shared/contracts'

export type SessionNameMetadata = Readonly<Record<string, AgentSessionNameMetadata>>
export const sessionNameMetadataKey = (hostId: string, agentSessionId: string) => JSON.stringify([hostId, agentSessionId])

export function originalSessionNameMetadata(metadata: SessionNameMetadata | undefined, reference: SessionHistoryReference): AgentSessionNameMetadata | undefined {
  return metadata?.[sessionNameMetadataKey(reference.hostId, reference.agentSessionId)]
}

/** The presentation ID is not a historical source. Match the original Host and Session again at consumption. */
export function originalTaskTimes(metadata: SessionNameMetadata | undefined, reference: SessionHistoryReference, now: number) {
  const entry = originalSessionNameMetadata(metadata, reference)
  if (!entry || entry.hostId !== reference.hostId || entry.agentSessionId !== reference.agentSessionId) return
  return {
    promptTitle: entry.promptTitle,
    retainedAt: isKnownAgentTime(entry.retainedTaskActivityAt, now) ? entry.retainedTaskActivityAt : undefined,
    completedAt: isKnownAgentTime(entry.retainedTaskCompletedAt, now) ? entry.retainedTaskCompletedAt : undefined
  }
}

export function retainedTaskTime(metadata: SessionNameMetadata | undefined, reference: SessionHistoryReference, now: number) {
  return originalTaskTimes(metadata, reference, now)?.retainedAt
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
