import { activityEvidenceSupersedes } from '../agent-semantic-state.js'
import { nativeTargetSourceUnconfirmed } from '../agent-native-source.js'
import { isAgentActivityStatusSource } from '../agent-status-freshness.js'
import type { AgentProvider, AgentProviderPromptExecutionContext } from '../agent-provider.js'
import type { AgentMuxContinuityInterruption, AgentMuxContinuityPolicy } from './continuity-contract.js'
import type { AgentMuxStoredAgentSession, AgentPromptExecutionEvidence } from '../types.js'

/** Inspect the original native target before starting its next writer. Never observes terminal prose. */
export async function inspectAgentSessionInterruption(
  session: AgentMuxStoredAgentSession,
  provider: AgentProvider,
  policy: AgentMuxContinuityPolicy,
  args: readonly string[],
  now = Date.now(),
  confirmedCompletion?: AgentPromptExecutionEvidence,
  nativeContext?: AgentProviderPromptExecutionContext | null
): Promise<AgentMuxContinuityInterruption> {
  const handle = session.nativeHandle
  if (handle?.kind !== 'provider' || handle.providerId !== provider.id) throw new TypeError('Interruption requires the original Provider native target.')
  const supported = provider.catalog.capabilities.nativeInterruption === true
  const result: AgentMuxContinuityInterruption = {
    support: supported ? 'provider' : 'unsupported', state: 'unknown', source: supported ? 'native-protocol' : 'none',
    previousRun: { ...session.run }, nativeTarget: structuredClone(handle), observedAt: now,
    reason: supported ? 'native-interruption-unconfirmed' : 'provider-interruption-unsupported'
  }
  if (!supported && policy.activeInterruptionFallback) {
    const status = session.semanticStatus
    if (status?.state === 'working' && isAgentActivityStatusSource(status.source) &&
        Number.isSafeInteger(status.observedAt) && status.observedAt >= 0 && status.observedAt <= now &&
        now - status.observedAt <= policy.confirmedIdleWindowMs) {
      return { ...result, state: 'interrupted', source: 'active-fallback', nativeObservedAt: status.observedAt, reason: 'explicit-active-fallback' }
    }
    result.source = 'active-fallback'
    result.reason = 'previous-main-activity-unconfirmed'
  }
  if (!confirmedCompletion && nativeTargetSourceUnconfirmed(session)) {
    return supported ? { ...result, reason: 'original-native-source-unconfirmed' } : result
  }
  // The original native turn coordinates can qualify a future cold recovery
  // independently of whether the Provider can establish turn interruption.
  if (confirmedCompletion || provider.readPromptExecutionEvidence && nativeContext !== null) {
    try {
      const evidence = confirmedCompletion ?? await provider.readPromptExecutionEvidence?.({ ...nativeContext, args: nativeContext?.args ?? args, workspacePath: session.workspacePath, nativeHandle: handle })
      if (!evidence) return result
      const coordinates = {
        evidenceId: evidence.id, nativeSourceId: evidence.sourceId, ...(evidence.nativeTurnId ? { nativeTurnId: evidence.nativeTurnId } : {}),
        ...(evidence.observedAt === undefined ? {} : { nativeObservedAt: evidence.observedAt })
      }
      if (!supported) return { ...result, ...coordinates }
      const state = evidence.state === 'ended' && evidence.endReason === 'interrupted' ? 'interrupted'
        : evidence.state === 'idle' || evidence.state === 'ended' && ['completed', 'failed'].includes(evidence.endReason ?? '') ? 'not-interrupted' : 'unknown'
      return { ...result, ...coordinates, state,
        reason: state === 'interrupted' ? 'native-turn-interrupted' : state === 'not-interrupted' ? 'native-turn-not-interrupted' : 'native-turn-end-unconfirmed' }
    } catch {
      return supported ? { ...result, reason: 'native-interruption-observation-failed' } : result
    }
  }
  if (!supported) return result
  const activity = session.recoveryActivity
  if (activityEvidenceSupersedes(session.semanticStatus, activity) || !activity || activity.run.runId !== session.run.runId || activity.nativeSessionId !== handle.sessionId ||
    activity.promptSubmissionId !== session.promptCompletionAdmission?.submissionId ||
    session.nativeSourceObservation?.state === 'changed' ||
    activity.state !== 'idle' || !activity.interruption) return result
  return { ...result, state: activity.interruption, ...(activity.nativeTurnId ? { nativeTurnId: activity.nativeTurnId } : {}),
    nativeObservedAt: activity.observedAt, evidenceId: activity.hookReceiptId,
    reason: activity.interruption === 'interrupted' ? 'native-turn-interrupted' : 'native-turn-not-interrupted' }
}
