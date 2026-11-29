import type { AgentMuxContinuityOperation, AgentMuxContinuityPendingReason } from './continuity-contract.js'

const policyReasons = ['active-manual', 'idle-unknown', 'not-active', 'idle-window-expired', 'resume-disabled'] as const satisfies readonly AgentMuxContinuityPendingReason[]
type PolicyPauseReason = typeof policyReasons[number]
export type ArchivedStartupObservation = AgentMuxContinuityOperation & { kind: 'pending'; reason: PolicyPauseReason }

export function policyPauseReason(reason: string): reason is PolicyPauseReason {
  return (policyReasons as readonly string[]).includes(reason)
}
