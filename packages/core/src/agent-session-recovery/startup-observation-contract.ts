import type { AgentMuxStoredAgentSession } from '../types.js'
import type { AgentMuxAgentSessionStore } from '../agent-session-store.js'
import type { AgentMuxContinuityOperation, AgentMuxContinuityPendingReason } from './continuity-contract.js'

const policyReasons = ['active-manual', 'idle-unknown', 'not-active', 'idle-window-expired', 'resume-disabled'] as const satisfies readonly AgentMuxContinuityPendingReason[]
type PolicyPauseReason = typeof policyReasons[number]
export type ArchivedStartupObservation = AgentMuxContinuityOperation & (
  | { kind: 'pending'; reason: PolicyPauseReason }
  | { kind: 'reattachable'; reason: 'reattachable' }
)

function policyPauseReason(reason: string): reason is PolicyPauseReason {
  return (policyReasons as readonly string[]).includes(reason)
}

/** The operation namespace spans current Session metadata and the original history. */
export async function readContinuityRequest(store: Pick<AgentMuxAgentSessionStore, 'readMetadata' | 'readMetadataForContinuity'>,
  input: { agentSessionId: string; operationId: string }) {
  const { agentSessionId, operationId } = input
  const original = store.readMetadataForContinuity
    ? await store.readMetadataForContinuity(agentSessionId, operationId)
    : { session: await store.readMetadata(agentSessionId), archivedObservation: null }
  return { ...original, operation: original.session?.continuityOperations?.[operationId] ?? original.archivedObservation }
}

const receiptFields = new Set(['operationId', 'agentSessionId', 'trigger', 'policy', 'previousRun', 'nativeTarget',
  'admittedAt', 'observedAt', 'rechecks', 'kind', 'reason', 'evidence', 'supervision', 'inputEpoch'])
const supervisionFields = new Set(['phase', 'activeAttemptOperationId', 'attemptCount', 'attemptLimit', 'observedAt', 'reason'])

export function isStartupObservation(operation: AgentMuxContinuityOperation): operation is ArchivedStartupObservation {
  if (operation.trigger !== 'startup') return false
  const supervision = operation.supervision
  const observed = operation.kind === 'reattachable' && operation.reason === 'reattachable' &&
    operation.evidence.kind === 'run-running' && !supervision && operation.rechecks === 0
  const paused = operation.kind === 'pending' && policyPauseReason(operation.reason) &&
    ['run-ended', 'run-missing'].includes(operation.evidence.kind) &&
    supervision?.phase === 'paused' && supervision.attemptCount === 0 &&
    supervision.activeAttemptOperationId === operation.operationId && supervision.reason === operation.reason &&
    Object.keys(supervision).every(field => supervisionFields.has(field))
  return (observed || paused) && Object.keys(operation).every(field => receiptFields.has(field))
}

export function isPriorRunObservation(session: AgentMuxStoredAgentSession, operation: AgentMuxContinuityOperation):
  operation is ArchivedStartupObservation & { kind: 'reattachable' } {
  return operation.kind === 'reattachable' && operation.previousRun.runId !== session.run.runId && isStartupObservation(operation)
}

/** An explicit retired binding and the absence of dependents are both required. */
export function retiredStartupObservations(session: AgentMuxStoredAgentSession): Set<string> {
  const operations = session.continuityOperations
  const candidates = new Set<string>()
  if (!operations || !session.retiredRuns.length) return candidates
  let retired: Set<string> | undefined
  for (const id in operations) {
    const op = operations[id]!
    if (id === session.continuity?.operationId || !isPriorRunObservation(session, op)) continue
    retired ??= new Set(session.retiredRuns.map(run => run.runId))
    if (retired.has(op.previousRun.runId)) candidates.add(id)
  }
  if (candidates.size) for (const id of referencedOperations(session)) candidates.delete(id)
  return candidates
}

export function referencedOperations(session: AgentMuxStoredAgentSession) {
  const references = new Set<string>()
  const add = (op: AgentMuxContinuityOperation) => {
    if (op.intentOperationId) references.add(op.intentOperationId)
    if (op.resumedInterruption) references.add(op.resumedInterruption.rootOperationId)
    if (op.resolution) {
      references.add(op.resolution.operationId)
      references.add(op.resolution.originalOperationId)
      if (op.resolution.continuedBy) references.add(op.resolution.continuedBy.operationId)
    }
    if (op.supervision && op.supervision.activeAttemptOperationId !== op.operationId) references.add(op.supervision.activeAttemptOperationId)
  }
  if (session.continuity) add(session.continuity)
  for (const op of Object.values(session.continuityOperations ?? {})) add(op)
  return references
}
