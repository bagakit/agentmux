import { agentInputIdentity, type OriginalInputKey } from './agent-input-identity.js'
import { dequal } from 'dequal'
import { agentNativeTurnEnd, sameNativeHandle } from './agent-session-identity.js'
import { nativeInputCorrelationKey, nativeInputSourceId } from './native-input-correlation.js'
import type { AgentMuxStoredAgentSession, AgentPromptNativeResult, AgentPromptSubmissionRecord, AgentSessionHistoryItem, AgentSessionHistorySource } from './types.js'

export function finalPromptNativeResult(result: AgentPromptNativeResult | undefined): boolean {
  return result?.state === 'completed' || result?.state === 'failed' || result?.state === 'interrupted'
}

type QueueCandidate = { item: AgentSessionHistoryItem; original: OriginalInputKey }
type QueueCut = {
  inputs: ReadonlyMap<string, QueueCandidate | null>
  ends: ReadonlyMap<string, AgentSessionHistoryItem | null>
}

/** Join only by the unique physical ID in one complete normalized page. The
 * public text projection may carry a MID instead of the delivery correlation.
 * Count every raw occurrence, including duplicates that failed adoption. */
export function queuedPromptNativeCut(raw: readonly AgentSessionHistoryItem[], qualified: readonly AgentSessionHistoryItem[]): QueueCut {
  const adopted = new Map<string, OriginalInputKey>()
  for (const item of qualified) {
    const original = item.conversation?.adoptedInput?.key
    if (original) adopted.set(item.id, original)
  }
  const inputs = new Map<string, QueueCandidate | null>(), ends = new Map<string, AgentSessionHistoryItem | null>()
  for (const item of raw) {
    const correlation = item.conversation?.nativeInput?.clientCorrelation
    if (correlation) {
      const original = adopted.get(item.id)
      inputs.set(correlation, original && !inputs.has(correlation) ? { item, original } : null)
    }
    if (item.turnId && item.turnOutcome) ends.set(item.turnId, ends.has(item.turnId) ? null : item)
  }
  return { inputs, ends }
}

/** A partial page cannot establish adoption uniqueness. */
export function queuedPromptNativeResult(record: AgentPromptSubmissionRecord, source: AgentSessionHistorySource,
  cut: QueueCut): AgentPromptNativeResult | undefined {
  const claim = record.admission, key = claim?.inputKey
  if (claim?.transport !== 'native' || claim.native.outcome !== 'admitted' || !claim.acknowledged || !key ||
      claim.native.plan.operation !== 'queue-idle' || !claim.native.queuedSubmissionId) return
  const plan = claim.native.plan
  if (!plan.clientCorrelation || !dequal(nativeInputCorrelationKey(plan.clientCorrelation), key) ||
      !dequal(claim.intent?.plan, plan) || plan.sourceId !== nativeInputSourceId(source) || plan.threadId !== source.nativeSessionId) return
  const candidate = cut.inputs.get(plan.clientCorrelation)
  if (!candidate || !dequal(candidate.original, agentInputIdentity(key, claim.inputDispatch).original)) return
  const input = candidate.item, native = input.conversation?.nativeInput
  if (input.kind !== 'user-message' || !native?.turnId || native.turnId !== input.turnId ||
      native.userMessageRecordId !== undefined || native.queuedSubmissionId !== undefined || !dequal(native.source, source) ||
      input.contentParts.length !== 1 || input.contentParts[0]?.kind !== 'text' || input.contentParts[0].text !== claim.intent?.prompt) return
  const end = cut.ends.get(native.turnId), outcome = end?.turnOutcome
  if (!end || !outcome) return
  return { state: outcome.status, run: { ...record.run }, promptSubmissionId: claim.submissionId!, sourceId: plan.sourceId,
    nativeSessionId: source.nativeSessionId, nativeTurnId: native.turnId, recordId: end.id, observedAt: Date.now(),
    ...(end.completedAt === undefined && end.startedAt === undefined ? {} : { nativeObservedAt: end.completedAt ?? end.startedAt! }),
    correlation: { kind: 'native-adoption', clientCorrelation: plan.clientCorrelation,
      queuedSubmissionId: claim.native.queuedSubmissionId, nativeRecordId: input.id } }
}

/** Only a turn named by this ACK can be looked up in Session metadata. */
export function nativeAckTurnId(record: AgentPromptSubmissionRecord): string | undefined {
  const claim = record.admission
  return claim?.transport === 'native' && claim.native.outcome === 'admitted' && claim.acknowledged
    ? claim.native.turnId : undefined
}

/** Original native ACK only. Latest activity, Hook admission and semanticIdle are not input consumption. */
export function promptNativeResult(record: AgentPromptSubmissionRecord, session: AgentMuxStoredAgentSession): AgentPromptNativeResult {
  const claim = record.admission, key = claim?.inputKey
  if (!claim?.intent || !key) return { state: 'unknown', reason: 'not-recorded' }
  if (claim.transport !== 'native') return { state: 'unsupported', reason: 'uncorrelated-carrier' }
  const plan = claim.native.plan, source = session.nativeHandle, turnId = nativeAckTurnId(record)
  if (!turnId || !plan.clientCorrelation ||
      !dequal(nativeInputCorrelationKey(plan.clientCorrelation), key) || !dequal(claim.intent.plan, plan) ||
      !record.nativeSource || !sameNativeHandle(record.nativeSource.nativeHandle, source) || record.nativeSource.actorId !== plan.actorId ||
      session.nativeActor && session.nativeActor.actorId !== plan.actorId ||
      record.run.runId !== session.run.runId || source?.kind !== 'provider' || plan.threadId !== source.sessionId ||
      plan.sourceId !== nativeInputSourceId({ providerId: session.providerId, nativeSessionId: source.sessionId }))
    return { state: 'unknown', reason: 'native-input-unconfirmed' }
  const end = agentNativeTurnEnd(session, turnId)
  if (!end?.endReason || !['completed', 'failed', 'interrupted'].includes(end.endReason))
    return { state: 'unknown', reason: 'native-outcome-unconfirmed' }
  return { state: end.endReason as 'completed' | 'failed' | 'interrupted', run: { ...record.run }, promptSubmissionId: claim.submissionId!,
    sourceId: plan.sourceId, nativeSessionId: source.sessionId, nativeTurnId: turnId,
    recordId: end.recordId, observedAt: end.observedAt,
    ...(end.nativeObservedAt === undefined ? {} : { nativeObservedAt: end.nativeObservedAt }),
    ...(end.sequence === undefined ? {} : { sequence: end.sequence }),
    correlation: { kind: 'native-ack', clientCorrelation: plan.clientCorrelation } }
}
