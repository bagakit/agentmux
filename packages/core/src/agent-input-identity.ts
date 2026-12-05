import { agentPromptLogicalInputId, type AgentPromptInputKey } from '@agentmux/conversation/records'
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

/** Attempt IDs address transport operations. They cannot replace the logical ID in an ownership check. */
export function sameAgentInputKey(a: AgentPromptInputKey | undefined, b: AgentPromptInputKey): boolean {
  return a?.kind === b.kind && a.agentSessionId === b.agentSessionId && a.expectedRun.runId === b.expectedRun.runId &&
    a.attemptId === b.attemptId && agentPromptLogicalInputId(a) === agentPromptLogicalInputId(b)
}
