import { isPriorRunObservation, readContinuityRequest } from './startup-observation-contract.js'
import { resumeResolutionRequest, resumeResolutionDigest } from '../agent-prepared-resume.js'
import type { RecoveryCheck } from '@agentmux/resurge'
import { sameAutomaticInputSource } from '../automatic-input-source.js'
import { ContinuityInputBeforeStart, type AgentSessionRunLifecycle } from './lifecycle.js'
import { clearSettledInputAuthorizationError, type AgentSessionRecoveryReconciler } from './reconciliation.js'
import { parseTerminalFrontendObservation } from '../agent-terminal-frontend.js'
import { completedRecoveryOnRun, unchangedPausedExit, isAutomaticStartupBackend, recoveryAttemptId, startupBackgroundReceipt, startupStartDependency, startupStartFeedback, type AgentSessionContinuitySupervisor, type StartupRecoveryObservation } from './supervisor.js'
import { inspectAgentSessionInterruption } from './interruption.js'
import { assertContinuityInputAuthor, bindContinuityLaunchInput, checkContinuityInputIntake, prepareContinuityLaunchInput, preservesScheduledRecovery, sameContinuityInput, type ContinuityAttemptAuthor } from './input.js'
import { isDeepStrictEqual } from 'node:util'
import { createHash } from 'node:crypto'
import { matchesProviderNativeSessionTarget } from '../agent-native-locator.js'
import { continuityExecutorEntries, readContinuityExecutor, unconfirmedContinuityExecutor, type AgentContinuityExecutor } from './executor.js'
import { composeAgentPrompt } from '../agent-outbound-message.js'
import { type ResolvedAgentInputContextCapture } from '../agent-input-context-capture-resolve.js'
import { AGENT_TERMINAL_HANDSHAKE_FAILED } from '../agent-terminal-handshake-outcome.js'
import { assertAgentInputEpoch, optionalInputEpoch, agentPromptNotApplied } from '../agent-prompt-condition.js'
import { sameNativeHandle, sameRun } from '../agent-session-identity.js'
import { AgentMuxError, storageCapacityFailure } from '../errors.js'
import { executorUnavailableError } from '../executable-probe.js'
import { agentLifecycleOperationIdentity } from "../agent-session-identity.js";
import { beforeRecoveryStart, isInitialContinuityObservationReason, normalizeAgentContinuityMessageInput, normalizeAgentContinuityPolicy, DEFAULT_AGENT_CONTINUITY_CONTINUATION, type AgentMuxContinuityOperation, type AgentMuxAgentContinuityInput, type AgentMuxAgentContinuityResult, type AgentMuxAgentContinuityRunEvidence } from './continuity-contract.js'
import { decideAgentSessionContinuity, agentContinuityAdmission, agentSessionHasNoNativeConversation } from './continuity-policy.js'
import { startupIdlePredecessor } from './continuity-activity.js'
import type { AgentCapabilitySnapshot, AgentMuxRun, AgentMuxStoredAgentSession, AgentPromptExecutionEvidence } from '../types.js'
import { safeId, terminalEnvironment } from '../agent-runtime-helpers.js'
import type { AgentSessionRecoveryPorts } from './ports.js'

type AgentContinuityAttemptContext = {
  ports: AgentSessionRecoveryPorts
  author?: ContinuityAttemptAuthor
  supervisor: Pick<AgentSessionContinuitySupervisor, 'retainedAutomaticIntent' | 'admitManualFrontendReconnect' | 'canReadmitAfterRunEnd' | 'unadmittedPolicyDecision' | 'observe' | 'schedule' | 'startupStatusSignal' | 'tryStartupStart' | 'idleStartUnderPressure'>
  lifecycle: Pick<AgentSessionRunLifecycle, 'buildResumePlan' | 'resumeAgentRun' | 'completePreparedResume' | 'resolvePreparedResume' | 'settleContinuityMessageInput'>
  reconciler: AgentSessionRecoveryReconciler
  signal: AbortSignal
  startupObservation?: StartupRecoveryObservation
}

function rolledBackResumeFailure(session: AgentMuxStoredAgentSession | undefined, operationId: string): AgentMuxError | null {
  const original = session?.continuityOperations?.[operationId]
  const failedRun = original?.newRun
  if (!session || !original || original.supervision || original.intentOperationId || original.action ||
      original.kind !== 'unavailable' || original.reason !== 'process-exited' ||
      original.errorCode !== AGENT_TERMINAL_HANDSHAKE_FAILED || !failedRun ||
      original.nativeTarget?.kind !== 'provider' || original.nativeTarget.providerId !== session.providerId ||
      !sameRun(original.previousRun, session.run) && !session.retiredRuns.some(run => sameRun(run, original.previousRun)) ||
      !session.retiredRuns.some(run => sameRun(run, failedRun)) ||
      sameRun(original.previousRun, failedRun)) return null
  return new AgentMuxError(original.error ?? 'The original resume Run exited during startup.', original.errorCode)
}

/** Explicit recovery options cannot redirect a Session bound to a profile or a target Host. */
function boundExecutorSource(session: AgentMuxStoredAgentSession): 'creation' | 'host' | undefined {
  if (session.creation?.executorProfile) return 'creation'
  if (session.creation?.executorRevision) return 'host'
}

function assertFrozenContinuityExecutor(session: AgentMuxStoredAgentSession, input: AgentMuxAgentContinuityInput,
  originalExecutorRoot: string, executors: unknown): void {
  if (boundExecutorSource(session)) return
  const fields = ['commandOverride', 'args', 'env'] as const
  if (!fields.some(field => input[field] !== undefined)) return
  const original = readContinuityExecutor(executors, originalExecutorRoot)
  if (original && fields.some(field => input[field] !== undefined &&
      (original.source !== 'sdk' || !isDeepStrictEqual(input[field], original.options[field])))) throw new AgentMuxError(
    'The original recovery execution options are frozen. Recheck the original request or authorize a separate recovery intent.',
    'AGENT_CONTINUITY_EXECUTOR_CONFLICT')
}

