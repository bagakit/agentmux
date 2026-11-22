import { activityEvidenceSupersedes } from '../agent-semantic-state.js'
import { agentNativeTurnEnd, sameRun } from '../agent-session-identity.js'
import { isAgentActivityStatusSource } from '../agent-status-freshness.js'
import type { AgentMuxStoredAgentSession, AgentStatus } from '../types.js'

/** The original turn cut is historical. Its time can qualify context recovery,
 * while the current Run's input and activity remain separate. */
export function startupIdlePredecessor(session: AgentMuxStoredAgentSession) {
  const { nativePromptPredecessor: predecessor, nativeBinding, nativeHandle } = session
  const previous = session.retiredRuns.at(-1)
  if (!predecessor || !previous || !sameRun(predecessor.run, session.run) || !sameRun(predecessor.previousRun, previous) ||
      !nativeBinding || !sameRun(nativeBinding.run, session.run) || nativeHandle?.kind !== 'provider' || nativeHandle.providerId !== session.providerId ||
      session.nativeSourceObservation?.state === 'changed' || session.semanticStatus || session.recoveryActivity ||
      session.promptCompletionAdmission || session.terminalPromptSubmission) return
  return { predecessor, nativeHandle }
}

/** Resolve automatic recovery from the ended Run's accepted main activity and its original clock. */
export function agentContinuityActivity(session: AgentMuxStoredAgentSession): { state: AgentStatus['state']; at: number | undefined } | undefined {
  const { semanticStatus, nativeHandle, recoveryActivity } = session
  const status = semanticStatus && isAgentActivityStatusSource(semanticStatus.source) ? semanticStatus : undefined
  const activity = recoveryActivity && sameRun(recoveryActivity.run, session.run) && nativeHandle?.kind === 'provider' &&
    nativeHandle.providerId === session.providerId && recoveryActivity.nativeSessionId === nativeHandle.sessionId ? recoveryActivity : undefined
  const sameTurn = activity?.nativeTurnId === status?.nativeTurnId
  const idleConsumed = (sameTurn && status?.idleEvidenceConsumed) ||
    activity?.promptSubmissionId !== session.promptCompletionAdmission?.submissionId
  const activityState = activity?.state === 'active' && (activity.mainState ?? 'active') === 'active' ? 'working'
    : activity?.state === 'idle' && (activity.mainState ?? 'idle') === 'idle' && !idleConsumed ? 'done' : undefined

  if (activity && (!status || activityEvidenceSupersedes(activity, status))) {
    if (!activityState) return undefined
    const endAt = activityState === 'done' ? agentNativeTurnEnd(session, activity.nativeTurnId)?.nativeObservedAt : undefined
    return { state: activityState, at: endAt ?? activity.observedAt }
  }
  if (!status || (status.state === 'done' && status.idleEvidenceConsumed)) return undefined

  const sameActivityAt = activityState === status.state && sameTurn &&
    !activityEvidenceSupersedes(status, activity) ? activity?.observedAt : undefined
  if (status.state !== 'done') return { state: status.state, at: sameActivityAt ?? status.observedAt }

  const endAt = status.source === 'native-transcript' ? agentNativeTurnEnd(session, status.nativeTurnId)?.nativeObservedAt : undefined
  return { state: 'done', at: endAt ?? status.stateEnteredAt ?? sameActivityAt }
}
