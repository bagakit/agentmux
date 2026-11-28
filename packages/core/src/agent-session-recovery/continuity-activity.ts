import { activityEvidenceSupersedes } from '../agent-semantic-state.js'
import { nativeTargetSourceUnconfirmed } from '../agent-native-source.js'
import { agentInterruptedNativeTurn, agentNativeTurnEnd, sameNativeHandle, sameRun } from '../agent-session-identity.js'
import { nativeInputSourceId } from '../native-input-correlation.js'
import { isAgentActivityStatusSource } from '../agent-status-freshness.js'
import type { AgentMuxStoredAgentSession, AgentStatus } from '../types.js'

/** A resumed Run can carry the original completed turn across a reboot without
 * treating a process-local input observation as the identity of that turn. */
export function startupIdlePredecessor(session: AgentMuxStoredAgentSession, acceptedInputBytes: number | null | undefined) {
  const { nativeBinding, nativeHandle } = session
  const previous = session.retiredRuns.at(-1)
  if (!previous || !nativeBinding || !sameRun(nativeBinding.run, session.run) ||
      nativeHandle?.kind !== 'provider' || nativeHandle.providerId !== session.providerId ||
      session.nativeSourceObservation?.state === 'changed' || session.nativeSourceObservation?.state === 'ambiguous' ||
      session.semanticStatus || session.recoveryActivity || session.promptCompletionAdmission || session.terminalPromptSubmission) return

  const attempts = Object.values(session.continuityOperations ?? {}).filter(operation => operation.kind === 'resumed' &&
    operation.agentSessionId === session.agentSessionId && operation.newRun && sameRun(operation.newRun, session.run))
  const [attempt] = attempts
  const boundary = attempt?.resumedInputBoundary, turn = attempt?.interruption
  if (attempts.length !== 1 || !attempt || !sameRun(attempt.previousRun, previous) || !sameNativeHandle(attempt.nativeTarget, nativeHandle) ||
      attempt.launchInput || attempt.messageInput || attempt.recoveryDelivery || !boundary || boundary.superseded ||
      !turn || !sameRun(turn.previousRun, previous) ||
      !sameNativeHandle(turn.nativeTarget, nativeHandle) || !turn.nativeTurnId || turn.nativeObservedAt === undefined) return

  let protocolEnd = boundary.protocolInput?.endByte ?? boundary.initialInputByte
  const handshake = session.terminalHandshake
  if (handshake?.acknowledged && sameRun(handshake.run, session.run) && handshake.inputByteRange.startByte === protocolEnd) {
    protocolEnd = handshake.inputByteRange.endByte
  }
  // A cold ctxmux Run may have no byte cursor. The durable input flags above
  // and the Provider's complete latest turn still independently fence this read.
  // A known later cursor disproves the original cut.
  if (acceptedInputBytes != null && acceptedInputBytes !== protocolEnd) return
  return { operationId: attempt.operationId, nativeHandle, nativeTurnId: turn.nativeTurnId, observedAt: turn.nativeObservedAt }
}

export function exactRecoveryActivity(session: AgentMuxStoredAgentSession) {
  const { nativeHandle, recoveryActivity } = session
  return recoveryActivity && sameRun(recoveryActivity.run, session.run) && nativeHandle?.kind === 'provider' &&
    nativeHandle.providerId === session.providerId && recoveryActivity.nativeSessionId === nativeHandle.sessionId ? recoveryActivity : undefined
}

/** Resolve automatic recovery from the ended Run's accepted main activity and its original clock. */
export function agentContinuityActivity(session: AgentMuxStoredAgentSession): { state: AgentStatus['state'] | 'interrupted'; at: number | undefined } | undefined {
  const { semanticStatus, nativeHandle } = session
  const status = semanticStatus && isAgentActivityStatusSource(semanticStatus.source) ? semanticStatus : undefined
  const activity = exactRecoveryActivity(session)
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

  const interruption = agentInterruptedNativeTurn(session)
  if (interruption && !nativeTargetSourceUnconfirmed(session)) {
    const admission = session.promptCompletionAdmission
    const cut = admission?.nativeTurnCut
    const at = interruption.nativeObservedAt
    const providerAdmittedTurn = admission?.transport === 'native' && admission.acknowledged &&
      admission.native.outcome === 'admitted' && admission.native.turnId === status.nativeTurnId &&
      admission.intent && sameRun(admission.intent.run, session.run) &&
      nativeHandle?.kind === 'provider' && nativeHandle.providerId === session.providerId &&
      admission.native.plan.threadId === nativeHandle.sessionId &&
      admission.native.plan.sourceId === nativeInputSourceId({ providerId: nativeHandle.providerId, nativeSessionId: nativeHandle.sessionId })
    // A late observation must still refer to a later native turn than the latest claim.
    const afterClaim = cut && at !== undefined && at > cut.claimedAt
    if (!admission || status.nativeTurnId !== cut?.previousTurnId && (afterClaim || providerAdmittedTurn)) {
      return { state: 'interrupted', at }
    }
    return undefined
  }

  const sameActivityAt = activityState === status.state && sameTurn &&
    !activityEvidenceSupersedes(status, activity) ? activity?.observedAt : undefined
  if (status.state !== 'done') return { state: status.state, at: sameActivityAt ?? status.observedAt }

  const endAt = status.source === 'native-transcript' ? agentNativeTurnEnd(session, status.nativeTurnId)?.nativeObservedAt : undefined
  return { state: 'done', at: endAt ?? status.stateEnteredAt ?? sameActivityAt }
}