/** Performs one original continuity transaction; durable facts remain in the original Store. */
export async function performAgentContinuity(
  context: AgentContinuityAttemptContext, input: AgentMuxAgentContinuityInput, intentOperationId?: string,
  inputContextSource?: import('../browser-input-context.js').BrowserInputContextSource, captured?: ResolvedAgentInputContextCapture
): Promise<AgentMuxAgentContinuityResult> {
  const { ports, supervisor, lifecycle, reconciler, signal } = context
  let startupObservation = context.startupObservation
  let retainedIdleBasis: ReturnType<typeof startupIdlePredecessor>
  let resumedIdleAt: number | undefined
  let confirmedCompletion: AgentPromptExecutionEvidence | undefined
  let endedInputBytes: number | null | undefined
  const recoveryNativeContext = async (session: AgentMuxStoredAgentSession, previousRun: typeof retainedRun) => {
    const nativeHandle = session.nativeHandle
    // A confirmed locator stands on its own. An ID-only Provider must resolve
    // the record via the original launch environment, never the current defaults.
    if (nativeHandle?.kind === 'provider' && nativeHandle.transcriptPath) return { args: [], workspacePath: session.workspacePath, nativeHandle }
    const { nativePromptPredecessor: _liveInputCut, ...source } = await ports.providers.providerNativeContext(session, previousRun)
    return source
  }
  const observeIdlePredecessor = async (basis: NonNullable<typeof retainedIdleBasis>, session: AgentMuxStoredAgentSession): Promise<
    { kind: 'confirmed'; evidence: AgentPromptExecutionEvidence } | { kind: 'expired' | 'ineligible' | 'unverified' }
  > => {
    clearFailure()
    if (!Number.isSafeInteger(basis.observedAt) || basis.observedAt < 0 || basis.observedAt > Date.now()) return { kind: 'ineligible' }
    const expired = () => Date.now() - basis.observedAt > policy.confirmedIdleWindowMs
    if (expired()) return { kind: 'expired' }
    const provider = ports.providers.providers.get(basis.nativeHandle.providerId)
    if (!provider.readPromptExecutionEvidence) return { kind: 'ineligible' }
    let observed: AgentPromptExecutionEvidence | null = null
    try {
      observed = await provider.readPromptExecutionEvidence({
        ...await recoveryNativeContext(session, retainedRun), nativeHandle: basis.nativeHandle, requireCompleteNativeSnapshot: true, signal
      })
    } catch (error) {
      recordFailure(error)
    } finally {
      signal.throwIfAborted()
    }
    if (expired()) { clearFailure(); return { kind: 'expired' } }
    if (!observed) return { kind: 'unverified' }
    return observed.nativeTurnId === basis.nativeTurnId && observed.state === 'ended' &&
      observed.endReason === 'completed' && observed.observedAt === basis.observedAt
      ? { kind: 'confirmed', evidence: observed } : { kind: 'ineligible' }
  }
  const status = (runId: string) => input.trigger === 'startup'
    ? ports.runtime.kernel.status(runId, supervisor.startupStatusSignal())
    : ports.runtime.kernel.status(runId)
  const assertStartupObservation = (session: AgentMuxStoredAgentSession | null): void => {
    if (retainedIdleBasis && (!session || !isDeepStrictEqual(retainedIdleBasis, startupIdlePredecessor(session, endedInputBytes)))) throw new AgentMuxError(
      'The original native turn cut changed during startup. This observation admitted no Start.', 'AGENT_CONTINUITY_SUPERSEDED', undefined,
      { disposition: 'not_applied', confirmedInputBytes: null })
    if (!startupObservation) return
    if (!session || !sameNativeHandle(session.nativeHandle, startupObservation.nativeHandle) ||
      !isDeepStrictEqual(startupBackgroundReceipt(session), startupObservation.receipt)) throw new AgentMuxError(
        'The original waiting startup observation changed.', 'AGENT_CONTINUITY_SUPERSEDED', undefined,
        { disposition: 'not_applied', confirmedInputBytes: null })
  }
  // A different public Core owner may already have frozen or completed this
  // same operation. Admit only this exact current binding, never a registry catalog.
  const epoch = ports.connection.connectionEpoch
  let original = await readContinuityRequest(ports.sessions.store, input)
  let current = original.session
  const retirement = await ports.sessions.store.readRetiredAgentSession(input.agentSessionId)
  ports.connection.assertConnectionEpoch(epoch)
  ports.connection.requireConnected()
  if (current && retirement) throw new AgentMuxError('Session is both active and retired.', 'INVALID_AGENT_SESSION_STORE')
  if (current && !original.archivedObservation) {
    await ports.sessions.resolveRawAgentSession(input.agentSessionId)
    current = await ports.sessions.registry.refresh(input.agentSessionId, input.input ? undefined : current.run)
    ports.connection.assertConnectionEpoch(epoch)
    if (!current.continuityOperations?.[input.operationId] && ports.sessions.store.readMetadataForContinuity &&
        (original.session?.continuityOperations?.[input.operationId] || original.session?.updatedAt !== current.updatedAt ||
          original.session?.continuity?.operationId !== current.continuity?.operationId)) {
      const confirmed = await readContinuityRequest(ports.sessions.store, input)
      ports.connection.assertConnectionEpoch(epoch)
      if (confirmed.archivedObservation) original = confirmed
    }
  }
  // A failure to compact an old Run must not change the result of
  // re-inspecting that original decision or rewrite the live pointer.
  const inline = current?.continuityOperations?.[input.operationId]
  const archived = original.archivedObservation ?? (current && inline && isPriorRunObservation(current, inline) &&
    current.retiredRuns.some(run => sameRun(run, inline.previousRun)) ? inline : null)
  if (current && archived) {
    const executors = 'archivedExecutor' in original ? { [archived.operationId]: original.archivedExecutor } : current.continuityExecutors
    assertFrozenContinuityExecutor(current, input, archived.operationId, executors)
    if (input.input || input.messageInputRef || input.inputEpoch !== undefined && input.inputEpoch !== archived.inputEpoch) {
      throw new AgentMuxError('The original recovery input cut changed.', 'AGENT_PROMPT_OPERATION_CONFLICT')
    }
    if (input.standingIntent || input.moteMainEntry) throw new AgentMuxError(
      'The original recovery has a different admission source.', 'AGENT_CONTINUITY_OPERATION_CONFLICT')
    if (intentOperationId) throw new AgentMuxError('The original supervised attempt changed.', 'AGENT_CONTINUITY_SUPERSEDED')
    if (!sameRun(archived.previousRun, input.expectedRun)) {
      throw new AgentMuxError('The original startup observation belongs to another request. It admitted no recovery action.', 'CONTINUITY_OPERATION_MISMATCH')
    }
    if (!sameRun(current.run, input.expectedRun)) return { kind: 'conflict', agentSessionId: input.agentSessionId,
      previousRun: { ...input.expectedRun }, currentRun: { ...current.run }, reason: 'session-run-changed',
      evidence: { kind: 'agent-session-store' }, continuity: archived }
    if (archived.kind === 'pending') return { kind: 'pending', agentSessionId: input.agentSessionId, previousRun: { ...archived.previousRun },
      reason: archived.reason, evidence: archived.evidence as import('./continuity-contract.js').AgentMuxAgentContinuityRunEvidence,
      continuity: archived }
    // The replacement may have rolled back. Rejoin only this exact operation,
    // then let the live Run and original policy determine the response.
    await ports.sessions.resolveRawAgentSession(input.agentSessionId)
    current = await ports.sessions.updateExactAgentSession(input.agentSessionId, input.expectedRun, session => {
      if (session.continuityOperations?.[input.operationId]) return session
      return { ...session, continuityOperations: { ...session.continuityOperations, [input.operationId]: archived },
        ...('archivedExecutor' in original ? { continuityExecutors: {
          ...continuityExecutorEntries(session.continuityExecutors), [input.operationId]: original.archivedExecutor
        } } : {}) }
    })
  }
  assertStartupObservation(current)
  // An admitted explicit restart owns its frozen Stop/Start transaction. A
  // generic observer may report it, but must never reconstruct its executor,
  // schedule it as automatic recovery or replace its original receipt.
  const requested = current?.continuityOperations?.[input.operationId]
  if (requested?.resolution && requested.kind === 'unavailable' && requested.errorCode === AGENT_TERMINAL_HANDSHAKE_FAILED && requested.newRun) {
    throw new AgentMuxError(requested.error ?? 'The original retained resume Run exited during startup.', requested.errorCode)
  }
  if (requested?.resolution?.operationId === input.operationId && input.trigger === 'manual' &&
      ['args', 'env', 'commandOverride', 'cols', 'rows'].some(key => Object.hasOwn(input, key)) &&
      resumeResolutionDigest(resumeResolutionRequest(input)) !== requested.resolution.requestDigest) throw new AgentMuxError(
    'The original manual resolution request changed. Keep its exact operation and execution intent.', 'AGENT_RESUME_RESOLUTION_CONFLICT')
  if (requested?.action === 'restart') {
    if (input.input || input.messageInputRef) throw new AgentMuxError('An explicit restart has no authored input. Keep its original operation and submit new input separately.', 'AGENT_PROMPT_OPERATION_CONFLICT')
    if (!sameRun(requested.previousRun, input.expectedRun)) throw new AgentMuxError('A restart observation must retain its original Run.', 'CONTINUITY_OPERATION_MISMATCH')
    if (requested.kind === 'unavailable' && requested.errorCode === AGENT_TERMINAL_HANDSHAKE_FAILED && requested.newRun) {
      throw new AgentMuxError(requested.error ?? 'The original restart replacement exited during startup.', requested.errorCode)
    }
  }
  let reservation: Awaited<ReturnType<typeof ports.sessions.store.readLifecycleReservation>> = null
  let reservationObservationFailure: { error: unknown } | undefined
  if (current && sameRun(current.run, input.expectedRun)) {
    try { reservation = await ports.sessions.store.readLifecycleReservation(input.agentSessionId) }
    catch (error) {
      reservationObservationFailure = { error }
      ports.events.publisher.publish({ type: 'agent-error', agentSessionId: input.agentSessionId, code: 'AGENT_LIFECYCLE_OBSERVATION_UNCONFIRMED',
        message: `The original lifecycle could not be observed: ${error instanceof Error ? error.message : String(error)}. The original Session and existing capabilities are retained; check this exact Run and retry the original lifecycle observation.`,
        evidence: { source: 'agentmux', run: input.expectedRun, observedAt: Date.now() } })
    }
  }
  // A Stop is a control fact only for its named Run. The Store still enforces
  // its lifecycle reservation when the qualified Start actually claims it.
  const startupReservation = reservation?.kind === 'stop' && !sameRun(reservation.expectedRun, input.expectedRun) ? null : reservation
  if (startupObservation && (startupReservation || reservationObservationFailure)) {
    const original = startupObservation.receipt
    return { kind: 'pending', agentSessionId: original.agentSessionId, previousRun: original.previousRun,
      reason: reservationObservationFailure ? 'lifecycle-unverified' : 'operation-unconfirmed',
      evidence: original.evidence as import('./continuity-contract.js').AgentMuxAgentContinuityRunEvidence,
      continuity: structuredClone(original) }
  }
  if (reservation?.kind === 'resume' && reservation.preparedSession && !reservation.restart &&
      (reservation.resolution || input.trigger === 'manual' && !input.input && !input.messageInputRef &&
        input.operationId !== reservation.preparedSession.continuity?.operationId)) {
    return await lifecycle.resolvePreparedResume(input, reservation)
  }
  if (reservation?.kind === 'resume' && reservation.restart?.request.operationId === input.operationId && requested?.action !== 'restart') {
    throw new AgentMuxError('This operation belongs to the original restart. Inspect that operation; its Session and all original receipts are retained.',
      'AGENT_CONTINUITY_SUPERSEDED')
  }
  const restart = requested?.action === 'restart' ? requested : !input.input && !input.messageInputRef && reservation?.kind === 'resume' && reservation.restart &&
    sameRun(reservation.expectedRun, input.expectedRun)
    ? current?.continuityOperations?.[reservation.restart.request.operationId] : undefined
  let runningObserver = false
  if (current && restart?.action === 'restart' && requested?.action !== 'restart' && sameRun(current.run, input.expectedRun)) {
    try {
      const observed = await status(current.run.runId)
      ports.runtime.assertAgentRun(current, observed)
      runningObserver = observed.state.type === 'running'
    } catch (error) {
      if (error instanceof AgentMuxError && error.code === 'AGENT_SESSION_RUN_MISMATCH') throw error
      // An observation failure is not proof of a running or ended Run.
    }
  }
  if (current && restart?.action === 'restart' && sameRun(restart.previousRun, input.expectedRun) && !runningObserver) {
    const continuity = structuredClone(restart)
    const evidence = { kind: 'run-unknown' as const, observedAt: Date.now(),
      message: 'The original explicit restart is retained. Inspect or explicitly continue that restart operation.' }
    if (restart.kind === 'resumed' && restart.newRun && sameRun(restart.newRun, current.run) &&
      restart.nativeTarget?.kind === 'provider' && matchesProviderNativeSessionTarget(restart.nativeTarget, current.nativeHandle)) {
      return { kind: 'resumed', session: ports.events.projectSession(current), previousRun: { ...input.expectedRun }, run: { ...restart.newRun },
        evidence: { kind: 'provider-native', providerId: restart.nativeTarget.providerId, nativeSessionId: restart.nativeTarget.sessionId,
          previousRun: evidence }, continuity }
    }
    if (!sameRun(current.run, input.expectedRun)) return { kind: 'conflict', agentSessionId: input.agentSessionId,
      previousRun: { ...input.expectedRun }, currentRun: { ...current.run }, reason: 'session-run-changed',
      evidence: { kind: 'agent-session-store' }, continuity }
    return { kind: 'pending', agentSessionId: input.agentSessionId, previousRun: { ...input.expectedRun },
      reason: 'operation-unconfirmed', evidence, continuity }
  }
  const lifecycleConfirmedClear = !reservation && !reservationObservationFailure
  const pointed = current?.continuity && current.continuityOperations?.[current.continuity.operationId]
  let reevaluatedPolicy = current && pointed && lifecycleConfirmedClear && supervisor.unadmittedPolicyDecision(current, input, pointed)
    ? structuredClone(pointed) : undefined
  const assertPolicyLifecycle = async () => {
    if (reevaluatedPolicy && await ports.sessions.store.readLifecycleReservation(input.agentSessionId)) throw new AgentMuxError(
      'The original policy decision acquired a lifecycle before this startup. Keep its original operation and reconcile that lifecycle.',
      'AGENT_CONTINUITY_SUPERSEDED', undefined, { disposition: 'not_applied', confirmedInputBytes: null })
  }
  const assertPolicyDecision = (value: AgentMuxStoredAgentSession) => {
    if (!reevaluatedPolicy) return
    const root = value.continuityOperations?.[reevaluatedPolicy.operationId]
    if (!root || !isDeepStrictEqual(root, reevaluatedPolicy) || !supervisor.unadmittedPolicyDecision(value, input, root)) throw new AgentMuxError(
      'The original policy decision changed before this startup was admitted. Its receipts, target and cancellation remain retained.',
      'AGENT_CONTINUITY_SUPERSEDED', undefined, { disposition: 'not_applied', confirmedInputBytes: null })
  }
  let retained = current && supervisor.retainedAutomaticIntent(current, input, undefined, lifecycleConfirmedClear)
  let completedRunIntent: { rootId: string; activeId: string } | undefined
  let retainedRun: Awaited<ReturnType<typeof ports.runtime.kernel.status>> | undefined
  if (current && retained && completedRecoveryOnRun(retained, current.run) &&
    (input.trigger === 'startup' || input.trigger === 'manual') && !current.continuityOperations?.[input.operationId] && lifecycleConfirmedClear) {
    try {
      retainedRun = await status(current.run.runId)
      ports.runtime.assertAgentRun(current, retainedRun)
      const original = retained
      retained = supervisor.retainedAutomaticIntent(current, input, retainedRun, lifecycleConfirmedClear)
      if (!retained) completedRunIntent = { rootId: original.intentOperationId ?? original.operationId, activeId: original.operationId }
    } catch (error) {
      if (error instanceof AgentMuxError && error.code === 'AGENT_SESSION_RUN_MISMATCH') throw error
      // A failed observation retains the original operation; it cannot grant a Start.
    }
  }
  if (current && retained) {
    if (input.trigger === 'manual') {
      const rootId = retained.intentOperationId ?? retained.operationId
      if (!current.continuityOperations?.[input.operationId]) {
        const observedAt = Date.now()
        current = await ports.sessions.updateExactAgentSession(current.agentSessionId, current.run, value => {
          if (value.continuityOperations?.[input.operationId]) return value
          const root = value.continuityOperations?.[rootId]
          if (!root?.supervision) throw new AgentMuxError('The original frontend recovery owner changed.', 'AGENT_CONTINUITY_SUPERSEDED')
          const observer: AgentMuxContinuityOperation = { operationId: input.operationId, agentSessionId: input.agentSessionId,
            ...(input.moteMainEntry ? { moteMainEntry: structuredClone(input.moteMainEntry) } : {}),
            trigger: input.trigger!, policy: structuredClone(root.policy), intentOperationId: rootId, previousRun: { ...input.expectedRun },
            ...(root.nativeTarget ? { nativeTarget: structuredClone(root.nativeTarget) } : {}), admittedAt: observedAt, observedAt,
            rechecks: 0, kind: 'pending', reason: 'recovery-supervised', evidence: structuredClone(retained.evidence) }
          return { ...value, continuity: observer, continuityOperations: { ...value.continuityOperations, [input.operationId]: observer }, updatedAt: Math.max(value.updatedAt + 1, observedAt) }
        })
        ports.events.publishSession(current)
      }
      const phase = current.continuityOperations?.[rootId]?.supervision?.phase
      if (phase === 'cancelled' || phase === 'settled') return { kind: 'pending', agentSessionId: input.agentSessionId,
        previousRun: { ...input.expectedRun }, reason: phase === 'cancelled' ? 'intent-cancelled' : 'recovery-supervised',
        evidence: retained.evidence as import('./continuity-contract.js').AgentMuxAgentContinuityRunEvidence,
        continuity: structuredClone(current.continuityOperations![input.operationId]!) }
    }
    if ((input.trigger !== 'manual' || retained.kind === 'pending' || retained.kind === 'starting') &&
        (retained.initializationRecovery || current.nativeActor?.initializationControl)) return await performAgentContinuity(context, { agentSessionId: input.agentSessionId,
      expectedRun: { ...input.expectedRun }, operationId: retained.operationId, trigger: retained.trigger, policy: retained.policy,
      ...optionalInputEpoch(retained.inputEpoch), ...(retained.timingOverride ? { timingOverride: retained.timingOverride } : {}), ...(retained.standingIntent ? { standingIntent: retained.standingIntent } : {}) }, retained.intentOperationId)
    const root = current.continuityOperations?.[retained.intentOperationId ?? retained.operationId]
    // Only a passive check of an already paused exit can satisfy its own re-observation.
    const checkingExit = lifecycleConfirmedClear && input.trigger !== 'manual' && input.trigger !== 'startup' &&
      root?.supervision?.phase === 'paused' && root.supervision.reason === 'exit-outcome-unverified' ? root : undefined
    if (!checkingExit) supervisor.observe(current, true)
    let unchanged = false
    let run: AgentMuxRun | null = null
    let evidence: import('./continuity-contract.js').AgentMuxAgentContinuityRunEvidence = { kind: 'run-unknown', observedAt: Date.now(), message: 'Original recovery observation is pending.' }
    try {
      const observed = retainedRun ?? await status(current.run.runId); ports.runtime.assertAgentRun(current, observed); run = ports.events.projectRun(observed, current)
      unchanged = !!checkingExit && unchangedPausedExit(current, checkingExit, retained, observed)
      evidence = run.state === 'running' ? { kind: 'run-running', observedAt: run.observedAt }
        : { kind: 'run-ended', state: run.state as 'exited' | 'interrupted', observedAt: run.observedAt }
    } catch (error) {
      if (error instanceof AgentMuxError && error.code === 'AGENT_SESSION_RUN_MISMATCH') throw error
      evidence = { kind: 'run-unknown', observedAt: Date.now(), message: error instanceof Error ? error.message : String(error) }
    } finally {
      if (checkingExit) {
        // A concurrent refresh may have replaced the intent or retired this Session.
        // Never overwrite its queued wakes with the pre-status snapshot.
        let latest: AgentMuxStoredAgentSession | undefined
        try { latest = ports.sessions.registry.get(input.agentSessionId) }
        catch (error) { if (!(error instanceof AgentMuxError && error.code === 'UNKNOWN_AGENT_SESSION')) throw error }
        if (latest && sameRun(latest.run, current.run) &&
            latest.continuityOperations?.[checkingExit.operationId]?.supervision?.activeAttemptOperationId === retained.operationId) {
          supervisor.observe(latest, true, unchanged ? checkingExit : undefined)
        }
      }
    }
    if (input.trigger === 'manual' && lifecycleConfirmedClear && run?.state === 'running' && run.pid &&
        ports.providers.providers.get(current.providerId).reconnectTerminalFrontend &&
        await supervisor.admitManualFrontendReconnect(current, retained, input.operationId, run.latestOutputBytes)) {
      return await performAgentContinuity(context, input, retained.intentOperationId ?? retained.operationId, inputContextSource, captured)
    }
    if (run?.state === 'running') return { kind: 'reattachable', session: ports.events.projectSession(current), previousRun: { ...input.expectedRun }, run,
      evidence: { kind: 'run-running', observedAt: run.observedAt }, continuity: structuredClone(retained) }
    return { kind: 'pending', agentSessionId: input.agentSessionId, previousRun: { ...input.expectedRun },
      reason: root?.supervision?.phase === 'cancelled' ? 'intent-cancelled' : 'recovery-supervised', evidence,
      continuity: structuredClone(retained) }
  }
  // A restarted observer rejoins the admitted automatic intent rather than recomposing its policy or delay.
  if (current?.continuity && !current.continuity.action && !current.continuityOperations?.[input.operationId] &&
    input.trigger && !['manual', 'input'].includes(input.trigger) &&
    (current.continuity.kind === 'starting' || ['active-delay', 'operation-unconfirmed'].includes(current.continuity.reason) ||
      isInitialContinuityObservationReason(current.continuity.reason) && current.continuity.nextActionAt !== undefined) &&
    sameRun(current.continuity.previousRun, input.expectedRun)) {
    input = { ...input, operationId: current.continuity.operationId }
  }
  const prior = current?.continuityOperations?.[input.operationId]
  const recheck = context.author?.recheck
  if (recheck && (prior?.kind !== 'pending' || prior.admittedAt !== recheck.admittedAt ||
      prior.nextActionAt !== recheck.nextActionAt || prior.launchInput?.authorCheck !== 'current')) throw new AgentMuxError(
    'The scheduled recovery input is no longer confirmed. Inspect the original operation.', 'AGENT_CONTINUITY_RECEIPT_UNCONFIRMED')
  const observedPointer = current?.continuity?.operationId
  const observedRoot = prior?.intentOperationId === undefined ? undefined : current?.continuityOperations?.[prior.intentOperationId]?.supervision
  const assertStartupStartState = (value: AgentMuxStoredAgentSession) => {
    const saved = value.continuityOperations?.[input.operationId]
    const root = prior?.intentOperationId === undefined ? undefined : value.continuityOperations?.[prior.intentOperationId]?.supervision
    if (value.continuity?.operationId !== observedPointer || !isDeepStrictEqual(saved, prior) || !isDeepStrictEqual(root, observedRoot)) {
      throw new AgentMuxError('The original startup operation changed before this recovery could be queued or started. Inspect the retained operation.',
        'AGENT_CONTINUITY_SUPERSEDED', undefined, { disposition: 'not_applied', confirmedInputBytes: null })
    }
  }
  const originalExecutorRoot = prior?.intentOperationId ?? input.operationId
  if (current) assertFrozenContinuityExecutor(current, input, originalExecutorRoot, current.continuityExecutors)
  if (intentOperationId && prior?.intentOperationId !== intentOperationId) throw new AgentMuxError('The original supervised attempt changed.', 'AGENT_CONTINUITY_SUPERSEDED')
  if (input.input) {
    if (input.trigger !== 'input' || typeof input.input.prompt !== 'string' ||
        !composeAgentPrompt(input.input.prompt, input.input.agentMuxNote, prior?.launchInput?.message.inputContext ?? captured?.inputContext ?? input.input.inputContext).text.trim()) throw new AgentMuxError('A new continuity input needs its original input trigger and nonempty content.', 'INVALID_AGENT_PROMPT')
    safeId(input.input.submissionId, 'Original continuity input id')
    if (prior && (!prior.launchInput || !sameContinuityInput(prior.launchInput.input, input.input))) throw new AgentMuxError(
      'This original recovery operation has another frozen input. Its original body and Run are kept.', 'AGENT_PROMPT_OPERATION_CONFLICT')
  }
  if (input.messageInputRef && prior && (!prior.messageInput || !isDeepStrictEqual(prior.messageInput.ref, input.messageInputRef))) throw new AgentMuxError(
    'This original recovery operation has another message input owner. Its original key and generation are retained.', 'AGENT_PROMPT_OPERATION_CONFLICT')
  if (prior && !sameRun(prior.previousRun, input.expectedRun)) {
    throw new AgentMuxError('A continuity operation must retain its original Run.', 'CONTINUITY_OPERATION_MISMATCH')
  }
  if (prior && !isDeepStrictEqual(prior.standingIntent, input.standingIntent)) throw new AgentMuxError('The original recovery has a different standing source.', 'AGENT_CONTINUITY_OPERATION_CONFLICT')
  if (prior && !isDeepStrictEqual(prior.moteMainEntry, input.moteMainEntry)) throw new AgentMuxError('The original recovery has a different Mote main admission.', 'AGENT_CONTINUITY_OPERATION_CONFLICT')
  if (prior && input.inputEpoch !== undefined && input.inputEpoch !== prior.inputEpoch) throw new AgentMuxError('The original recovery input cut changed.', 'AGENT_PROMPT_OPERATION_CONFLICT')
  const standing = input.standingIntent
  const assertStanding = (intent: import('../types.js').AgentFuturePromptIntent | null | undefined, session: AgentMuxStoredAgentSession) => {
    if (!standing) return
    if (!intent?.active || intent.operationId !== standing.operationId || !sameAutomaticInputSource(intent.continuitySource, { sourceId: standing.sourceId, revision: standing.revision }) || session.continuity?.supervision?.cancellation) throw new AgentMuxError('The original standing maintenance was revoked, changed or cancelled. Its Session and manual input are retained.', 'AGENT_STANDING_INTENT_CHANGED')
  }
  const priorFailure = rolledBackResumeFailure(current ?? undefined, input.operationId)
  if (priorFailure) throw priorFailure
  if (prior?.kind === 'unavailable' && prior.reason === 'start-not-applied') {
    return { kind: 'unavailable', agentSessionId: input.agentSessionId, previousRun: prior.previousRun,
      reason: 'start-not-applied', evidence: prior.evidence as import('./continuity-contract.js').AgentMuxAgentContinuityRunEvidence,
      continuity: structuredClone(prior) }
  }
  const now = Date.now(), policy = prior?.policy ?? normalizeAgentContinuityPolicy(input.policy)
  let receipt: AgentMuxContinuityOperation = prior ? structuredClone(prior) : {
    operationId: input.operationId, ...optionalInputEpoch(input.inputEpoch), agentSessionId: input.agentSessionId, trigger: input.trigger ?? 'manual',
    ...(input.moteMainEntry ? { moteMainEntry: structuredClone(input.moteMainEntry) } : {}),
    ...(input.timingOverride ? { timingOverride: input.timingOverride } : {}), ...(standing ? { standingIntent: { ...standing } } : {}), policy,
    previousRun: { ...input.expectedRun }, admittedAt: now, observedAt: now, rechecks: 0,
    kind: 'pending', reason: 'runtime-unverified', evidence: { kind: 'run-unknown', observedAt: now, message: 'Not yet observed.' }
  }
  const clearFailure = () => {
    delete receipt.error
    delete receipt.errorCode
    delete receipt.storageCapacity
  }
  const recordFailure = (error: unknown, code = error instanceof AgentMuxError ? error.code : undefined) => {
    clearFailure()
    receipt.error = error instanceof Error ? error.message : String(error)
    const capacity = storageCapacityFailure(error)
    if (capacity) receipt.storageCapacity = capacity
    if (code) receipt.errorCode = code
  }
  if (prior?.reason === 'lifecycle-unverified' && !reservationObservationFailure) clearFailure()
  if (!prior && standing && current) {
    const original = await ports.sessions.store.readFuturePromptIntent(input.agentSessionId, standing.intentId)
    assertStanding(original, current)
    if (input.inputEpoch !== undefined) assertAgentInputEpoch(original!, input)
    Object.assign(receipt, optionalInputEpoch(original!.inputEpoch))
  }
  const executorRoot = receipt.intentOperationId ?? receipt.operationId
  let authoredExecutor: AgentContinuityExecutor | undefined
  if (current && !prior && (current.continuityExecutors === undefined || continuityExecutorEntries(current.continuityExecutors) &&
    !Object.hasOwn(continuityExecutorEntries(current.continuityExecutors)!, executorRoot))) {
    const explicit = input.commandOverride !== undefined || input.args !== undefined || input.env !== undefined
    const common = { providerId: current.providerId, executorId: current.executorId }
    const bound = boundExecutorSource(current)
    authoredExecutor = !bound && explicit
      ? { ...common, source: 'sdk', options: {
        ...(input.commandOverride === undefined ? {} : { commandOverride: input.commandOverride }),
        ...(input.args === undefined ? {} : { args: [...input.args] }),
        ...(input.env === undefined ? {} : { env: { ...input.env } }) } }
      : { ...common, source: bound ?? (current.creation?.executorInvocationDigest ? 'creation' :
          ports.executors.hostExecutorOwner || ports.executors.sessionExecutorConfiguration ? 'host' : 'provider') }
  }
  const retainExecutor = (value: AgentMuxStoredAgentSession): AgentMuxStoredAgentSession => {
    if (!authoredExecutor) return value
    const entries = continuityExecutorEntries(value.continuityExecutors)
    if (value.continuityExecutors !== undefined && !entries) throw unconfirmedContinuityExecutor()
    const frozen = entries?.[executorRoot]
    if (frozen && !isDeepStrictEqual(frozen, authoredExecutor)) throw new AgentMuxError(
      'The original recovery operation has another execution source. Keep its original operation and input.', 'AGENT_CONTINUITY_EXECUTOR_CONFLICT')
    return { ...value, continuityExecutors: { ...entries, [executorRoot]: frozen ?? authoredExecutor } }
  }
  // Freeze a new authored input even when Runtime/provider observation has not
  // succeeded yet. A retry reads this same request rather than inventing one.
  if (!prior && input.input && current) {
    if (!context.author) throw new AgentMuxError(
      'The original recovery input is no longer confirmed. An observation cannot admit a new input.', 'AGENT_CONTINUITY_RECEIPT_UNCONFIRMED')
    receipt.launchInput = prepareContinuityLaunchInput(receipt,
      ports.providers.providers.get(current.providerId).catalog, agentLifecycleOperationIdentity('resume', input.agentSessionId, input.operationId),
      input.input, inputContextSource, captured, context.author)!
    await checkContinuityInputIntake(context.author)
  }
  if (!prior && input.messageInputRef && current) {
    const lifecycleOperationId = agentLifecycleOperationIdentity('resume', input.agentSessionId, input.operationId)
    const recipe = normalizeAgentContinuityMessageInput(await ports.input.prepareContinuityMessage(input.messageInputRef, lifecycleOperationId))
    if (!isDeepStrictEqual(recipe.ref, input.messageInputRef) || recipe.lifecycleOperationId !== lifecycleOperationId || recipe.plan) throw new AgentMuxError(
      'The original recovery message preparation changed its owner or acquired a launch before dispatch.', 'AGENT_PROMPT_OPERATION_CONFLICT')
    const binding = recipe.admissionIntent
    if (input.inputEpoch !== undefined) assertAgentInputEpoch(binding, input)
    Object.assign(receipt, optionalInputEpoch(binding.inputEpoch))
    receipt.messageInput = recipe
  }
  receipt.observedAt = now
  delete receipt.nextActionAt
  const originalLaunch = (value: AgentMuxStoredAgentSession) => {
    const saved = value.continuityOperations?.[receipt.operationId]?.launchInput
    if (saved && receipt.launchInput && (!isDeepStrictEqual(saved.input, receipt.launchInput.input) ||
        saved.authorCheck !== receipt.launchInput.authorCheck || saved.inputEpoch !== receipt.launchInput.inputEpoch)) throw new AgentMuxError(
      'This original recovery input already has another frozen body or source.', 'AGENT_PROMPT_OPERATION_CONFLICT')
    return saved && (['launch-carried', 'terminal-confirmed', 'native-admitted', 'not-applied'].includes(saved.state) ||
      receipt.launchInput?.state === 'prepared' && saved.state !== 'prepared') ? saved : receipt.launchInput ?? saved
  }
  const originalMessage = (value: AgentMuxStoredAgentSession) => {
    const saved = value.continuityOperations?.[receipt.operationId]?.messageInput, next = receipt.messageInput
    if (saved && next) {
      const { plan: savedPlan, ...savedRecipe } = saved, { plan: nextPlan, ...nextRecipe } = next
      if (!isDeepStrictEqual(savedRecipe, nextRecipe) || savedPlan && nextPlan && !isDeepStrictEqual(savedPlan, nextPlan)) throw new AgentMuxError(
        'This original recovery message already has another frozen input or launch.', 'AGENT_PROMPT_OPERATION_CONFLICT')
    }
    return saved?.plan ? saved : next ?? saved
  }
  const resumedFacts = (value: AgentMuxStoredAgentSession) => {
    const saved = value.continuityOperations?.[receipt.operationId]
    return { ...(saved?.resumedInputBoundary ? { resumedInputBoundary: saved.resumedInputBoundary } : {}),
      ...(saved?.resumedInterruption ? { resumedInterruption: saved.resumedInterruption,
        interruptedWorking: saved.interruptedWorking, ...(saved.recoveryInputs ? { recoveryInputs: saved.recoveryInputs } : {}) } : {}) }
  }
  const supersededBeforeStart = async (error: unknown) => {
    if (!input.input || prior && !beforeRecoveryStart(prior) || !current || !sameRun(current.run, input.expectedRun) ||
        !(error instanceof AgentMuxError) || error.code !== 'STALE_AGENT_SESSION') return false
    const stored = await ports.sessions.store.readMetadata(input.agentSessionId)
    return !!stored && !sameRun(stored.run, input.expectedRun)
  }
  const record = async (result: AgentMuxAgentContinuityResult, reason?: string): Promise<AgentMuxAgentContinuityResult> => {
    let absenceChanged = false
    let reusedObservation: AgentMuxContinuityOperation | undefined
    receipt.kind = result.kind
    if (result.kind === 'resumed' || result.kind === 'reattachable') delete receipt.storageCapacity
    receipt.reason = reason ?? ('reason' in result ? result.reason : result.kind)
    receipt.evidence = result.evidence.kind === 'provider-native' ? result.evidence.previousRun : result.evidence
    if (result.kind === 'conflict' && receipt.launchInput?.state === 'prepared' &&
        (!prior || beforeRecoveryStart(prior))) {
      // This intent never attempted Start. A different operation's lease/Run
      // cannot claim that it carried this input; unknown starts stay unknown.
      receipt.launchInput.state = 'not-applied'
    }
    if (result.kind === 'resumed') {
      if (!sameRun(receipt.newRun ?? receipt.previousRun, result.run)) {
        delete receipt.initializationRecovery
        delete receipt.frontendReconnect
      }
      receipt.newRun = { ...result.run }
    }
    if (result.kind === 'pending' && result.nextActionAt !== undefined) receipt.nextActionAt = result.nextActionAt
    else if (result.kind === 'pending' && (result.reason === 'start-capacity' ||
        startupObservation?.deferStart && isInitialContinuityObservationReason(result.reason))) delete receipt.nextActionAt
    if (result.kind === 'pending' && current && !receipt.intentOperationId && !receipt.supervision && !['manual', 'input'].includes(receipt.trigger)) {
      if (current.nativeHandle?.kind === 'provider' && current.nativeHandle.providerId === current.providerId) receipt.nativeTarget = structuredClone(current.nativeHandle)
      receipt.supervision = { phase: result.nextActionAt === undefined ? 'paused' : 'observing', activeAttemptOperationId: receipt.operationId,
        attemptCount: 0, attemptLimit: Math.min(Number.MAX_SAFE_INTEGER, 1 + policy.retryMaxAttempts), observedAt: now, reason: result.reason }
    }
    if (result.kind === 'reattachable' && current?.nativeActor?.frontendControl && current.nativeHandle?.kind === 'provider') {
      receipt.nativeTarget ??= structuredClone(current.nativeHandle)
    }
    const frontendObservation = result.kind === 'reattachable' && receipt.trigger !== 'input' && current?.nativeActor?.frontendControl &&
      current.nativeHandle?.kind === 'provider' && matchesProviderNativeSessionTarget(receipt.nativeTarget, current.nativeHandle)
    if (frontendObservation && !receipt.intentOperationId && (!receipt.supervision || receipt.supervision.attemptCount === 0)) {
      receipt.supervision = { ...receipt.supervision, phase: 'observing', activeAttemptOperationId: receipt.operationId,
        attemptCount: 1, attemptLimit: receipt.supervision?.attemptLimit ?? 1 + policy.retryMaxAttempts,
        observedAt: now, reason: 'original-frontend' }
      delete receipt.supervision.nextAttemptAt
    } else if (result.kind === 'reattachable' && receipt.supervision?.attemptCount === 0) {
      receipt.supervision = { ...receipt.supervision, phase: 'settled', reason: 'original-run-reattached', observedAt: now }
      delete receipt.supervision.nextAttemptAt
    }
    if (current) {
      await assertPolicyLifecycle()
      const waitingForAuthor = receipt.launchInput?.delivery === 'post-launch' && receipt.errorCode === 'AGENT_INPUT_AUTHORIZATION_REQUIRED'
      try {
        current = await ports.sessions.updateExactAgentSession(current.agentSessionId, current.run, value => {
          assertStartupObservation(value)
          if (result.kind === 'pending' && result.reason === 'start-capacity') assertStartupStartState(value)
          assertPolicyDecision(value)
          absenceChanged = false
          reusedObservation = undefined
          const latest = value.continuityOperations?.[receipt.operationId]
          if (latest?.action === 'restart' && receipt.action !== 'restart') throw new AgentMuxError(
            'The original operation is an explicit restart. Its receipt and original request are kept.', 'AGENT_CONTINUITY_SUPERSEDED')
          if (latest?.supervision?.phase === 'cancelled' && latest.supervision.attemptCount === 0) return value
          // A competing observer cannot demote the same admitted or bound Start to its local
          // lifecycle-busy result. The durable original operation remains the reconciliation owner.
          if (latest?.supervision && ((latest.kind === 'starting' && result.kind === 'conflict') ||
              latest.newRun && sameRun(latest.newRun, value.run) && !receipt.newRun)) return value
          // Admission was evaluated again against the original Run and held
          // policy. A fresh observer of an unchanged pause doesn't own a Start.
          if (reevaluatedPolicy?.trigger === 'startup' && reevaluatedPolicy.inputEpoch === receipt.inputEpoch &&
              !prior && !latest && result.kind === 'pending' &&
              result.reason === reevaluatedPolicy.reason && result.nextActionAt === undefined &&
              (result.evidence.kind === 'run-ended' && reevaluatedPolicy.evidence.kind === 'run-ended' &&
                result.evidence.state === reevaluatedPolicy.evidence.state ||
                result.evidence.kind === 'run-missing' && reevaluatedPolicy.evidence.kind === 'run-missing') &&
              !receipt.error && isDeepStrictEqual(reevaluatedPolicy.policy, receipt.policy) &&
              authoredExecutor && isDeepStrictEqual(
                readContinuityExecutor(value.continuityExecutors, reevaluatedPolicy.operationId), authoredExecutor)) {
            reusedObservation = reevaluatedPolicy
            return value
          }
          if (result.kind === 'unavailable' && result.reason === 'native-conversation-absent') {
            // Identity capture can commit while Run status or this exact Store update waits.
            // Fence the fact against the same value the receipt would replace, not an earlier read.
            const provider = ports.providers.providers.get(value.providerId).catalog
            if (!agentSessionHasNoNativeConversation(value, {
              durabilityConfirmed: !ports.sessions.registry.isDurabilityUnconfirmed(value.agentSessionId),
              managedIdentityChannel: provider.hookStrategy.kind === 'native' && provider.hookStrategy.installation !== 'unmanaged',
              acceptedInputBytes: run?.acceptedInputBytes
            })) {
              absenceChanged = true
              return value
            }
            // A pure startup re-observes facts; it does not author another recovery action.
            // Select only after the current absence guard, inside the original Store fence.
            if (!prior && !latest && input.trigger === 'startup' && !receipt.standingIntent &&
                !receipt.intentOperationId && !receipt.launchInput && !receipt.messageInput && authoredExecutor) {
              const sameObservation = (saved: AgentMuxContinuityOperation) => saved.agentSessionId === value.agentSessionId &&
                saved.trigger === 'startup' && saved.kind === 'unavailable' && saved.reason === 'native-conversation-absent' &&
                sameRun(saved.previousRun, value.run) && !saved.action && !saved.intentOperationId && !saved.supervision &&
                !saved.standingIntent && !saved.launchInput && !saved.messageInput && !saved.newRun && !saved.frontendReconnect &&
                !saved.initializationRecovery && !saved.resolution && !saved.moteMainEntry &&
                saved.timingOverride === receipt.timingOverride && isDeepStrictEqual(saved.policy, receipt.policy) &&
                isDeepStrictEqual(continuityExecutorEntries(value.continuityExecutors)?.[saved.operationId], authoredExecutor)
              const pointed = value.continuity && value.continuityOperations?.[value.continuity.operationId]
              reusedObservation = pointed && sameObservation(pointed) ? pointed
                : Object.values(value.continuityOperations ?? {}).find(sameObservation)
              if (reusedObservation) return value
            }
          }
          const supervision = frontendObservation && latest?.supervision?.attemptCount === 0 &&
            !['cancelled', 'settled'].includes(latest.supervision.phase)
            ? { ...latest.supervision, phase: 'observing' as const, activeAttemptOperationId: receipt.operationId,
              attemptCount: 1, observedAt: now, reason: 'original-frontend' }
            : (result.kind === 'pending' || result.kind === 'reattachable') && latest?.supervision?.attemptCount === 0 &&
                (latest.supervision.phase === 'observing' || latest.supervision.phase === 'paused')
              ? result.kind === 'reattachable'
                ? { ...latest.supervision, phase: 'settled' as const, observedAt: now, reason: 'original-run-reattached' }
                : { ...latest.supervision, phase: result.nextActionAt === undefined ? 'paused' as const : 'observing' as const,
                  observedAt: now, reason: result.reason }
              : latest?.supervision ?? receipt.supervision
          const supersededInput = result.kind === 'conflict' && result.reason === 'session-run-changed' &&
            receipt.launchInput && !sameRun(value.run, receipt.previousRun)
          if (supersededInput && latest && (!beforeRecoveryStart(latest) || !isDeepStrictEqual(latest, prior))) return value
          const launchInput = originalLaunch(value), messageInput = originalMessage(value)
          if (waitingForAuthor && latest?.kind === 'resumed' && latest.errorCode !== receipt.errorCode &&
              latest.launchInput?.delivery === 'post-launch' && latest.launchInput.state !== 'prepared') return value
          const next = { ...structuredClone(receipt), ...resumedFacts(value),
            ...(latest?.recoveryDelivery ? { recoveryDelivery: latest.recoveryDelivery } : {}),
            ...(launchInput ? { launchInput } : {}), ...(messageInput ? { messageInput } : {}),
            ...(supervision ? { supervision } : {}) }
          clearSettledInputAuthorizationError(next)
          const keepCurrent = supersededInput || preservesScheduledRecovery(value.continuity, next)
          return { ...retainExecutor(value), ...(keepCurrent ? {} : { continuity: next }),
            continuityOperations: { ...value.continuityOperations, [receipt.operationId]: next } }
        })
        const saved = current.continuityOperations?.[receipt.operationId]
        if (waitingForAuthor && saved) receipt = structuredClone(saved)
        startupObservation = undefined
        retainedIdleBasis = undefined
        if (current.continuity?.operationId === receipt.operationId) reevaluatedPolicy = undefined
        if (!absenceChanged && !reusedObservation) ports.events.publishSession(current)
      } catch (error) {
        reusedObservation = undefined
        if (receipt.launchInput?.state === 'prepared' && !receipt.launchInput.launchPlan &&
            await supersededBeforeStart(error)) return performAgentContinuity(context, input, intentOperationId, inputContextSource, captured)
        if (error instanceof AgentMuxError && ['AGENT_PROMPT_OPERATION_CONFLICT', 'AGENT_CONTINUITY_EXECUTOR_CONFLICT', 'AGENT_CONTINUITY_SUPERSEDED'].includes(error.code)) throw error
        if (result.kind === 'unavailable' && result.reason === 'native-conversation-absent' && error instanceof AgentMuxError && error.code === 'STALE_AGENT_SESSION') {
          // A rejected Store fence cannot certify absence from this old Session snapshot.
          return await performAgentContinuity(context, input, intentOperationId, inputContextSource, captured)
        }
        receipt.error = `Continuity receipt persistence is unconfirmed. ${error instanceof Error ? error.message : String(error)}`
        ports.events.publisher.publish({ type: 'agent-error', agentSessionId: input.agentSessionId, code: 'AGENT_CONTINUITY_RECEIPT_UNCONFIRMED',
          message: receipt.error, evidence: { source: 'agentmux', run: input.expectedRun, observedAt: now } })
      }
    }
    if (absenceChanged) return await performAgentContinuity(context, input, intentOperationId, inputContextSource, captured)
    if (reusedObservation) return { ...result, continuity: structuredClone(reusedObservation) }
    const cancelledWaiting = current?.continuityOperations?.[receipt.operationId]
    if (cancelledWaiting?.supervision?.phase === 'cancelled' && cancelledWaiting.supervision.attemptCount === 0) {
      return { kind: 'pending', agentSessionId: input.agentSessionId, previousRun: { ...input.expectedRun }, reason: 'intent-cancelled',
        evidence: result.evidence.kind === 'provider-native' ? result.evidence.previousRun : { kind: 'run-unknown', observedAt: now, message: 'The original waiting recovery was cancelled.' },
        continuity: structuredClone(cancelledWaiting) }
    }
    if (current?.continuityOperations?.[receipt.operationId]?.recoveryDelivery) receipt.recoveryDelivery = structuredClone(current.continuityOperations[receipt.operationId]!.recoveryDelivery!)
    if (current?.continuityOperations?.[receipt.operationId]?.launchInput) receipt.launchInput = structuredClone(current.continuityOperations[receipt.operationId]!.launchInput!)
    if (current?.continuityOperations?.[receipt.operationId]?.messageInput) receipt.messageInput = structuredClone(current.continuityOperations[receipt.operationId]!.messageInput!)
    if (current?.continuityOperations?.[receipt.operationId]?.supervision) receipt.supervision = structuredClone(current.continuityOperations[receipt.operationId]!.supervision!)
    if (current) Object.assign(receipt, structuredClone(resumedFacts(current)))
    supervisor.schedule(input, receipt, current ?? undefined, context.author?.assertCurrent)
    return { ...result, ...((result.kind === 'resumed' || result.kind === 'reattachable') && current ? { session: ports.events.projectSession(current) } : {}), continuity: structuredClone(receipt) }
  }
  const recordKnownSupervisedStart = async (error: unknown): Promise<AgentMuxAgentContinuityResult | null> => {
    if (!receipt.supervision && !receipt.intentOperationId) return null
    const canonical = await ports.sessions.store.readMetadata(input.agentSessionId), known = canonical?.continuityOperations?.[input.operationId]
    if (!canonical || !known?.newRun || !sameRun(known.newRun, canonical.run)) return null
    current = canonical
    receipt = structuredClone(known)
    if (error instanceof AgentMuxError) receipt.errorCode = error.code
    receipt.error = error instanceof Error ? error.message : String(error)
    return await record({ kind: 'resumed', session: ports.events.projectSession(canonical), previousRun: receipt.previousRun, run: known.newRun,
      evidence: { kind: 'provider-native', providerId: canonical.providerId, nativeSessionId: canonical.nativeHandle!.sessionId,
        previousRun: receipt.evidence as import('./continuity-contract.js').AgentMuxAgentContinuityRunEvidence } }, receipt.reason)
  }
  const pendingResult = (reason: import('./continuity-contract.js').AgentMuxContinuityPendingReason,
    evidence: AgentMuxAgentContinuityRunEvidence, nextActionAt?: number): Extract<AgentMuxAgentContinuityResult, { kind: 'pending' }> => ({
      kind: 'pending', agentSessionId: input.agentSessionId, previousRun: { ...input.expectedRun }, reason, evidence,
      ...(nextActionAt === undefined ? {} : { nextActionAt }) })
  const pending = (...args: Parameters<typeof pendingResult>) => record(pendingResult(...args))
  if (prior?.requestDigest && prior.reason === 'input-before-start' && prior.kind === 'pending' && prior.launchInput &&
      !(reservation?.kind === 'resume' && reservation.preparedSession?.continuity?.operationId === prior.operationId)) {
    return { ...pendingResult('input-before-start', prior.evidence as AgentMuxAgentContinuityRunEvidence), continuity: structuredClone(prior) }
  }
  if (prior?.reason === 'input-before-start' && prior.messageInput) {
    // A stopped or superseded wait and a settled launch claim remain readable under their original recovery.
    const held = () => ({ ...pendingResult('input-before-start', prior.evidence as AgentMuxAgentContinuityRunEvidence), continuity: structuredClone(prior) })
    if (!input.messageInputRef) return held()
    try {
      const original = await ports.input.prepareContinuityMessage(prior.messageInput.ref, prior.messageInput.lifecycleOperationId)
      if (original.plan) return held()
    } catch (error) {
      if (error instanceof AgentMuxError && ['AGENT_INPUT_WAIT_STOPPED', 'AGENT_INPUT_WAIT_GENERATION_STALE'].includes(error.code)) return held()
      throw error
    }
    clearFailure()
  }
  const parkIdlePredecessor = (kind: 'expired' | 'ineligible' | 'unverified', evidence: AgentMuxAgentContinuityRunEvidence) => {
    // This backend has not attempted a Start. Only preflight facts belong to the discarded preparation.
    if (isAutomaticStartupBackend(receipt) && !receipt.intentOperationId) {
      delete receipt.previousInput
      delete receipt.interruption
      delete receipt.interruptedWorking
      delete receipt.recoveryInputs
    }
    if (kind !== 'unverified') return pending(kind === 'expired' ? 'idle-window-expired' : 'idle-unknown', evidence)
    const queued = startupObservation?.receipt
    if (queued?.reason === 'provider-unverified' && queued.evidence.kind === evidence.kind &&
        queued.error === receipt.error && queued.errorCode === receipt.errorCode &&
        isDeepStrictEqual(queued.storageCapacity, receipt.storageCapacity)) {
      return { ...pendingResult('provider-unverified', queued.evidence), continuity: structuredClone(queued) }
    }
    if (!queued && prior) receipt.rechecks++
    const next = !queued && receipt.rechecks < policy.recheckMaxAttempts ? Date.now() + policy.recheckIntervalMs : undefined
    return pending('provider-unverified', evidence, next)
  }
  if (current && !sameRun(current.run, input.expectedRun)) {
    if (prior?.newRun && sameRun(prior.newRun, current.run) && prior.kind === 'resumed') {
      await lifecycle.settleContinuityMessageInput(receipt, { outcome: 'launch-carried', run: current.run })
      if (prior.launchInput?.delivery === 'post-launch' && !['terminal-confirmed', 'native-admitted'].includes(prior.launchInput.state)) {
        current = await reconciler.settleContinuityPostLaunchInput(current, input.operationId, context.author)
        receipt = structuredClone(current.continuityOperations?.[input.operationId] ?? receipt)
      }
      return record({ kind: 'resumed', session: ports.events.projectSession(current), previousRun: { ...input.expectedRun }, run: { ...current.run },
        evidence: { kind: 'provider-native', providerId: current.providerId,
          nativeSessionId: current.nativeHandle?.sessionId ?? '', previousRun: prior.evidence as import('./continuity-contract.js').AgentMuxAgentContinuityRunEvidence } }, prior.reason)
    }
    return record({ kind: 'conflict', agentSessionId: input.agentSessionId, previousRun: { ...input.expectedRun },
      currentRun: { ...current.run }, reason: 'session-run-changed', evidence: { kind: 'agent-session-store' } })
  }
  if (prior?.supervision?.phase === 'cancelled' && prior.supervision.attemptCount === 0) {
    return { kind: 'pending', agentSessionId: input.agentSessionId, previousRun: { ...input.expectedRun }, reason: 'intent-cancelled',
      evidence: { kind: 'run-unknown', observedAt: now, message: 'The original waiting recovery was explicitly cancelled.' }, continuity: structuredClone(prior) }
  }
  const lifecycleId = agentLifecycleOperationIdentity('resume', input.agentSessionId, input.operationId)
  const exactPreparedStart = reservation?.kind === 'resume' && reservation.operationId === lifecycleId &&
    reservation.preparedSession?.continuity?.operationId === input.operationId
  const originalStart = prior && (exactPreparedStart || prior.kind === 'starting' || prior.reason === 'operation-unconfirmed') ? prior : undefined
  const waitForOriginalStart = (evidence: AgentMuxAgentContinuityRunEvidence) => {
    receipt.rechecks++
    return pending('operation-unconfirmed', evidence,
      receipt.rechecks < policy.recheckMaxAttempts ? now + policy.recheckIntervalMs : undefined)
  }
  const reconcileOriginalStart = async (original: AgentMuxContinuityOperation, evidence: AgentMuxAgentContinuityRunEvidence) => {
    let unconfirmed = !original.frontendReconnect && !original.initializationRecovery
    try {
      const prepared = exactPreparedStart ? reservation : await ports.sessions.store.loadResumeCorrelation(input.agentSessionId, lifecycleId)
      if (prepared?.kind === 'resume' && prepared.preparedSession?.continuity?.operationId === input.operationId) {
        // The original Start is reconciled even when its old Run can no longer be read.
        unconfirmed = true
        const recovered = await lifecycle.completePreparedResume(prepared, context.author)
        if (recovered) {
          current = ports.sessions.registry.get(input.agentSessionId)
          const completed = recovered.continuityOperations?.[input.operationId]
          if (completed?.launchInput?.delivery === 'post-launch') receipt = structuredClone(completed)
          return record({ kind: 'resumed', session: ports.events.projectSession(current),
            previousRun: { ...input.expectedRun }, run: { ...current.run }, evidence: { kind: 'provider-native', providerId: current.providerId,
              nativeSessionId: current.nativeHandle!.sessionId, previousRun: evidence } }, recovered.continuity?.reason ?? original.reason)
        }
      }
    } catch (error) {
      unconfirmed = true
      const known = await recordKnownSupervisedStart(error)
      if (known) return known
      recordFailure(error, error instanceof AgentMuxError ? error.code : 'AGENT_CONTINUITY_UNCONFIRMED')
    }
    if (unconfirmed) return waitForOriginalStart(evidence)
  }
  if (current && originalStart && (exactPreparedStart || originalStart.kind === 'starting' ||
      !originalStart.frontendReconnect && !originalStart.initializationRecovery &&
      (originalStart.evidence.kind === 'run-ended' || originalStart.evidence.kind === 'run-missing'))) {
    const evidence = originalStart.evidence
    const originalEvidence = 'observedAt' in evidence && evidence.kind !== 'user-retired' ? evidence
      : { kind: 'run-unknown' as const, observedAt: now, message: 'The original Start is awaiting its receipt.' }
    return await reconcileOriginalStart(originalStart, originalEvidence) ?? waitForOriginalStart(originalEvidence)
  }
  let run: AgentMuxRun | null = null
  if (current) {
    try { const observed = retainedRun ?? await status(current.run.runId); ports.runtime.assertAgentRun(current, observed); run = ports.events.projectRun(observed, current) }
    catch (error) {
      if (error instanceof AgentMuxError && error.code === 'AGENT_SESSION_RUN_MISMATCH') return record({
        kind: 'conflict', agentSessionId: input.agentSessionId, previousRun: { ...input.expectedRun },
        reason: 'session-run-changed', evidence: { kind: 'agent-session-store' } })
      if (!(error instanceof AgentMuxError && error.code === 'CTXMUX_run_not_found')) {
        const evidence = { kind: 'run-unknown' as const, observedAt: now, message: error instanceof Error ? error.message : String(error) }
        if (originalStart) {
          const retained = originalStart.evidence.kind === 'run-running' ? originalStart.evidence : evidence
          return await reconcileOriginalStart(originalStart, retained) ?? waitForOriginalStart(retained)
        }
        if (prior) receipt.rechecks++
        const next = receipt.rechecks < policy.recheckMaxAttempts ? now + policy.recheckIntervalMs : undefined
        return pending('runtime-unverified', evidence, next)
      }
    }
  }
  const evidence = run?.state === 'running' ? { kind: 'run-running' as const, observedAt: run.observedAt }
    : run ? { kind: 'run-ended' as const, state: run.state as 'exited' | 'interrupted', observedAt: run.observedAt }
    : { kind: 'run-missing' as const, observedAt: now }
  const catalog = current ? ports.providers.providers.get(current.providerId).catalog : null
  let admission: ReturnType<typeof agentContinuityAdmission> | undefined
  // Core's one answer to "does Core hold a native conversation to continue here". An ended Run with
  // none is a final fact for this operation; it replaces only automatic admission, never the
  // authorization checks of a supervised or standing source.
  const nativeConversationAbsent = Boolean(current && run?.state !== 'running' && catalog?.resumeStrategy.kind === 'provider-native' &&
    agentSessionHasNoNativeConversation(current, { durabilityConfirmed: !ports.sessions.registry.isDurabilityUnconfirmed(current.agentSessionId),
      managedIdentityChannel: catalog.hookStrategy.kind === 'native' && catalog.hookStrategy.installation !== 'unmanaged',
      acceptedInputBytes: run?.acceptedInputBytes }))
  if (current && run?.state !== 'running') {
    // Input bound to the original actor is never a successor's launch prompt.
    if (prior?.initializationRecovery && prior.launchInput?.key && !prior.newRun) throw new AgentMuxError(
      'This input is bound to the original Run. Check its original receipt. A separate recovery can continue the Session without replaying it.',
      'AGENT_CONTINUITY_SUPERSEDED')
    if (prior?.kind === 'reattachable' && prior.frontendReconnect?.frontendId) throw new AgentMuxError(
      'The original frontend reconnection completed. This ended Run needs a new explicit recovery operation.', 'AGENT_CONTINUITY_SUPERSEDED', undefined,
      { disposition: 'not_applied', confirmedInputBytes: null })
    if (receipt.trigger === 'manual' && receipt.intentOperationId && receipt.frontendReconnect) {
      // A frontend-only operation cannot turn into a native backend Start if
      // its Run ends or becomes unobservable after admission.
      return waitForOriginalStart(evidence)
    }
    if (originalStart) {
      const reconciled = await reconcileOriginalStart(originalStart, evidence)
      if (reconciled) return reconciled
    }
    if (receipt.intentOperationId) {
      const root = current.continuityOperations?.[receipt.intentOperationId]
      if (!root?.supervision || root.supervision.activeAttemptOperationId !== receipt.operationId ||
        ['cancelled', 'settled', 'paused'].includes(root.supervision.phase) || !matchesProviderNativeSessionTarget(root.nativeTarget, current.nativeHandle)) {
        throw new AgentMuxError('The original recovery intent no longer authorizes this attempt.', 'AGENT_CONTINUITY_SUPERSEDED')
      }
      admission = nativeConversationAbsent ? undefined : { kind: 'resume', reason: 'supervised-retry', interruptedWorking: false }
    } else if (standing) {
      assertStanding(await ports.sessions.store.readFuturePromptIntent(current.agentSessionId, standing.intentId), current)
      admission = nativeConversationAbsent ? undefined : { kind: 'resume', reason: 'standing-intent', interruptedWorking: false }
    } else if (!nativeConversationAbsent) admission = agentContinuityAdmission({ session: current, trigger: receipt.trigger, policy,
      admittedAt: receipt.admittedAt, now, ...(receipt.timingOverride ? { timingOverride: receipt.timingOverride } : {}) })
    if (receipt.trigger === 'startup' && admission?.kind === 'pending' && admission.reason === 'idle-unknown') {
      endedInputBytes = run?.acceptedInputBytes
      const basis = startupIdlePredecessor(current, endedInputBytes)
      if (basis) {
        const observed = await observeIdlePredecessor(basis, current)
        if (observed.kind !== 'confirmed') return parkIdlePredecessor(observed.kind, evidence)
        confirmedCompletion = observed.evidence
        resumedIdleAt = basis.observedAt
        retainedIdleBasis = basis
        admission = agentContinuityAdmission({ session: current, trigger: receipt.trigger, policy,
          admittedAt: receipt.admittedAt, now: Date.now(), resumedIdleAt })
      }
    }
    if (admission?.kind === 'pending') return pending(admission.reason, evidence, admission.nextActionAt)
  }
  const handle = current?.nativeHandle
  const canProbe = run?.state !== 'running' && catalog?.resumeStrategy.kind === 'provider-native' &&
    handle?.kind === 'provider' && handle.providerId === current?.providerId &&
    (catalog.resumeStrategy.locator !== 'transcript-path' || Boolean(handle.transcriptPath))
  let capability: AgentCapabilitySnapshot | null = null
  let capabilityContext: { workspacePath: string; env: Record<string, string> } | undefined
  let launchExecutable: string | undefined
  if (canProbe && current) {
    try {
      await ports.runtime.prepareExecutionEnvironment?.()
      receipt.evidence = evidence
      receipt.nativeTarget = structuredClone(handle!)
      // All attempts share only the root's private logical invocation source.
      // Generated Hook credentials and the first input remain attempt-owned.
      // Current target-owned configuration is independently authoritative. A bad
      // private record must not close that original Host owner's recovery path.
      const bound = boundExecutorSource(current)
      const executor = bound
        ? { providerId: current.providerId, executorId: current.executorId, source: bound }
        : readContinuityExecutor(current.continuityExecutors, executorRoot) ?? authoredExecutor
      if (!executor || executor.providerId !== current.providerId || executor.executorId !== current.executorId) throw unconfirmedContinuityExecutor()
      const { commandOverride: _command, args: _args, env: _env, ...rest } = input
      const originalInput: AgentMuxAgentContinuityInput = rest
      if (executor.source === 'host') {
        if (!ports.executors.hostExecutorOwner && (current.creation?.executorRevision || !ports.executors.sessionExecutorConfiguration)) throw unconfirmedContinuityExecutor()
        input = await ports.executors.sessionExecutorOptions(current, originalInput)
      } else if (executor.source === 'creation') input = await ports.executors.sessionExecutorOptions(current, originalInput)
      else input = executor.source === 'sdk' ? { ...originalInput, ...structuredClone(executor.options) } : originalInput
      const oldInput = current?.promptCompletionAdmission
      receipt.previousInput = { scope: 'typed-prompt', outcome: !oldInput ? 'none' : current && agentPromptNotApplied(current) ? 'not-applied'
        : oldInput.transport === 'launch' ? 'unknown'
        : oldInput.acknowledged ? oldInput.transport === 'native' ? oldInput.native.outcome === 'admitted' ? 'native-admitted' : 'unknown' : 'terminal-confirmed' : 'unknown',
        ...(oldInput?.inputKey ? { key: structuredClone(oldInput.inputKey) } : {}) }
      // Restore the original conversation independently of any new automatic input.
      // Freeze old-writer evidence before resume can create an initial-idle predecessor.
      if (!receipt.interruption && !receipt.intentOperationId) {
        const provider = ports.providers.providers.get(current.providerId)
        const source = !confirmedCompletion && provider.readPromptExecutionEvidence && !(handle?.kind === 'provider' && handle.transcriptPath)
          ? await recoveryNativeContext(current, retainedRun).catch(() => null) : undefined
        receipt.interruption = await inspectAgentSessionInterruption(current, provider, policy, [],
          Date.now(), confirmedCompletion, source)
      }
      receipt.interruptedWorking = !receipt.intentOperationId && receipt.interruption?.state === 'interrupted'
      if (!prior?.recoveryInputs) receipt.recoveryInputs = { reminder: '',
        continuation: receipt.trigger !== 'input' && receipt.interruptedWorking && policy.continuationEnabled ? DEFAULT_AGENT_CONTINUITY_CONTINUATION : '' }
      const originalPrompt = receipt.launchInput?.prompt ?? (catalog!.promptDelivery === 'post-launch-only' ||
        receipt.messageInput?.admissionIntent.kind === 'native-conversation' ? '' : receipt.messageInput?.prompt) ?? ''
      const { plan } = lifecycle.buildResumePlan(current, input, originalPrompt || undefined)
      launchExecutable = plan.command
      capabilityContext = { workspacePath: current.workspacePath, env: terminalEnvironment(plan.env) }
      capability = await ports.providers.probeAgent(current.providerId, plan.command, capabilityContext)
      // This fresh observation replaces the previous preflight failure for this attempt.
      // Other operation receipts and failures after an admitted Start remain intact.
      clearFailure()
    } catch (error) {
      recordFailure(error)
      if (prior) receipt.rechecks++
      return pending('provider-unverified', evidence, receipt.rechecks < policy.recheckMaxAttempts ? now + policy.recheckIntervalMs : undefined)
    }
  }
  const decision = decideAgentSessionContinuity({ agentSessionId: input.agentSessionId,
    hostId: current?.hostId ?? retirement?.hostId ?? 'local', expectedRun: input.expectedRun, observedAt: now,
    session: current ? ports.events.projectSession(current) : null, retirement: retirement ? { agentSessionId: retirement.agentSessionId, hostId: retirement.hostId, run: { ...retirement.run }, source: retirement.source, observedAt: retirement.observedAt } : null,
    run, catalog, capability, ...(launchExecutable === undefined ? {} : { launchExecutable }), nativeConversationAbsent })
  if (decision.kind === 'reattachable' && current) {
    if (prior && (prior.errorCode === 'AGENT_NOT_FOUND' || ['provider-unavailable', 'provider-unverified'].includes(prior.reason))) {
      clearFailure()
    }
    const provider = ports.providers.providers.get(current.providerId)
    await ports.terminal.ensureTerminalFrontendObservation(current)
    const frontend = ports.terminal.readFrontendObservation(current.agentSessionId)
    const initialization = frontend && sameRun(frontend.run, current.run) ? frontend.initialization : undefined
    const initializedTarget = initialization?.phase === 'ready' && initialization.native.state === 'confirmed' &&
      current.nativeHandle?.kind === 'provider' && current.nativeHandle.providerId === current.providerId &&
      current.nativeHandle.sessionId === initialization.native.sessionId
    const managedInput = current.nativeActor?.initializationControl && receipt.trigger === 'input' && !receipt.newRun &&
      receipt.launchInput?.state === 'prepared' && !receipt.launchInput.key && !receipt.launchInput.launchPlan
    if (receipt.initializationRecovery || managedInput || initialization && !initializedTarget || current.nativeActor?.initializationControl && !initializedTarget) {
      try {
        const actor = current.nativeActor, original = receipt.initializationRecovery
        if (!actor?.initializationControl || !provider.reconnectTerminalFrontend || !run?.pid ||
          original && (original.actorId !== actor.actorId || original.lifecycleOperationId !== actor.lifecycleOperationId || !sameRun(original.run, current.run)) ||
          initialization && initialization.lifecycleOperationId !== actor.lifecycleOperationId) throw new AgentMuxError(
          'The original initialization control or lifecycle is unconfirmed. The backend and input are retained.', 'AGENT_TERMINAL_FRONTEND_UNCONFIRMED')
        const exact = await reconciler.exactRecoverySession(current)
        if (!exact) return pending('intent-cancelled', evidence)
        current = exact
        if (!original && (!frontend || !initialization)) return pending('provider-unverified', evidence)
        receipt.initializationRecovery ??= { actorId: actor.actorId, lifecycleOperationId: actor.lifecycleOperationId, run: { ...current.run },
          previousFrontendId: frontend!.frontendId, outputAfterByte: run.latestOutputBytes,
          observation: parseTerminalFrontendObservation((({ run: _run, ...value }) => value)(frontend!)) }
        // Freeze the actual destination before waiting. Late readiness and the live
        // caller then settle the same post-launch claim, even after a Core restart.
        if (managedInput && receipt.launchInput && (!prior || prior.kind === 'pending')) {
          receipt.launchInput.delivery = 'post-launch'
          receipt.launchInput.lifecycleOperationId = actor.lifecycleOperationId
          bindContinuityLaunchInput(receipt, current.run)
        }
        let next = initialization ? receipt.initializationRecovery.observation = parseTerminalFrontendObservation(
          (({ run: _run, ...value }) => value)(frontend!)) : receipt.initializationRecovery.observation
        if (!initialization || next.initialization?.phase !== 'ready') {
          const explicit = input.trigger === 'manual' || input.trigger === 'input'
          if (!explicit && policy.activeRecovery === 'manual') return pending('active-manual', evidence)
          if (!explicit && prior?.supervision?.phase === 'paused' && prior.rechecks >= policy.recheckMaxAttempts &&
            next.initialization?.phase === 'failed') return pending('provider-unverified', evidence)
          // This invokes only the original actor reconciler. The Provider owns
          // whether its preflight was not applied or its native promise must be joined.
          const admitted = await pending('operation-unconfirmed', evidence)
          if (admitted.kind === 'pending' && admitted.reason === 'intent-cancelled') return admitted
          const runtime = await ports.runtime.requireCurrentAgentRun(current)
          if (runtime.state.type !== 'running' || !runtime.pid) return pending('runtime-unverified', evidence)
          next = await reconciler.recoverOriginalFrontend(current, runtime, { operationId: receipt.operationId,
            expectedFrontendId: receipt.initializationRecovery.previousFrontendId,
            target: { kind: 'initialization', lifecycleOperationId: receipt.initializationRecovery.lifecycleOperationId } })
          if (next.initialization?.lifecycleOperationId !== actor.lifecycleOperationId) throw new AgentMuxError(
            'The Provider initialization reply belongs to another original lifecycle.', 'AGENT_TERMINAL_FRONTEND_UNCONFIRMED')
          receipt.initializationRecovery.observation = next
        }
        if (next.initialization?.phase !== 'ready' || next.initialization.native.state !== 'confirmed') {
          receipt.rechecks++
          if (next.initialization?.failure) {
            clearFailure()
            receipt.error = next.initialization.failure.message
            if (next.initialization.failure.code !== undefined) receipt.errorCode = String(next.initialization.failure.code)
          }
          return pending(next.initialization?.phase === 'failed' ? 'provider-unverified' : 'operation-unconfirmed', evidence,
            receipt.rechecks < policy.recheckMaxAttempts ? now + policy.recheckIntervalMs : undefined)
        }
        const observed = await pending('operation-unconfirmed', evidence)
        if (observed.kind === 'pending' && observed.reason === 'intent-cancelled') return observed
        const runtime = await ports.runtime.requireCurrentAgentRun(current)
        const exactReady = await reconciler.exactRecoverySession(current, receipt.operationId)
        if (!exactReady) return pending('intent-cancelled', evidence)
        current = await reconciler.bindInitializedNativeSession(exactReady, runtime, next)
        receipt.nativeTarget = structuredClone(current.nativeHandle as NonNullable<AgentMuxContinuityOperation['nativeTarget']>)
        const dispatch = await reconciler.exactRecoverySession(current, receipt.operationId)
        if (!dispatch) return pending('intent-cancelled', evidence)
        current = await ports.input.continueInitialInput(dispatch, runtime, () => reconciler.assertRecoveryInputCurrent(dispatch, receipt.operationId))
        for (const operation of Object.values(current.continuityOperations ?? {})) if (operation.launchInput?.key?.expectedRun.runId === current.run.runId &&
          operation.launchInput.delivery === 'post-launch') current = await reconciler.settleContinuityPostLaunchInput(current, operation.operationId,
            operation.operationId === input.operationId ? context.author : undefined)
        if (next.state === 'attached' || receipt.supervision?.attemptCount === 0) {
          if (next.state === 'attached') current = await reconciler.acceptRecoveredFrontend(current, runtime, next, receipt.initializationRecovery.outputAfterByte)
          clearFailure()
          return record({ ...decision, session: ports.events.projectSession(current) }, 'initialization-ready')
        }
        if (next.state !== 'detached' || next.backendState !== 'running') return pending('operation-unconfirmed', evidence,
          receipt.rechecks < policy.recheckMaxAttempts ? now + policy.recheckIntervalMs : undefined)
        if (prior?.kind === 'reattachable' && prior.reason === 'initialization-ready' && !receipt.frontendReconnect) throw new AgentMuxError(
          'The original initialization already completed. A later frontend exit needs a new explicit recovery operation.', 'AGENT_CONTINUITY_SUPERSEDED')
        receipt.frontendReconnect ??= { previousFrontendId: next.frontendId, outputAfterByte: runtime.latestOutputBytes,
          operationId: 'initial-frontend-' + createHash('sha256').update(JSON.stringify([receipt.operationId, actor.actorId,
            actor.lifecycleOperationId, current.run, next.frontendId, current.nativeHandle])).digest('base64url') }
        const frontendAdmission = await pending('operation-unconfirmed', evidence)
        if (frontendAdmission.kind === 'pending' && frontendAdmission.reason === 'intent-cancelled') return frontendAdmission
      } catch (error) {
        recordFailure(error, error instanceof AgentMuxError ? error.code : 'AGENT_TERMINAL_FRONTEND_UNCONFIRMED')
        receipt.rechecks++
        return pending('operation-unconfirmed', evidence,
          receipt.rechecks < policy.recheckMaxAttempts ? now + policy.recheckIntervalMs : undefined)
      }
    }
    const automaticFrontend = !['manual', 'input'].includes(receipt.trigger) && frontend && sameRun(frontend.run, current.run) &&
      frontend.state === 'detached' && frontend.backendState === 'running' && typeof frontend.exitCode === 'number' && frontend.exitCode !== 0
    if (current.nativeActor?.frontendControl && provider.reconnectTerminalFrontend && (receipt.trigger === 'manual' || receipt.frontendReconnect) &&
      !receipt.frontendReconnect && (!frontend || frontend.state === 'unknown')) return pending('provider-unverified', evidence)
    if (current.nativeActor?.frontendControl && provider.reconnectTerminalFrontend &&
      ((receipt.trigger === 'manual' || automaticFrontend) && frontend?.state === 'detached' || receipt.frontendReconnect)) {
      if (automaticFrontend && !receipt.frontendReconnect) {
        const lifecycle = await ports.sessions.store.readLifecycleReservation(current.agentSessionId)
        if (lifecycle?.kind === 'stop' && sameRun(lifecycle.expectedRun, current.run)) return pending('intent-cancelled', evidence)
      }
      try {
        const target = current.nativeHandle
        if (target?.kind !== 'provider' || target.providerId !== current.providerId || !run?.pid) throw new AgentMuxError(
          'The exact original native thread is not confirmed. The backend and retained Session remain available.', 'AGENT_TERMINAL_FRONTEND_UNCONFIRMED')
        if (!receipt.frontendReconnect) receipt.nativeTarget = structuredClone(target)
        else if (!matchesProviderNativeSessionTarget(receipt.nativeTarget, target)) throw new AgentMuxError(
          'The original frontend recovery native target changed. Its original operation and input are retained.', 'AGENT_TERMINAL_FRONTEND_UNCONFIRMED')
        if ((automaticFrontend || receipt.trigger === 'manual') && !receipt.supervision && !receipt.intentOperationId) receipt.supervision = {
          phase: 'observing', activeAttemptOperationId: receipt.operationId, attemptCount: 1,
          attemptLimit: Math.min(Number.MAX_SAFE_INTEGER, 1 + policy.retryMaxAttempts), observedAt: now, reason: 'frontend-reconnect-pending' }
        receipt.frontendReconnect ??= { previousFrontendId: frontend!.frontendId, outputAfterByte: run.latestOutputBytes }
        // Persist original operation/target/boundary before the frontend side effect.
        await pending('operation-unconfirmed', evidence)
        const observed = await reconciler.recoverOriginalFrontend(current, await ports.runtime.requireCurrentAgentRun(current), {
          operationId: receipt.frontendReconnect.operationId ?? input.operationId,
          expectedFrontendId: receipt.frontendReconnect.previousFrontendId, target: { kind: 'native-session', nativeSessionId: target.sessionId } }, receipt.operationId)
        const next = parseTerminalFrontendObservation(observed)
        receipt.frontendReconnect.frontendId = next.frontendId
        await pending('operation-unconfirmed', evidence)
        current = await reconciler.acceptRecoveredFrontend(current, await ports.runtime.requireCurrentAgentRun(current), next, receipt.frontendReconnect.outputAfterByte)
        return record({ ...decision, session: ports.events.projectSession(current) }, 'frontend-reconnected')
      } catch (error) {
        recordFailure(error, error instanceof AgentMuxError ? error.code : 'AGENT_TERMINAL_FRONTEND_UNCONFIRMED')
        if (prior) receipt.rechecks++
        return pending('operation-unconfirmed', evidence, receipt.rechecks < policy.recheckMaxAttempts ? now + policy.recheckIntervalMs : undefined)
      }
    }
  }
  if (decision.kind === 'reattachable' && current && current.managedHooks !== false && input.env !== undefined) {
    const endpoint = ports.hooks.activeBinding(current.run.runId)?.endpoint
    void ports.hooks.ensureManagedHooks(ports.providers.providers.get(current.providerId), current.workspacePath, current.agentSessionId,
      input.env, endpoint?.url ? { url: endpoint.url, token: endpoint.token } : undefined).catch(error => {
      if (epoch !== ports.connection.connectionEpoch || signal.aborted) return
      receipt.error = `Managed Hook restoration is unconfirmed. The original running Agent remains available. ${error instanceof Error ? error.message : String(error)}`
      ports.events.publisher.publish({ type: 'agent-error', agentSessionId: input.agentSessionId, code: 'AGENT_CONTINUITY_HOOK_UNCONFIRMED',
        message: receipt.error, evidence: { source: 'agentmux', run: input.expectedRun, observedAt: now } })
    })
  }
  if (decision.kind === 'unavailable' && decision.reason === 'provider-unavailable' && capability &&
      !capability.installed && capability.executableObservation?.availability === 'missing' &&
      capability.providerId === current?.providerId && capability.executable === launchExecutable &&
      capability.executableObservation.executable === launchExecutable) {
    const failure = executorUnavailableError(catalog!.label, capability)
    recordFailure(failure)
  }
  if (decision.kind !== 'resume') return record(decision)
  if (reservationObservationFailure) {
    recordFailure(reservationObservationFailure.error)
    if (prior) receipt.rechecks++
    return pending('lifecycle-unverified', evidence, receipt.rechecks < policy.recheckMaxAttempts ? now + policy.recheckIntervalMs : undefined)
  }
  if (receipt.supervision?.phase === 'settled' && receipt.supervision.attemptCount === 0) throw new AgentMuxError(
    'The original attachment intent is complete. A new recovery needs its own explicit operation.', 'AGENT_CONTINUITY_SUPERSEDED', undefined,
    { disposition: 'not_applied', confirmedInputBytes: null })
  const dependency = current && input.trigger === 'startup' && !input.input && !input.messageInputRef && isAutomaticStartupBackend(receipt)
    ? startupStartDependency(current) : undefined
  const idle = admission?.kind === 'resume' && admission.reason === 'confirmed-idle' &&
    !receipt.interruptedWorking && !receipt.timingOverride
  const recheckAdmission = (session: AgentMuxStoredAgentSession) => agentContinuityAdmission({
    session, policy, trigger: receipt.trigger, admittedAt: receipt.admittedAt, now: Date.now(),
    ...(receipt.timingOverride === undefined ? {} : { timingOverride: receipt.timingOverride }),
    ...(resumedIdleAt === undefined ? {} : { resumedIdleAt })
  })
  const start = async (): Promise<AgentMuxAgentContinuityResult> => {
    signal.throwIfAborted()
    ports.connection.assertConnectionEpoch(epoch)
    if (retainedIdleBasis && current) {
      const observed = await observeIdlePredecessor(retainedIdleBasis, current)
      if (observed.kind !== 'confirmed') return parkIdlePredecessor(observed.kind, evidence)
    }
    if (receipt.launchInput) {
      try { await assertContinuityInputAuthor(receipt.launchInput, context.author) }
      catch (error) {
        recordFailure(error)
        return pending('input-before-start', evidence)
      }
      if (!prior) context.author?.requestSignal?.throwIfAborted()
    }
    receipt.kind = 'starting'; receipt.reason = admission?.kind === 'resume' ? admission.reason : 'explicit-request'; receipt.evidence = evidence
    // An explicit re-entry may continue its own unfinished manual request after
    // that request's backend ended. A paused observation is not cancellation or
    // a new budget; the Store still fences the original Start and exact target.
    if (input.trigger === 'manual' && receipt.trigger === 'manual' && !receipt.intentOperationId &&
        receipt.supervision?.phase === 'paused' && !receipt.supervision.cancellation) {
      receipt.supervision = { ...receipt.supervision, phase: 'observing', reason: 'start-pending', observedAt: now }
    }
    if (!receipt.intentOperationId && !['manual', 'input'].includes(receipt.trigger) && (!receipt.supervision || receipt.supervision.attemptCount === 0)) receipt.supervision = {
      ...receipt.supervision, phase: 'observing', activeAttemptOperationId: receipt.operationId, attemptCount: 1,
      attemptLimit: receipt.supervision?.attemptLimit ?? Math.min(Number.MAX_SAFE_INTEGER, 1 + policy.retryMaxAttempts), observedAt: now, reason: 'start-pending' }
    // Persist admission before the first irreversible start. This does not acquire a lifecycle lease.
    await assertPolicyLifecycle()
    const admitStart = () => ports.sessions.updateExactAgentSession(input.agentSessionId, input.expectedRun, value => {
      assertStartupObservation(value)
      if (dependency !== undefined) {
        assertStartupStartState(value)
        if (startupObservation?.deferStart || idle) {
          const currentAdmission = receipt.intentOperationId ? undefined : recheckAdmission(value)
          if (startupStartDependency(value) !== dependency || currentAdmission &&
              (currentAdmission.kind !== 'resume' || currentAdmission.reason !== admission?.reason)) {
            throw new AgentMuxError('The original queued startup must renew its recovery eligibility.', 'AGENT_CONTINUITY_SUPERSEDED', undefined,
              { disposition: 'not_applied', confirmedInputBytes: null })
          }
        }
      }
      if (standing) assertStanding(value.futurePromptIntents?.[standing.intentId], value)
      assertPolicyDecision(value)
      if (completedRunIntent) {
        const pointer = value.continuity?.intentOperationId ?? value.continuity?.operationId
        const root = value.continuityOperations?.[completedRunIntent.rootId]
        const active = value.continuityOperations?.[completedRunIntent.activeId]
        if (pointer !== completedRunIntent.rootId || !root?.supervision || !active ||
          root.operationId !== completedRunIntent.rootId || active.operationId !== completedRunIntent.activeId ||
          root.supervision.activeAttemptOperationId !== completedRunIntent.activeId ||
          !supervisor.canReadmitAfterRunEnd(value, input, retainedRun, root, active)) throw new AgentMuxError(
          'The completed recovery changed before the new request was admitted. Inspect the original intent; its receipts and Session are retained.',
          'AGENT_CONTINUITY_SUPERSEDED', undefined, { disposition: 'not_applied', confirmedInputBytes: null })
      }
      if (value.continuityOperations?.[receipt.operationId]?.action === 'restart' && receipt.action !== 'restart') throw new AgentMuxError(
        'The original operation is an explicit restart. Its receipt and original request are kept.', 'AGENT_CONTINUITY_SUPERSEDED')
      if (value.continuityOperations?.[receipt.operationId]?.supervision?.phase === 'cancelled') throw new AgentMuxError(
        'The original waiting recovery was cancelled before its first Start was admitted.', 'AGENT_CONTINUITY_SUPERSEDED', undefined,
        { disposition: 'not_applied', confirmedInputBytes: null })
      const frozen = value.continuityOperations?.[receipt.operationId]?.launchInput
      if (frozen && receipt.launchInput && (!isDeepStrictEqual(frozen.input, receipt.launchInput.input) ||
          frozen.authorCheck !== receipt.launchInput.authorCheck || frozen.inputEpoch !== receipt.launchInput.inputEpoch)) throw new AgentMuxError(
        'The original recovery input was already frozen with another body or source.', 'AGENT_PROMPT_OPERATION_CONFLICT')
      const messageInput = originalMessage(value)
      const original = { ...structuredClone(receipt), ...(messageInput ? { messageInput } : {}),
        ...(receipt.launchInput ? { kind: 'pending' as const, reason: 'input-before-start' as const } : {}) }
      const continuityOperations = { ...value.continuityOperations, [receipt.operationId]: original }
      // A staged child names the next ordinal; an already charged child names
      // the current ordinal. The Store fence above requires the exact active root.
      if (dependency !== undefined && receipt.intentOperationId && observedRoot &&
          receipt.operationId === recoveryAttemptId(receipt.agentSessionId, receipt.intentOperationId, observedRoot.attemptCount + 1)) {
        const root = continuityOperations[receipt.intentOperationId]!
        continuityOperations[root.operationId] = { ...root, supervision: { ...observedRoot, reason: 'attempt-admitted',
          attemptCount: observedRoot.attemptCount + 1, observedAt: Date.now() } }
      }
      return { ...retainExecutor(value), ...(preservesScheduledRecovery(value.continuity, original) ? {} : { continuity: original }), continuityOperations }
    }, standing?.intentId)
    try {
      current = await admitStart()
    } catch (error) {
      if (!await supersededBeforeStart(error)) throw error
      return performAgentContinuity(context, input, intentOperationId, inputContextSource, captured)
    }
    startupObservation = undefined
    retainedIdleBasis = undefined
    reevaluatedPolicy = undefined // The new operation now owns its separately admitted lifecycle.
    try {
      const session = await lifecycle.resumeAgentRun({ agentSessionId: input.agentSessionId, operationId: input.operationId, ...optionalInputEpoch(receipt.inputEpoch),
        ...(input.args === undefined ? {} : { args: input.args }), ...(input.env === undefined ? {} : { env: input.env }),
        ...(input.commandOverride === undefined ? {} : { commandOverride: input.commandOverride }),
        ...(input.cols === undefined ? {} : { cols: input.cols }), ...(input.rows === undefined ? {} : { rows: input.rows }),
        ...(receipt.launchInput ? { prompt: receipt.launchInput.input.prompt,
          ...(receipt.launchInput.input.agentMuxNote === undefined ? {} : { agentMuxNote: receipt.launchInput.input.agentMuxNote }) } : {})
      }, input.expectedRun, capability && capabilityContext ? { snapshot: capability, context: capabilityContext } : undefined, { author: context.author })
      current = await reconciler.observeResumedInterruption(ports.sessions.registry.get(input.agentSessionId))
      // Re-read the accepted attempt so record cannot overwrite its separately observed evidence.
      const completed = current.continuityOperations?.[receipt.operationId]
      if (completed) receipt = structuredClone(completed)
      return record({ kind: 'resumed', session: ports.events.projectSession(current), previousRun: { ...input.expectedRun }, run: { ...session.run },
        evidence: { kind: 'provider-native', providerId: decision.nativeHandle.providerId,
          nativeSessionId: decision.nativeHandle.sessionId, previousRun: decision.evidence } }, receipt.reason)
    } catch (error) {
      if (error instanceof ContinuityInputBeforeStart) {
        if (await supersededBeforeStart(error.failure)) return performAgentContinuity(context, input, intentOperationId, inputContextSource, captured)
        recordFailure(error.failure)
        // Only a refused reservation can carry an existing observation budget forward.
        // A failed author check or an unconfirmed Start must never schedule another launch.
        if (error.reservationBusy && prior?.nextActionAt !== undefined && beforeRecoveryStart(prior)) {
          receipt.rechecks++
          return pending('input-before-start', evidence,
            receipt.rechecks < policy.recheckMaxAttempts ? Date.now() + policy.recheckIntervalMs : undefined)
        }
        return pending('input-before-start', evidence)
      }
      if (error instanceof AgentMuxError && error.code === 'HOOK_INGRESS_BUSY') return record({ kind: 'conflict', agentSessionId: input.agentSessionId,
        previousRun: { ...input.expectedRun }, reason: 'lifecycle-busy', evidence: { kind: 'hook-ingress-owner' } })
      const known = await recordKnownSupervisedStart(error)
      if (known) return known
      try { current = ports.sessions.registry.get(input.agentSessionId) } catch {}
      const failure = rolledBackResumeFailure(current ?? undefined, input.operationId)
      if (failure) {
        failure.cause = error
        throw failure
      }
      if (error instanceof AgentMuxError && ['AGENT_SESSION_BUSY', 'STALE_AGENT_SESSION', 'UNKNOWN_AGENT_SESSION'].includes(error.code)) {
        const retired = await ports.sessions.store.readRetiredAgentSession(input.agentSessionId)
        ports.connection.assertConnectionEpoch(epoch)
        if (retired?.hostId === 'local' && sameRun(retired.run, input.expectedRun)) return record({ kind: 'retired', agentSessionId: input.agentSessionId, previousRun: { ...input.expectedRun },
          evidence: { kind: 'user-retired', observedAt: retired.observedAt } })
        return record({ kind: 'conflict', agentSessionId: input.agentSessionId, previousRun: { ...input.expectedRun },
          reason: 'lifecycle-busy', evidence: { kind: 'agent-session-store' } })
      }
      recordFailure(error)
      const notApplied = error instanceof AgentMuxError &&
        error.creationFailure?.operationId === agentLifecycleOperationIdentity('resume', input.agentSessionId, input.operationId) &&
        error.creationFailure.disposition === 'not_applied'
      if (receipt.launchInput?.state === 'prepared') receipt.launchInput.state = notApplied ? 'not-applied' : 'unknown'
      if (notApplied) {
        delete receipt.nextActionAt
        return record({ kind: 'unavailable', agentSessionId: input.agentSessionId, previousRun: receipt.previousRun,
          reason: 'start-not-applied', evidence })
      }
      return pending('operation-unconfirmed', evidence, policy.recheckMaxAttempts > 0 ? now + policy.recheckIntervalMs : undefined)
    }
  }
  if (dependency !== undefined && startupObservation?.deferStart) {
    if (startupObservation.receipt.reason !== 'start-capacity') return pending('start-capacity', evidence)
    startupObservation.deferStart(start, idle)
    return { kind: 'pending', agentSessionId: receipt.agentSessionId, previousRun: receipt.previousRun,
      reason: 'start-capacity', evidence, continuity: structuredClone(startupObservation.receipt) }
  }
  if (dependency === undefined) return await start()
  if (!startupObservation && idle && current) {
    const pressured = await supervisor.idleStartUnderPressure()
    const checked = recheckAdmission(current)
    if (checked.kind === 'pending') return pending(checked.reason, evidence, checked.nextActionAt)
    if (pressured) return pending('start-capacity', evidence)
  }
  const release = startupObservation ? undefined : supervisor.tryStartupStart(dependency, { key: receipt.agentSessionId, operation: receipt.intentOperationId ?? receipt.operationId })
  if (!release) return pending('start-capacity', evidence)
  let outcome: RecoveryCheck = 'finished'
  try {
    const result = await start()
    outcome = startupStartFeedback(result)
    return result
  } finally { release(outcome) }
}
