import type { AgentMuxAgentSessionStore } from '../agent-session-store.js'
import type { AgentMuxContinuityOperation, AgentMuxContinuityPendingReason } from './continuity-contract.js'

const policyReasons = ['active-manual', 'idle-unknown', 'not-active', 'idle-window-expired', 'resume-disabled'] as const satisfies readonly AgentMuxContinuityPendingReason[]
type PolicyPauseReason = typeof policyReasons[number]
export type ArchivedStartupObservation = AgentMuxContinuityOperation & { kind: 'pending'; reason: PolicyPauseReason }

export function policyPauseReason(reason: string): reason is PolicyPauseReason {
  return (policyReasons as readonly string[]).includes(reason)
}

/** The operation namespace spans current Session metadata and the original history. */
export async function readContinuityRequest(store: AgentMuxAgentSessionStore, input: { agentSessionId: string; operationId: string }) {
  const { agentSessionId, operationId } = input
  const original = store.readMetadataForContinuity
    ? await store.readMetadataForContinuity(agentSessionId, operationId)
    : { session: await store.readMetadata(agentSessionId), archivedObservation: null }
  return { ...original, operation: original.session?.continuityOperations?.[operationId] ?? original.archivedObservation }
}
