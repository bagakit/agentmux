import { prepareAgentDeriveInputs, type AgentDeriveSource } from '@agentmux/core/agent-derived-actions'
import type { AgentMuxFocusContextReference, AgentMuxFocusTaskReference } from '@agentmux/core/focus-control'
import type { AppState } from '../store'
import { confirmDeriveInputs, deriveRuntimeId, matchesDeriveRuntime } from './derive-source-identity'
import { focusContextIdentityKey } from './focus-context-identity'
import type { SelectedFocusAgent } from './focus-selection'
import { uniqueSessionPresentation } from './session-presentation'

export type DiscussionMember = AgentMuxFocusContextReference & Partial<SelectedFocusAgent>

function localAgent(state: AppState, { hostId, contextId }: AgentMuxFocusContextReference) {
  const session = uniqueSessionPresentation(state.sessions, contextId)
  if (session?.kind === 'agent' && session.hostId === hostId && session.control.hostId === hostId) return session
}

/** A Focus address grants a read within the original scope. A confirmed Agent identifies its author. */
export function discussionInputs(state: AppState, reference: AgentMuxFocusTaskReference, witnessed: readonly DiscussionMember[]) {
  if (reference.selection.kind !== 'members') return
  const selected = new Map(witnessed.map(agent => [focusContextIdentityKey(agent.hostId, agent.contextId), agent]))
  const members = reference.selection.references
  const known = members.flatMap(ref => {
    const { hostId, contextId } = ref
    const prior = selected.get(focusContextIdentityKey(hostId, contextId))
    const mounted = prior?.source
    const local = mounted ? undefined : localAgent(state, ref)
    const agentSessionId = prior?.sid ?? local?.control.agentSessionId
    if (!agentSessionId) return []
    const runtimeId = mounted ? mounted.runtimeId ?? undefined : prior?.runtimeId ?? deriveRuntimeId(state, hostId)
    const source: AgentDeriveSource = { hostId, agentSessionId, runtimeId }
    return [{ kind: 'reference' as const, id: 'conversation', revision: 'conversation', source, ref, local: !mounted }]
  })
  const prepared = prepareAgentDeriveInputs(known)
  const { items, sources } = prepared
  // Keep unconfirmed context-only reads. Do not invent an Agent SID from a presentation ID.
  const dropped = new Set(known.map(item => item.ref))
  for (const item of items) dropped.delete(item.ref)
  const references = members.filter(ref => !dropped.has(ref))
  const task = { scope: reference.scope, selection: { kind: 'members' as const, references } }
  const only = references.length === 1 && items.length === 1 ? items[0] : undefined
  const current = (next: AppState) => items.every(({ ref, source, local }) => !local ||
    localAgent(next, ref)?.control.agentSessionId === source.agentSessionId && matchesDeriveRuntime(next, source))
  const session = only?.local && current(state) ? localAgent(state, only.ref) : undefined
  const single = session && { session, name: state.agentNames[session.id] ?? session.label }
  function packet(next: AppState) {
    if (!current(next)) throw new Error('The original Agent changed. Reopen Derive to review the selection. Your instruction is kept.')
    confirmDeriveInputs(next, prepared, item => !item.local)
    return task
  }
  return { sources, single, packet, count: references.length }
}
