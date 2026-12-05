import type { AgentSessionHistoryDescriptor } from '@agentmux/core'
import { agentProviderLabel } from '@agentmux/client-ui/components/AgentProviderIcon'
import type { FocusContext } from './focus-context'
import { focusContextIdentityKey } from './focus-context-identity'
import { resolveFocusInputTrack, type FocusInputTrack } from './focus-history-timeline'

type RecordSource = FocusContext | AgentSessionHistoryDescriptor

type Archives = {
  available: ReadonlyMap<string, AgentSessionHistoryDescriptor>
  deleted: ReadonlySet<string>
}

// Search and the timeline consume the same immutable catalogue. Absence and
// read failures do not revoke a retained frame, only Core's deleted state does.
const indices = new WeakMap<readonly AgentSessionHistoryDescriptor[], Archives>()
export function focusRecordArchives(sources: readonly AgentSessionHistoryDescriptor[]): Archives {
  const previous = indices.get(sources)
  if (previous) return previous
  const available = new Map<string, AgentSessionHistoryDescriptor>(), deleted = new Set<string>()
  for (const source of sources) {
    const key = focusContextIdentityKey(source.hostId, source.agentSessionId)
    if (source.state === 'deleted') deleted.add(key)
    else available.set(key, source)
  }
  const index = { available, deleted }
  indices.set(sources, index)
  return index
}

function readable({ access }: FocusContext): boolean {
  return !access || !!(access.conversationReference && access.conversationPort)
}

/** A mounted Context owns its presentation address even while its original
 * port is unconfirmed. Only a different address may use a catalogue reader. */
export function focusRecordSources(contexts: readonly FocusContext[], { available: archives, deleted }: Archives, currentSessionId: string | null) {
  const current = new Map<string, FocusContext>()
  let automaticKey: string | undefined
  let ambiguous = false
  let size = archives.size
  for (const context of contexts) {
    if (context.kind !== 'agent') continue
    const key = focusContextIdentityKey(context.hostId, context.id)
    if (current.has(key)) continue
    // Projected Contexts read through another Runtime's port. Their local
    // Host labels cannot be revoked by this catalogue's Session ids.
    if (!context.access && deleted.size) {
      const control = context.control
      if (deleted.has(control ? focusContextIdentityKey(control.hostId, control.agentSessionId) : key)) continue
    }
    current.set(key, context)
    if (context.id === currentSessionId) {
      ambiguous = automaticKey !== undefined
      automaticKey = key
    }
    if (archives.has(key)) size--
    if (readable(context)) size++
  }
  return {
    current, size, ambiguous, automaticKey: ambiguous ? undefined : automaticKey,
    get(key: string) {
      const context = current.get(key)
      if (!context) return archives.get(key)
      return readable(context) ? context : undefined
    },
    *choices(): Generator<[string, RecordSource]> {
      for (const [key, context] of current) if (readable(context)) yield [key, context]
      for (const entry of archives) if (!current.has(entry[0])) yield entry
    }
  }
}

export function describeFocusRecordSource(id: string, source: RecordSource, observations: ReadonlyMap<string, FocusInputTrack>,
  displayPath: (path: string, hostId: string) => string) {
  if ('kind' in source) {
    const sessionId = source.access?.conversationReference?.agentSessionId ?? source.control?.agentSessionId ?? source.id
    return { id, name: source.name, workspaceName: `${source.workspaceName} · ${source.hostId}`,
      details: `Session: ${sessionId}\nCurrent workspace: ${displayPath(source.workspacePath, source.hostId)}` }
  }
  const { hostId, agentSessionId, history } = source
  const identity = resolveFocusInputTrack(observations, source).identity
  const provider = history ? agentProviderLabel(history.providerId) : 'Provider not recorded'
  const shortId = agentSessionId.length <= 12 ? agentSessionId : `${agentSessionId.slice(0, 8)}…${agentSessionId.slice(-4)}`
  return { id, name: identity?.name ?? `${provider} · ${shortId}`,
    workspaceName: `${identity?.project ? `${identity.project.name} (observed Context)` : 'Project not recorded'} · ${source.state === 'retired' ? 'Archived' : 'Stored source'} · ${hostId}`,
    details: `Session: ${agentSessionId}\nObserved Context project: ${identity?.project?.name ?? 'Not recorded or conflicting'}\nMessage-time project: Not recorded\nProvider: ${provider}\nStored source workspace: ${history?.workspacePath ? displayPath(history.workspacePath, hostId) : 'Not recorded'}` }
}
