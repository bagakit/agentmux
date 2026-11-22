import type { AgentNativeSessionHandle } from '@agentmux/core'
import type { DesktopContinuityOperation, SessionSnapshot } from '../../../shared/contracts'

type Agent = Extract<SessionSnapshot, { kind: 'agent' }>
/** Presentation scope only: a missing original locator may be enriched; a known locator may not change. */
function displayedTargetMatches(original: AgentNativeSessionHandle | undefined, observed: AgentNativeSessionHandle | undefined): boolean {
  return original?.kind === 'provider' && observed?.kind === 'provider' && original.providerId === observed.providerId &&
    original.sessionId === observed.sessionId && (original.transcriptPath === undefined || original.transcriptPath === observed.transcriptPath)
}
/** O(1) presentation join of the current attempt and its original durable intent. No action authority. */
export function currentContinuitySupervision(session: Agent): { root: DesktopContinuityOperation; attempt: DesktopContinuityOperation; targetChanged: boolean; waitingForInitialAttempt: boolean } | null {
  const pointer = session.continuity
  if (!pointer || pointer.agentSessionId !== session.id) return null
  const rootId = pointer.intentOperationId ?? pointer.operationId
  const root = session.continuityOperations?.[rootId] ?? (pointer.operationId === rootId ? pointer : undefined)
  const supervision = root?.supervision
  if (!root || root.agentSessionId !== session.id || root.operationId !== rootId || root.intentOperationId || !supervision) return null
  const attempt = session.continuityOperations?.[supervision.activeAttemptOperationId] ??
    (pointer.operationId === supervision.activeAttemptOperationId ? pointer : undefined)
  if (!attempt || attempt.agentSessionId !== session.id || attempt.operationId !== supervision.activeAttemptOperationId ||
      (attempt.operationId !== rootId && attempt.intentOperationId !== rootId) ||
      (attempt.newRun ?? attempt.previousRun).runId !== session.control.run.runId) return null
  const targets = [root.nativeTarget, attempt.nativeTarget].filter((target): target is NonNullable<typeof target> => !!target)
  const targetChanged = targets.length === 0 || targets.some(target => !displayedTargetMatches(target, session.nativeHandle))
  const waitingForInitialAttempt = supervision.attemptCount === 0 && root.kind === 'pending' && !root.newRun &&
    attempt.operationId === root.operationId && !['manual', 'input'].includes(root.trigger)
  return { root, attempt, targetChanged, waitingForInitialAttempt }
}

/**
 * Core confirmed the original Run ended or was lost, and its startup recovery stopped before the
 * first attempt because the Agent was idle past the automatic recovery window, or for an unknown
 * time. That is the policy working as intended, not a problem to raise: the Agent stays recoverable
 * from its own work surface. Any carried input keeps the intent a problem worth surfacing.
 */
export function dormantByRecoveryPolicy(session: SessionSnapshot): boolean {
  if (session.kind !== 'agent' || (session.processState !== 'interrupted' && session.processState !== 'exited')) return false
  const joined = currentContinuitySupervision(session)
  if (!joined?.waitingForInitialAttempt) return false
  const { root } = joined
  return root.trigger === 'startup' && root.supervision!.phase === 'paused' &&
    (root.reason === 'idle-window-expired' || root.reason === 'idle-unknown') &&
    !root.previousInput && !root.launchInput && !root.recoveryDelivery && !root.frontendReconnect && !root.standingIntent
}

/** Session notices that hold the person's own input or answer; they stay visible for a dormant Agent. */
export const DORMANT_AGENT_INPUT_NOTICES: ReadonlySet<string> = new Set(['queue', 'delivery', 'initial-prompt', 'interaction-receipt'])

