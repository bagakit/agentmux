import type { AgentPromptInputKey } from '@agentmux/conversation/records'
import type { AgentInputDispatchLink } from './agent-input-wait.js'

// Transport DTOs are untagged on the wire. Once resolved, the two roles are
// mutually exclusive even for a first attempt where the key values are equal.
declare const role: unique symbol
export type OriginalInputKey = AgentPromptInputKey & { readonly [role]?: 'original' }
export type DeliveryInputKey = AgentPromptInputKey & { readonly [role]?: 'delivery' }
export type AgentInputIdentity = Readonly<{ original: OriginalInputKey; delivery: DeliveryInputKey }>

/** Resolve only at producer intake or after the store has validated the dispatch
 * against this exact delivery. This projection never authorizes dispatch. */
export function agentInputIdentity(delivery: AgentPromptInputKey, dispatch?: Pick<AgentInputDispatchLink, 'ref'>): AgentInputIdentity {
  return { original: dispatch?.ref.key ?? delivery, delivery }
}

export { sameInputKey as sameAgentInputKey } from '@agentmux/message-engine'