export function continuitySupervisionPresentation(session: Agent) {
  const joined = currentContinuitySupervision(session)
  if (!joined) return null
  const { root, attempt, targetChanged, waitingForInitialAttempt } = joined, supervision = root.supervision!
  const context = supervision.contextEvidence
  const contextConfirmed = !targetChanged && context?.source === 'native-hook' && context.run.runId === session.control.run.runId &&
    displayedTargetMatches(context.nativeTarget, session.nativeHandle)
  const inputUnconfirmed = root.previousInput?.outcome === 'unknown' || root.launchInput && ['prepared', 'unknown', 'launch-carried'].includes(root.launchInput.state) ||
    root.recoveryDelivery && !['accepted', 'not-applied', 'superseded'].includes(root.recoveryDelivery.phase)
  const originalRunReattached = supervision.reason === 'original-run-reattached' && root.kind === 'reattachable' &&
    session.processState === 'running' && !session.runUnobserved && !targetChanged
  if (supervision.phase === 'settled' && (contextConfirmed || originalRunReattached) && !inputUnconfirmed) return null
  // Core keeps this original intent available to observe a later frontend exit.
  // A healthy connection alone neither needs a context-check banner nor confirms context.
  const frontendAttached = supervision.phase === 'observing' && supervision.reason === 'frontend-attached' && !targetChanged &&
    session.terminalFrontend?.state === 'attached' && session.terminalFrontend.run.runId === session.control.run.runId
  const frontendNormalExit = supervision.phase === 'settled' && supervision.reason === 'frontend-normal-exit' && !targetChanged
  if ((frontendAttached || frontendNormalExit) && !inputUnconfirmed) return null
  const title = supervision.phase === 'cancelled' ? 'Automatic recovery cancelled'
    : waitingForInitialAttempt && root.reason === 'start-capacity' ? 'Queued for automatic recovery'
    : waitingForInitialAttempt ? supervision.phase === 'paused' ? 'Initial recovery paused' : 'Waiting for initial recovery'
    : targetChanged ? 'Original recovery target is unconfirmed' : frontendAttached ? 'Original input needs review' : { observing: 'Checking restored context', 'retry-wait': 'Recovery retry scheduled', paused: 'Recovery paused',
    settled: 'Original input needs review', cancelled: 'Automatic recovery cancelled' }[supervision.phase]
  const process = supervision.process
  const processDetail = session.processState === 'exited'
    ? `Agent process exited${session.status.exitCode == null ? '' : ` with code ${session.status.exitCode}`}.`
    : session.processState === 'interrupted' ? 'The previous Run was interrupted.'
      : session.processState === 'running' ? 'The current Run is alive. This does not confirm task progress.'
      : 'The current process availability is unconfirmed.'
  const failure = attempt.reason === 'start-not-applied' ? attempt.error ?? 'The Runtime declined this attempt before startup.'
    : process?.state === 'exited' ? `Attempt Run ${process.run.runId} exited${process.exitCode == null ? '' : ` with code ${process.exitCode}`}${process.exitSignal == null ? '' : `, signal ${process.exitSignal}`}.` : undefined
  const contextDetail = contextConfirmed ? 'Original conversation context confirmed by its native receipt; task completion is separate.'
    : 'Original conversation context is not yet confirmed. Available terminal input stays usable.'
  return { root, attempt, supervision, title, processDetail, failure, contextDetail, waitingForInitialAttempt,
    canContinue: supervision.attemptCount > 0 && !targetChanged && supervision.phase === 'paused',
    canCancel: (waitingForInitialAttempt || !targetChanged) && ['observing', 'retry-wait', 'paused'].includes(supervision.phase),
    detail: `${supervision.attemptCount === 0 ? 'No recovery attempt has started.' : `Attempt ${supervision.attemptCount} of ${supervision.attemptLimit}.`} ${contextDetail}`,
    initialInput: root.launchInput?.state === 'launch-carried'
      ? 'Initial recovery input: Runtime launch carriage confirmed; Provider consumption remains unconfirmed.'
      : root.launchInput ? `Initial recovery input: ${root.launchInput.state}.`
        : root.recoveryDelivery ? `Initial recovery input: ${root.recoveryDelivery.phase}.` : 'No automatic initial recovery input was recorded.',
    originalInput: root.previousInput ? `Earlier typed input: ${root.previousInput.outcome}${root.previousInput.key ? ` · ${root.previousInput.key.kind === 'prompt' ? root.previousInput.key.submissionId : root.previousInput.key.messageId}` : ''}. No unknown input is replayed.` : 'Earlier typed input outcome is unconfirmed.',
    childInput: attempt.intentOperationId ? 'This retry restores context only. No earlier input, reminder or continuation is resent.' : undefined }
}
