import { RecoveryQueue, type RecoveryCandidate, type RecoveryCheck, type RecoveryQueueEvent } from '@agentmux/resurge'
import { idleStartupPressure } from '../background-resource-pressure.js'
import { optionalInputEpoch } from '../agent-prompt-condition.js'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { matchesProviderNativeSessionTarget } from '../agent-native-locator.js'
import { AgentMuxError } from '../errors.js'
import { isInitialContinuityObservationReason, type AgentMuxAgentContinuityInput, type AgentMuxAgentContinuityResult, type AgentMuxContinuityOperation, type AgentMuxContinuitySupervision } from './continuity-contract.js'
import { agentContinuityAdmission, agentContinuityRetryBaseDelay, agentSessionHoldsNativeEvidence } from './continuity-policy.js'
import type { AgentMuxLifecycleReservation } from '../agent-session-store.js'
import type { AgentMuxRunRef, AgentMuxStoredAgentSession, AgentRunReplacement } from '../types.js'
import type { CtxmuxAdapterRun } from '../ctxmux-run-adapter.js'
import type { AgentTerminalFrontend } from '../agent-terminal-frontend.js'
import type { ContinuityAttemptAuthor, ContinuityInputAuthor } from './input.js'

type Dependencies = {
  stateDirectory?: string
  read(id: string): Promise<AgentMuxStoredAgentSession | null>
  lifecycle(id: string): Promise<AgentMuxLifecycleReservation | null>
  readStartup(id: string): Promise<AgentMuxStoredAgentSession | null>
  status(session: AgentMuxStoredAgentSession, signal?: AbortSignal): Promise<CtxmuxAdapterRun>
  frontend?(session: AgentMuxStoredAgentSession): Promise<AgentTerminalFrontend | undefined>
  watch(run: CtxmuxAdapterRun, changed: (error?: AgentMuxError) => void): Promise<() => Promise<void>>
  update(session: AgentMuxStoredAgentSession, change: (current: AgentMuxStoredAgentSession) => AgentMuxStoredAgentSession, operationId: string): Promise<AgentMuxStoredAgentSession>
  perform(input: AgentMuxAgentContinuityInput, intentOperationId?: string, inputContextSource?: import('../browser-input-context.js').BrowserInputContextSource,
    captured?: import('../agent-input-context-capture-resolve.js').ResolvedAgentInputContextCapture, startupObservation?: StartupRecoveryObservation,
    author?: ContinuityAttemptAuthor): Promise<AgentMuxAgentContinuityResult>
  activity?(lane: 'observation' | 'start', event: RecoveryQueueEvent): void
  failed(id: string, error: unknown, run?: AgentMuxRunRef): void
}
const sameRun = (a: AgentMuxRunRef, b: AgentMuxRunRef) => a.runId === b.runId
const terminal = (phase: AgentMuxContinuitySupervision['phase']) => ['settled', 'cancelled', 'paused'].includes(phase)
const reobservableReasons = ['runtime-unverified', 'lifecycle-unverified', 'provider-unverified', 'exit-outcome-unverified', 'operation-unconfirmed', 'original-operation-unconfirmed']
function canReobserve(supervision: AgentMuxContinuitySupervision): boolean {
  return !terminal(supervision.phase) || supervision.phase === 'paused' && reobservableReasons.includes(supervision.reason)
}
const startupObservationSchedule = { concurrency: 2, dispatchIntervalMs: 250, quietIntervalMs: 5000, progressIntervalMs: 250 }
// Bound only the disposable status wire. Slow or unavailable observations never settle a Run.
const startupStatusTimeoutMs = 5000
const startupStartSchedule = { concurrency: 2, dispatchIntervalMs: 250, quietIntervalMs: 1000, progressIntervalMs: 250 }
const operationInput = (op: AgentMuxContinuityOperation): AgentMuxAgentContinuityInput => ({ ...optionalInputEpoch(op.inputEpoch), agentSessionId: op.agentSessionId,
  ...(op.moteMainEntry ? { moteMainEntry: structuredClone(op.moteMainEntry) } : {}),
  operationId: op.operationId, ...(op.standingIntent ? { standingIntent: op.standingIntent } : {}), expectedRun: op.previousRun, trigger: op.trigger, policy: op.policy,
  ...(op.timingOverride ? { timingOverride: op.timingOverride } : {}), ...(op.trigger === 'input' && op.launchInput ? { input: op.launchInput.input } : {}),
  ...(op.trigger === 'input' && op.messageInput ? { messageInputRef: structuredClone(op.messageInput.ref) } : {}) })

function isPausedStartupObservation(op: AgentMuxContinuityOperation): boolean {
  const { supervision } = op
  return op.trigger === 'startup' && op.kind === 'pending' &&
    isInitialContinuityObservationReason(op.reason) &&
    op.nextActionAt === undefined && supervision?.phase === 'paused' && supervision.attemptCount === 0 &&
    supervision.activeAttemptOperationId === op.operationId && !supervision.cancellation &&
    !op.action && !op.intentOperationId && !op.standingIntent && !op.newRun &&
    !op.launchInput && !op.messageInput && !op.frontendReconnect && !op.initializationRecovery
}

export type StartupRecoveryObservation = {
  receipt: AgentMuxContinuityOperation
  nativeHandle: AgentMuxStoredAgentSession['nativeHandle']
  deferStart?(start: () => Promise<AgentMuxAgentContinuityResult>, idle: boolean): void
}

function startupObservationDependency(session: AgentMuxStoredAgentSession, reason: string): string {
  if (reason === 'runtime-unverified') return JSON.stringify(['runtime', session.hostId])
  if (reason === 'lifecycle-unverified') return JSON.stringify(['store', session.hostId])
  // Unconfirmed Provider observations carry no shared endpoint or auth scope.
  return JSON.stringify(['provider', session.agentSessionId])
}

/** A parked startup check can still observe its exact target, but cannot replay an admitted action. */
export function pausedStartupObservation(session: AgentMuxStoredAgentSession): AgentMuxContinuityOperation | undefined {
  const id = session.continuity?.operationId
  const root = id ? session.continuityOperations?.[id] : undefined
  return session.hostId === 'local' && root?.agentSessionId === session.agentSessionId && isPausedStartupObservation(root) &&
    root.policy.recheckMaxAttempts > 0 && sameRun(root.previousRun, session.run) &&
    (!root.nativeTarget || matchesProviderNativeSessionTarget(root.nativeTarget, session.nativeHandle)) ? root : undefined
}

export function isAutomaticStartupBackend(operation: AgentMuxContinuityOperation): boolean {
  return operation.trigger === 'startup' && !operation.standingIntent && !operation.launchInput && !operation.messageInput
}

/** A successful frontend reconnect keeps the backend it was admitted against. */
export function completedRecoveryOnRun(operation: AgentMuxContinuityOperation, run: AgentMuxRunRef): boolean {
  if (operation.kind === 'resumed') return !!operation.newRun && sameRun(operation.newRun, run)
  return operation.kind === 'reattachable' && !operation.newRun && !!operation.frontendReconnect?.frontendId &&
    sameRun(operation.previousRun, run)
}

function verifiedExitCode(run: CtxmuxAdapterRun): number | undefined {
  if (run.state.type !== 'exited' || typeof run.state.code !== 'number' || run.state.signal !== null) return
  return run.state.code
}

function observedProcess(run: CtxmuxAdapterRun, observedAt = Date.now()) {
  return { run: { runId: run.runId }, state: run.state.type, observedAt,
    ...(run.state.type === 'exited' ? { exitCode: run.state.code, exitSignal: run.state.signal } : {}) }
}

/** A passive observer can confirm this exact pause with its own verified status.
 * Everything else retains the durable re-observation and retry path. */
export function unchangedPausedExit(session: AgentMuxStoredAgentSession, root: AgentMuxContinuityOperation,
  active: AgentMuxContinuityOperation, run: CtxmuxAdapterRun): boolean {
  const supervision = root.supervision, previous = supervision?.process
  return supervision?.phase === 'paused' && supervision.reason === 'exit-outcome-unverified' &&
    !supervision.cancellation && !supervision.observationError && supervision.nextAttemptAt === undefined &&
    root.rechecks === 0 && root.nextActionAt === undefined && supervision.activeAttemptOperationId === active.operationId &&
    completedRecoveryOnRun(active, session.run) && !frontendOnly(root, session.run) &&
    matchesProviderNativeSessionTarget(root.nativeTarget, active.nativeTarget) &&
    matchesProviderNativeSessionTarget(active.nativeTarget, session.nativeHandle) &&
    run.state.type !== 'running' && verifiedExitCode(run) === undefined && !!previous &&
    isDeepStrictEqual(previous, observedProcess(run, previous.observedAt))
}

function frontendOnly(root: AgentMuxContinuityOperation, run: AgentMuxRunRef): boolean {
  return !root.newRun && sameRun(root.previousRun, run) &&
    (root.kind === 'reattachable' || !!root.frontendReconnect && !root.initializationRecovery)
}

function backendRetry(supervision: AgentMuxContinuitySupervision): boolean {
  return supervision.phase === 'retry-wait' && !supervision.cancellation &&
    (supervision.reason === 'runtime-start-refused' || supervision.reason === 'confirmed-nonzero-exit')
}

/** A durable retry can own an ended backend before its next Start reservation.
 * The latest receipt can point at a child or an independent observation. */
export function supervisedRunReplacement(session: Pick<AgentMuxStoredAgentSession,
  'continuityOperations' | 'agentSessionId' | 'run' | 'nativeHandle'>): AgentRunReplacement {
  const operations = session.continuityOperations
  let result: AgentRunReplacement = 'none'
  for (const id in operations) {
    const root = operations[id]!, supervision = root.supervision
    if (!supervision || !canReobserve(supervision) || root.action || root.intentOperationId ||
        root.agentSessionId !== session.agentSessionId || frontendOnly(root, session.run)) continue
    const active = operations[supervision.activeAttemptOperationId]
    if (!active || active.agentSessionId !== session.agentSessionId ||
        active.operationId !== root.operationId && active.intentOperationId !== root.operationId) {
      if (sameRun(root.newRun ?? root.previousRun, session.run)) result = 'unknown'
      continue
    }
    if (!sameRun(active.newRun ?? active.previousRun, session.run)) continue
    if (supervision.attemptCount === 0) {
      if (active.nextActionAt !== undefined) result = 'unknown'
      continue
    }
    if (!root.nativeTarget || !active.nativeTarget || !session.nativeHandle) {
      result = 'unknown'
      continue
    }
    if (!matchesProviderNativeSessionTarget(root.nativeTarget, session.nativeHandle) ||
        !matchesProviderNativeSessionTarget(root.nativeTarget, active.nativeTarget) ||
        !matchesProviderNativeSessionTarget(active.nativeTarget, session.nativeHandle)) continue
    if (backendRetry(supervision) && supervision.nextAttemptAt !== undefined &&
        supervision.attemptCount < supervision.attemptLimit) return 'pending'
    // A failed read or a still-unsettled exit cannot exclude a later attempt.
    result = 'unknown'
  }
  return result
}

export function recoveryAttemptId(sessionId: string, rootId: string, attemptCount: number): string {
  return 'recovery-' + createHash('sha256').update(JSON.stringify([sessionId, rootId, attemptCount])).digest('base64url')
}

export function startupStartDependency(session: AgentMuxStoredAgentSession): string {
  const revision = session.creation?.executorRevision
  return JSON.stringify(revision === undefined ? ['runtime', session.hostId]
    : ['executor', session.hostId, session.providerId, session.executorId, revision])
}

export function startupStartFeedback(result: AgentMuxAgentContinuityResult): RecoveryCheck {
  if (result.kind === 'resumed') return result.continuity?.error ? 'stalled' : 'progress'
  return result.kind === 'pending' && result.reason === 'operation-unconfirmed' ||
    result.kind === 'unavailable' && result.reason === 'start-not-applied' ? 'stalled' : 'finished'
}

function startupQualificationDependency(session: AgentMuxStoredAgentSession, root: AgentMuxContinuityOperation): string {
  if (root.supervision?.phase === 'retry-wait') {
    const reason = root.supervision.reason === 'runtime-start-refused' ? 'lifecycle-unverified' : 'runtime-unverified'
    return startupObservationDependency(session, reason)
  }
  const active = root.supervision && session.continuityOperations?.[root.supervision.activeAttemptOperationId]
  const reason = active?.reason
  return reason && isInitialContinuityObservationReason(reason)
    ? startupObservationDependency(session, reason)
    : startupPreparationDependency(session)
}

// Only schedule a check. The original transaction still validates its target,
// cancellation, policy and remaining attempts immediately before Start.
function expediteStartup(session: AgentMuxStoredAgentSession, root: AgentMuxContinuityOperation): boolean {
  if (root.supervision?.attemptCount || root.interruptedWorking) return true
  const admission = agentContinuityAdmission({ session, trigger: root.trigger, policy: root.policy,
    admittedAt: root.admittedAt, now: Date.now(), ...(root.timingOverride ? { timingOverride: root.timingOverride } : {}) })
  return admission.kind === 'resume' && admission.reason === 'recent-activity'
}

function startupPreparationDependency(session: AgentMuxStoredAgentSession): string {
  return 'start:' + startupStartDependency(session)
}

function isStartupBackendRetry(root: AgentMuxContinuityOperation): boolean {
  return !!root.supervision && backendRetry(root.supervision) && isAutomaticStartupBackend(root)
}

type StartupRetryBindingChange = 'host-changed' | 'original-target-changed' | 'current-run-changed'

function startupRetryBindingChange(session: AgentMuxStoredAgentSession, root: AgentMuxContinuityOperation): StartupRetryBindingChange | undefined {
  if (!isStartupBackendRetry(root)) return
  if (session.hostId !== 'local') return 'host-changed'
  const active = session.continuityOperations?.[root.supervision!.activeAttemptOperationId]
  if (!active || !root.nativeTarget || !matchesProviderNativeSessionTarget(root.nativeTarget, session.nativeHandle) ||
      !matchesProviderNativeSessionTarget(root.nativeTarget, active.nativeTarget)) return 'original-target-changed'
  if (!sameRun(active.newRun ?? active.previousRun, session.run)) return 'current-run-changed'
}

function startupStartOperation(session: AgentMuxStoredAgentSession, operationId?: string): AgentMuxContinuityOperation | undefined {
  const pointed = session.continuity
  const rootId = operationId ?? pointed?.intentOperationId ?? pointed?.operationId
  const root = rootId && session.continuityOperations?.[rootId]
  if (!root || root.agentSessionId !== session.agentSessionId || session.hostId !== 'local' || !isAutomaticStartupBackend(root)) return
  const supervision = root.supervision
  if (!supervision || supervision.cancellation || ['cancelled', 'settled'].includes(supervision.phase)) return
  const active = session.continuityOperations?.[supervision.activeAttemptOperationId]
  if (!active || active.operationId !== root.operationId && active.intentOperationId !== root.operationId ||
      !isAutomaticStartupBackend(active) || !sameRun(active.newRun ?? active.previousRun, session.run) ||
      !root.nativeTarget || !matchesProviderNativeSessionTarget(root.nativeTarget, session.nativeHandle) ||
      !matchesProviderNativeSessionTarget(root.nativeTarget, active.nativeTarget)) return
  // An admitted child can be persisted before its first Start. This reason is
  // recorded only on the pre-dispatch side of the original Start boundary.
  if (pointed?.operationId === active.operationId && startupPreflightPending(root, active)) return root
  if (isStartupBackendRetry(root)) return root
}

function startupPreflightPending(root: AgentMuxContinuityOperation, active: AgentMuxContinuityOperation | undefined): active is AgentMuxContinuityOperation {
  return active?.kind === 'pending' && (active.reason === 'start-capacity' ||
    root.policy.recheckMaxAttempts > 0 && isUnstartedStartupRetry(root, active))
}

function isUnstartedStartupRetry(root: AgentMuxContinuityOperation, active: AgentMuxContinuityOperation): boolean {
  return isAutomaticStartupBackend(root) && isAutomaticStartupBackend(active) &&
    isInitialContinuityObservationReason(active.reason) && active.intentOperationId === root.operationId &&
    root.supervision !== undefined && active.operationId === recoveryAttemptId(root.agentSessionId, root.operationId, root.supervision.attemptCount + 1)
}

export function startupBackgroundReceipt(session: AgentMuxStoredAgentSession): AgentMuxContinuityOperation | undefined {
  const start = startupStartOperation(session)
  const active = start?.supervision && session.continuityOperations?.[start.supervision.activeAttemptOperationId]
  return start && startupPreflightPending(start, active) ? active : pausedStartupObservation(session)
}

/** One scheduling and serialization owner; all business facts stay in the original SessionStore. */
export class AgentSessionContinuitySupervisor {
  private readonly tails = new Map<string, Promise<void>>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly roots = new Map<string, Set<string>>()
  private readonly queued = new Set<string>()
  private readonly facts = new Map<string, string>()
  private readonly watches = new Map<string, { run: string; close?: () => Promise<void> }>()
  private readonly closing = new Set<Promise<void>>()
  private readonly reobservations = new Set<string>()
  private readonly watchErrors = new Map<string, { run: string; error: AgentMuxError }>()
  private readonly observationController = new AbortController()
  private readonly startupObservations = new RecoveryQueue(startupObservationSchedule,
    candidate => this.sampleStartup(candidate), (candidate, error) => this.deps.failed(candidate.key, error),
    event => this.deps.activity?.('observation', event))
  private readonly readyStartupStarts = new Map<string, { source: RecoveryCandidate; idle: boolean; start: () => Promise<AgentMuxAgentContinuityResult> }>()
  private readonly startupStarts = new RecoveryQueue(startupStartSchedule,
    candidate => this.dispatchStartupStart(candidate), (candidate, error) => this.deps.failed(candidate.key, error),
    event => this.deps.activity?.('start', event))
  private disposed = false
  readonly idleStartUnderPressure: () => Promise<boolean>
  constructor(private readonly deps: Dependencies) {
    this.idleStartUnderPressure = idleStartupPressure(deps.stateDirectory ?? '', startupStartSchedule.dispatchIntervalMs)
  }

  /** Dispose cancels only waiting for observations, never an admitted lifecycle or Store write. */
  private async observation<T>(read: () => Promise<T>, releaseLate?: (value: T) => Promise<void>): Promise<T> {
    const signal = this.observationController.signal
    signal.throwIfAborted()
    return await new Promise<T>((resolve, reject) => {
      let settled = false
      const abort = () => { if (!settled) { settled = true; reject(signal.reason) } }
      signal.addEventListener('abort', abort, { once: true })
      void read().then(value => {
        signal.removeEventListener('abort', abort)
        if (settled) { void releaseLate?.(value).catch(() => {}); return }
        settled = true; resolve(value)
      }, error => {
        signal.removeEventListener('abort', abort)
        if (!settled) { settled = true; reject(error) }
      })
    })
  }

  async serialize<T>(id: string, perform: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(id) ?? Promise.resolve(), operation = previous.catch(() => {}).then(perform)
    const tail = operation.then(() => {}, () => {}); this.tails.set(id, tail)
    try { return await operation }
    finally { if (this.tails.get(id) === tail) this.tails.delete(id) }
  }

  async run(input: AgentMuxAgentContinuityInput, inputContextSource?: import('../browser-input-context.js').BrowserInputContextSource,
    captured?: import('../agent-input-context-capture-resolve.js').ResolvedAgentInputContextCapture,
    author?: ContinuityInputAuthor): Promise<AgentMuxAgentContinuityResult> {
    return await this.serialize(input.agentSessionId, () => this.deps.perform(input, undefined, inputContextSource, captured, undefined, author))
  }

  /** A fresh automatic observer joins the original current intent, never resets its budget or cancellation. */
  retainedAutomaticIntent(session: AgentMuxStoredAgentSession, input: AgentMuxAgentContinuityInput, observedRun?: CtxmuxAdapterRun,
    lifecycleConfirmedClear = false): AgentMuxContinuityOperation | undefined {
    const manualFrontend = input.trigger === 'manual' && session.nativeActor?.frontendControl
    const requested = session.continuityOperations?.[input.operationId]
    const observer = manualFrontend && requested?.kind === 'pending' && requested.reason === 'recovery-supervised' &&
      requested.intentOperationId && !requested.supervision && !requested.newRun && !requested.frontendReconnect && !requested.launchInput && !requested.messageInput
      ? requested : undefined
    if (!input.trigger || input.input || input.messageInputRef || input.trigger === 'input' || input.trigger === 'manual' && !manualFrontend || requested && !observer ||
      session.hostId !== 'local' || !sameRun(session.run, input.expectedRun)) return
    const pointer = session.continuity
    let rootId = observer?.intentOperationId ?? pointer?.intentOperationId ?? pointer?.operationId
    let root = rootId ? session.continuityOperations?.[rootId] : undefined
    // A separately authored input may be the latest receipt without replacing
    // the original frontend owner. It never consumes or resets that owner's budget.
    if (manualFrontend && !observer && !root?.supervision) {
      const originals = Object.values(session.continuityOperations ?? {}).filter(operation => {
        const supervision = operation.supervision, active = supervision && session.continuityOperations?.[supervision.activeAttemptOperationId]
        return !operation.action && !operation.intentOperationId && supervision &&
          canReobserve(supervision) &&
          active && (active.operationId === operation.operationId || active.intentOperationId === operation.operationId) &&
          sameRun(active.newRun ?? active.previousRun, session.run)
      })
      if (originals.length > 1) throw new AgentMuxError('More than one unresolved frontend intent names this Run. Inspect the original operations; existing input remains available.', 'AGENT_CONTINUITY_SUPERSEDED')
      root = originals[0]; rootId = root?.operationId
    }
    if (root && !isDeepStrictEqual(root.standingIntent, input.standingIntent)) return
    const supervision = root?.supervision
    const active = supervision ? session.continuityOperations?.[supervision.activeAttemptOperationId] : undefined
    if (!root || root.operationId !== rootId || root.agentSessionId !== session.agentSessionId || !supervision ||
      supervision.phase === 'settled' && !observer || root.intentOperationId || !active || active.agentSessionId !== session.agentSessionId ||
      active.operationId !== rootId && active.intentOperationId !== rootId ||
      (active.newRun ? !sameRun(active.newRun, session.run) : !sameRun(active.previousRun, session.run))) return
    if (this.canReadmitAfterRunEnd(session, input, observedRun, root, active)) return
    // Explicit frontend checks join an unresolved owner; they cannot create a
    // parallel budget or replace an unknown child action. Closed intents stay history.
    if (manualFrontend && !observer && (supervision.phase === 'cancelled' || supervision.phase === 'paused' &&
      !reobservableReasons.includes(supervision.reason))) return
    // Only a fresh startup with no original lifecycle may return to the shared
    // admission decision. The old policy receipt and its budget remain history.
    if (lifecycleConfirmedClear && this.unadmittedPolicyDecision(session, input, root)) return
    // An earlier startup parked an identity-less Session as idle-unknown, before Core could answer
    // that it holds no native conversation. A fresh startup re-decides it; nothing was admitted.
    if (input.trigger === 'startup' && root.kind === 'pending' && root.reason === 'idle-unknown' &&
      supervision.phase === 'paused' && supervision.attemptCount === 0 && active.operationId === root.operationId &&
      !root.newRun && !root.frontendReconnect && !root.launchInput && !root.messageInput && !root.standingIntent &&
      !agentSessionHoldsNativeEvidence(session)) return
    // A new application startup may retry a fully reconciled failed frontend.
    // It never resets this intent's durable counter or abandons an unknown action.
    if (input.trigger === 'startup' && supervision.phase === 'paused' && supervision.reason === 'frontend-retry-budget-exhausted' &&
      (active.kind === 'reattachable' && active.frontendReconnect?.frontendId || active.kind === 'resumed' && active.newRun)) return
    return active
  }

  async admitManualFrontendReconnect(session: AgentMuxStoredAgentSession, retained: AgentMuxContinuityOperation,
    operationId: string, outputAfterByte: number): Promise<boolean> {
    const root = session.continuityOperations?.[retained.intentOperationId ?? retained.operationId]
    const observer = session.continuityOperations?.[operationId], supervision = root?.supervision
    if (!root || !observer || observer.intentOperationId !== root.operationId || observer.trigger !== 'manual' ||
      observer.kind !== 'pending' || observer.reason !== 'recovery-supervised' || !supervision || supervision.cancellation ||
      terminal(supervision.phase) && !(supervision.phase === 'paused' && supervision.reason === 'provider-unverified') ||
      supervision.activeAttemptOperationId !== retained.operationId ||
      supervision.attemptCount >= supervision.attemptLimit || !['reattachable', 'resumed'].includes(retained.kind) ||
      !matchesProviderNativeSessionTarget(root.nativeTarget, session.nativeHandle)) return false
    const frontend = await this.deps.frontend?.(session)
    // A signal alone does not authorize an automatic retry. An explicit request
    // may reconnect this confirmed detached frontend on its original live Run.
    if (!frontend || !sameRun(frontend.run, session.run) || frontend.state !== 'detached' ||
      frontend.backendState !== 'running' || !frontend.exitSignal || frontend.exitCode !== undefined ||
      retained.frontendReconnect?.frontendId && retained.frontendReconnect.frontendId !== frontend.frontendId) return false
    const observedAt = Date.now()
    const attempt: AgentMuxContinuityOperation = { ...observer, observedAt, reason: 'operation-unconfirmed',
      evidence: { kind: 'run-running', observedAt }, frontendReconnect: { previousFrontendId: frontend.frontendId, outputAfterByte } }
    const next: AgentMuxContinuitySupervision = { ...supervision, phase: 'observing', reason: 'frontend-attempt-admitted',
      activeAttemptOperationId: operationId, attemptCount: supervision.attemptCount + 1, observedAt }
    delete next.nextAttemptAt
    await this.save(session, root, next, attempt, { observation: { rechecks: 0 } })
    return true
  }

  /** A policy-only decision has admitted neither an action nor an input. */
  unadmittedPolicyDecision(session: AgentMuxStoredAgentSession, input: AgentMuxAgentContinuityInput,
    root: AgentMuxContinuityOperation): boolean {
    const supervision = root.supervision
    return Boolean(input.trigger === 'startup' && !input.input && !input.messageInputRef && !input.standingIntent &&
      !input.moteMainEntry && !input.timingOverride && !session.continuityOperations?.[input.operationId] &&
      session.hostId === 'local' && session.agentSessionId === input.agentSessionId && sameRun(session.run, input.expectedRun) &&
      session.continuity?.operationId === root.operationId && !session.continuity.intentOperationId &&
      session.continuityOperations?.[root.operationId] === root && root.agentSessionId === session.agentSessionId &&
      !['manual', 'input'].includes(root.trigger) && sameRun(root.previousRun, session.run) &&
      root.kind === 'pending' && ['active-manual', 'idle-unknown', 'not-active', 'idle-window-expired', 'resume-disabled'].includes(root.reason) &&
      ['run-ended', 'run-missing'].includes(root.evidence.kind) &&
      supervision?.phase === 'paused' && supervision.reason === root.reason && supervision.attemptCount === 0 &&
      supervision.activeAttemptOperationId === root.operationId && !supervision.cancellation && !supervision.controlOperations &&
      !supervision.process && !supervision.contextEvidence && !supervision.observationError && supervision.nextAttemptAt === undefined &&
      !root.action && !root.intentOperationId && !root.standingIntent && !root.moteMainEntry && !root.timingOverride &&
      !root.newRun && !root.frontendReconnect && !root.initializationRecovery && !root.resolution && !root.restartLaunch &&
      !root.launchInput && !root.messageInput && !root.recoveryInputs && !root.recoveryDelivery && !root.resumedInputBoundary &&
      root.nextActionAt === undefined && root.nativeTarget?.providerId === session.providerId &&
      matchesProviderNativeSessionTarget(root.nativeTarget, session.nativeHandle))
  }

  /** Positive authority check, reused at the admission CAS after asynchronous observations. */
  canReadmitAfterRunEnd(session: AgentMuxStoredAgentSession, input: AgentMuxAgentContinuityInput,
    observedRun: CtxmuxAdapterRun | undefined, root: AgentMuxContinuityOperation, active: AgentMuxContinuityOperation): boolean {
    const supervision = root.supervision
    // A signal proves termination, not a crash. Only a new request can return to
    // admission. The old supervisor must still pause rather than retry on this fact.
    const state = observedRun?.state
    const ended = state?.type === 'interrupted' && state.reason === 'daemon_restart' ||
      state?.type === 'exited' && state.signal != null
    return Boolean(ended && (input.trigger === 'startup' || input.trigger === 'manual') &&
      !input.input && !input.messageInputRef && !session.continuityOperations?.[input.operationId] &&
      session.hostId === 'local' && session.agentSessionId === input.agentSessionId && sameRun(session.run, input.expectedRun) &&
      root.agentSessionId === session.agentSessionId && active.agentSessionId === session.agentSessionId &&
      !root.intentOperationId && (active.operationId === root.operationId || active.intentOperationId === root.operationId) &&
      supervision && supervision.activeAttemptOperationId === active.operationId &&
      !['cancelled', 'settled'].includes(supervision.phase) && !supervision.cancellation &&
      !root.action && !active.action && completedRecoveryOnRun(active, session.run) &&
      !root.launchInput && !active.launchInput && !root.messageInput && !active.messageInput && root.nativeTarget &&
      matchesProviderNativeSessionTarget(root.nativeTarget, session.nativeHandle) &&
      matchesProviderNativeSessionTarget(root.nativeTarget, active.nativeTarget) &&
      active.nativeTarget?.kind === 'provider' && active.nativeTarget.providerId === session.providerId &&
      matchesProviderNativeSessionTarget(active.nativeTarget, session.nativeHandle) &&
      observedRun?.runId === session.run.runId && observedRun.workspacePath === session.workspacePath)
  }

  restore(sessions: readonly AgentMuxStoredAgentSession[]): void {
    for (const session of sessions) {
      this.observe(session, true)
      for (const operation of Object.values(session.continuityOperations ?? {})) {
        if (operation.launchInput?.authorCheck === 'current' && this.timers.has(JSON.stringify([session.agentSessionId, operation.operationId]))) continue
        if (!operation.action && !operation.supervision && !operation.intentOperationId && operation.nextActionAt !== undefined) this.schedule(operationInput(operation), operation)
      }
    }
  }

  observe(session: AgentMuxStoredAgentSession, retry = false, checkingExit?: AgentMuxContinuityOperation): void {
    if (this.disposed) return
    const id = session.agentSessionId, startup = pausedStartupObservation(session)
    const start = startupStartOperation(session)
    const ready = this.readyStartupStarts.get(id)
    if (ready && (!start || start.operationId !== ready.source.operation || ready.source.dependency !== startupQualificationDependency(session, start))) {
      this.readyStartupStarts.delete(id)
      this.startupStarts.remove(id)
    }
    if (start) this.enqueueStartupStart(session, start)
    else if (startup) this.startupObservations.offer({ key: id, operation: startup.operationId,
      dependency: startupObservationDependency(session, startup.reason), expedite: expediteStartup(session, startup) })
    else this.startupObservations.remove(id)
    const roots = Object.values(session.continuityOperations ?? {}).filter(op => {
      const retryObservation = retry && (op !== checkingExit || this.watchErrors.has(id))
      const active = op.supervision && session.continuityOperations?.[op.supervision.activeAttemptOperationId]
      return op.operationId !== start?.operationId && !isPausedStartupObservation(op) && !op.action && op.supervision && active && (active.operationId === op.operationId || active.intentOperationId === op.operationId) &&
        (!terminal(op.supervision.phase) || op.supervision.phase === 'paused' && reobservableReasons.includes(op.supervision.reason) &&
          (retryObservation || this.reobservations.has(JSON.stringify([session.agentSessionId, op.operationId]))))
    })
    const live = new Set(roots.map(op => op.operationId))
    for (const rootId of this.roots.get(session.agentSessionId) ?? []) if (!live.has(rootId)) this.clearTimer(session.agentSessionId, rootId)
    if (!roots.length) { this.release(session.agentSessionId); return }
    if (retry) for (const root of roots) if (root.supervision?.phase === 'paused') this.reobservations.add(JSON.stringify([session.agentSessionId, root.operationId]))
    this.roots.set(session.agentSessionId, new Set(roots.map(op => op.operationId)))
    const facts = JSON.stringify([session.run, session.nativeHandle, roots.map(op => [op.operationId, op.kind, op.newRun, op.nextActionAt,
      op.supervision?.phase, op.supervision?.activeAttemptOperationId, op.supervision?.nextAttemptAt, op.supervision?.contextEvidence, op.supervision?.cancellation,
      session.continuityOperations?.[op.supervision!.activeAttemptOperationId]?.kind, session.continuityOperations?.[op.supervision!.activeAttemptOperationId]?.newRun])])
    if (!retry && this.facts.get(session.agentSessionId) === facts) return
    this.facts.set(session.agentSessionId, facts); this.wake(session.agentSessionId)
  }

  startupStatusSignal(): AbortSignal {
    return AbortSignal.any([this.observationController.signal, AbortSignal.timeout(startupStatusTimeoutMs)])
  }

  private async sampleStartup(candidate: RecoveryCandidate): Promise<RecoveryCheck> {
    const { key: id, operation } = candidate
    if (this.tails.has(id)) return 'deferred'
    try {
      const session = await this.observation(() => this.deps.readStartup(id))
      if (!session || !this.startupObservations.current(candidate)) return 'finished'
      const start = startupStartOperation(session, operation)
      if (start && candidate.dependency === startupQualificationDependency(session, start)) {
        return await this.qualifyStartupStart(candidate, session, start)
      }
      const retry = session.continuityOperations?.[operation]
      if (!start && retry?.agentSessionId === id && startupRetryBindingChange(session, retry)) {
        if (this.tails.has(id)) return 'deferred'
        try { return await this.serialize(id, () => this.advance(id, operation, candidate)) ?? 'finished' }
        catch (error) {
          if (error instanceof AgentMuxError && ['AGENT_CONTINUITY_SUPERSEDED', 'STALE_AGENT_SESSION'].includes(error.code)) return 'deferred'
          throw error
        }
      }
      const root = pausedStartupObservation(session)
      if (root?.operationId !== operation || candidate.dependency !== startupObservationDependency(session, root.reason)) return 'finished'
      if (root.reason === 'runtime-unverified') {
        try { await this.deps.status(session, this.startupStatusSignal()) }
        catch (error) {
          // An unavailable Runtime does not need another journal write.
          // The original transaction interprets a definite miss or binding conflict.
          if (!(error instanceof AgentMuxError && ['CTXMUX_run_not_found', 'AGENT_SESSION_RUN_MISMATCH'].includes(error.code))) return 'waiting'
        }
      }
      if (!this.startupObservations.current(candidate)) return 'finished'
      if (this.tails.has(id)) return 'deferred'
      const result = await this.serialize(id, () => this.deps.perform(operationInput(root), undefined, undefined, undefined,
        { receipt: root, nativeHandle: session.nativeHandle }))
      if (result.kind === 'resumed' && !result.continuity?.error ||
          root.reason === 'runtime-unverified' && result.kind === 'reattachable' ||
          result.kind === 'pending' && result.reason === 'start-capacity') return 'progress'
      if (result.kind === 'pending' && (isInitialContinuityObservationReason(result.reason) ||
          result.reason === 'operation-unconfirmed' && result.continuity?.operationId === operation &&
          result.continuity.supervision?.attemptCount === 0)) return 'waiting'
      return 'finished'
    } catch (error) {
      if (this.disposed || error instanceof AgentMuxError && ['AGENT_CONTINUITY_SUPERSEDED', 'STALE_AGENT_SESSION'].includes(error.code)) return 'finished'
      throw error
    }
  }

  tryStartupStart(dependency: string, subject?: Pick<RecoveryCandidate, 'key' | 'operation'>): ((outcome: RecoveryCheck) => void) | undefined {
    return this.startupStarts.tryAcquire(dependency, subject)
  }

  queueSnapshot() {
    return { observation: this.startupObservations.snapshot(), start: this.startupStarts.snapshot() }
  }

  private enqueueStartupStart(session: AgentMuxStoredAgentSession, root: AgentMuxContinuityOperation): void {
    if (this.readyStartupStarts.get(session.agentSessionId)?.source.operation === root.operationId) return
    const active = root.supervision && session.continuityOperations?.[root.supervision.activeAttemptOperationId]
    const at = root.supervision?.nextAttemptAt ?? active?.nextActionAt ?? root.observedAt
    this.startupObservations.offer({ key: session.agentSessionId, operation: root.operationId,
      dependency: startupQualificationDependency(session, root), notBefore: at, expedite: expediteStartup(session, root) })
  }

  private async qualifyStartupStart(candidate: RecoveryCandidate, session: AgentMuxStoredAgentSession, root: AgentMuxContinuityOperation): Promise<RecoveryCheck> {
    const id = candidate.key
    if (this.tails.has(id)) return 'deferred'
    const active = root.supervision && session.continuityOperations?.[root.supervision.activeAttemptOperationId]
    if (!startupPreflightPending(root, active)) {
      await this.serialize(id, () => this.advance(id, root.operationId))
      const next = this.startupObservations.pending(id)
      return next?.operation === root.operationId && next.dependency === startupPreparationDependency(session)
        ? 'progress' : 'finished'
    }
    if (!this.canPrepareStartupStart(candidate)) return 'deferred'
    // Recheck the original Session, but skip Provider and native history reads
    // for a still-idle first attempt while the host needs the resources.
    if (active === root && active.reason === 'start-capacity' && !active.timingOverride && !root.interruptedWorking) {
      const admission = agentContinuityAdmission({ session, trigger: root.trigger, policy: root.policy, admittedAt: root.admittedAt, now: Date.now() })
      if (admission.kind === 'resume' && admission.reason === 'confirmed-idle') {
        const pressured = await this.idleStartUnderPressure()
        if (!this.startupObservations.current(candidate)) return 'finished'
        if (pressured) { this.deferIdleStart(candidate); return 'finished' }
        if (this.tails.has(id)) return 'deferred'
      }
    }
    let preparation: 'deferred' | 'progress' | undefined
    const result = await this.serialize(id, () => this.deps.perform(operationInput(active), active.intentOperationId, undefined, undefined, {
      receipt: active, nativeHandle: session.nativeHandle,
      deferStart: (start, idle) => {
        if (!this.startupObservations.current(candidate)) return
        if (!this.canPrepareStartupStart(candidate)) { preparation = 'deferred'; return }
        preparation = 'progress'
        this.readyStartupStarts.set(id, { source: candidate, start, idle })
        this.startupStarts.offer({ key: id, operation: root.operationId, dependency: startupStartDependency(session), notBefore: Date.now() })
      }
    }))
    if (preparation) return preparation
    if (result.kind === 'reattachable') return 'progress'
    if (result.kind === 'pending' && result.reason === 'start-capacity' && active.reason !== 'start-capacity') return 'progress'
    return result.continuity?.operationId === active.operationId && startupPreflightPending(root, result.continuity) ? 'waiting' : 'finished'
  }

  private deferIdleStart(source: RecoveryCandidate): void {
    this.startupObservations.offer({ ...source, notBefore: Date.now() + startupObservationSchedule.quietIntervalMs })
  }

  private canPrepareStartupStart(candidate: RecoveryCandidate): boolean {
    if (this.readyStartupStarts.size >= startupObservationSchedule.concurrency) return false
    for (const { source } of this.readyStartupStarts.values()) if (source.dependency === candidate.dependency) return false
    return true
  }

  private async dispatchStartupStart(candidate: RecoveryCandidate): Promise<RecoveryCheck> {
    const { key: id, operation } = candidate
    const ready = this.readyStartupStarts.get(id)
    if (!ready || ready.source.operation !== operation || !this.startupStarts.current(candidate)) return 'finished'
    this.readyStartupStarts.delete(id)
    const requalify = () => {
      if (!this.startupObservations.pending(id)) this.startupObservations.offer(ready.source)
    }
    if (this.tails.has(id)) {
      requalify()
      return 'finished'
    }
    try {
      if (ready.idle) {
        const pressured = await this.idleStartUnderPressure()
        if (!this.startupStarts.current(candidate) || this.startupObservations.pending(id)) return 'finished'
        if (pressured) { this.deferIdleStart(ready.source); return 'finished' }
        if (this.tails.has(id)) { requalify(); return 'finished' }
      }
      return startupStartFeedback(await this.serialize(id, ready.start))
    } catch (error) {
      if (this.disposed) return 'finished'
      // Requalify only this original candidate. A stale preparation grants no lifecycle permission.
      requalify()
      if (error instanceof AgentMuxError && ['AGENT_CONTINUITY_SUPERSEDED', 'STALE_AGENT_SESSION'].includes(error.code)) return 'finished'
      throw error
    }
  }

  schedule(input: AgentMuxAgentContinuityInput, receipt: AgentMuxContinuityOperation, current?: AgentMuxStoredAgentSession,
    assertCurrent?: ContinuityInputAuthor['assertCurrent']): void {
    if (receipt.kind === 'pending' && current && startupBackgroundReceipt(current)?.operationId === receipt.operationId) {
      this.observe(current)
      return
    }
    if (this.disposed || receipt.action) return
    const rootId = receipt.intentOperationId ?? (receipt.supervision ? receipt.operationId : undefined)
    if (rootId) {
      const roots = this.roots.get(input.agentSessionId) ?? new Set<string>(); roots.add(rootId); this.roots.set(input.agentSessionId, roots)
      if (receipt.supervision && terminal(receipt.supervision.phase)) this.wake(input.agentSessionId)
      else if (receipt.nextActionAt !== undefined) this.at(input.agentSessionId, rootId, receipt.nextActionAt, () => this.wake(input.agentSessionId))
      else this.wake(input.agentSessionId)
    } else if (receipt.nextActionAt !== undefined) {
      const author = assertCurrent && receipt.launchInput?.authorCheck === 'current'
        ? { assertCurrent, recheck: { admittedAt: receipt.admittedAt, nextActionAt: receipt.nextActionAt } } : undefined
      this.at(input.agentSessionId, receipt.operationId, receipt.nextActionAt, () => {
        void this.serialize(input.agentSessionId, async () => {
          const current = await this.deps.read(input.agentSessionId)
          if (!this.disposed && current && sameRun(current.run, input.expectedRun) && current.continuity?.operationId === input.operationId) {
            await this.deps.perform(input, undefined, undefined, undefined, undefined, author)
          }
        }).catch(error => this.deps.failed(input.agentSessionId, error))
      })
    } else if (receipt.launchInput) this.clearTimer(input.agentSessionId, receipt.operationId)
  }

  wake(id: string): void {
    if (this.disposed || !this.roots.has(id) || this.queued.has(id)) return
    this.queued.add(id)
    void this.serialize(id, async () => {
      this.queued.delete(id)
      if (this.disposed) return
      for (const rootId of [...(this.roots.get(id) ?? [])]) await this.advance(id, rootId)
    }).catch(error => this.deps.failed(id, error))
  }

  private at(id: string, operationId: string, at: number, execute: () => void): void {
    const key = JSON.stringify([id, operationId]), previous = this.timers.get(key)
    if (previous) clearTimeout(previous)
    const timer = setTimeout(() => { this.timers.delete(key); if (!this.disposed) execute() }, Math.min(0x7fffffff, Math.max(0, at - Date.now())))
    timer.unref?.(); this.timers.set(key, timer)
  }

  private clearTimer(id: string, operationId: string): void {
    const key = JSON.stringify([id, operationId]), timer = this.timers.get(key)
    if (timer) clearTimeout(timer)
    this.timers.delete(key)
  }

  private closeWatch(id: string): void {
    const watch = this.watches.get(id); this.watches.delete(id)
    if (!watch?.close) return
    const closing = watch.close().catch(error => this.deps.failed(id, error)).finally(() => this.closing.delete(closing))
    this.closing.add(closing)
  }

  private release(id: string): void {
    for (const rootId of this.roots.get(id) ?? []) { this.clearTimer(id, rootId); this.reobservations.delete(JSON.stringify([id, rootId])) }
    this.roots.delete(id); this.facts.delete(id); this.watchErrors.delete(id); this.closeWatch(id)
  }

  private async watch(id: string, run: CtxmuxAdapterRun): Promise<void> {
    if (this.disposed || this.watches.get(id)?.run === run.runId) return
    this.closeWatch(id)
    const owner: { run: string; close?: () => Promise<void> } = { run: run.runId }; this.watches.set(id, owner)
    try {
      const close = await this.observation(() => this.deps.watch(run, error => {
        if (this.watches.get(id) !== owner) return
        if (error) { this.watchErrors.set(id, { run: run.runId, error }); this.deps.failed(id, error, { runId: run.runId }) }
        this.closeWatch(id); this.wake(id)
      }), close => close())
      if (this.disposed || this.watches.get(id) !== owner) await close()
      else owner.close = close
    } catch (error) { if (this.watches.get(id) === owner) this.watches.delete(id); throw error }
  }

  private async save(session: AgentMuxStoredAgentSession, root: AgentMuxContinuityOperation, supervision: AgentMuxContinuitySupervision,
    extra?: AgentMuxContinuityOperation, options?: {
      observation?: { rechecks: number; nextActionAt?: number }
      bindingChange?: StartupRetryBindingChange
    }): Promise<AgentMuxStoredAgentSession> {
    return await this.deps.update(session, current => {
      const original = current.continuityOperations?.[root.operationId]
      // The update owner refreshes a stale projection from the Store before
      // retrying. Its cached binding may never have seen this change.
      if (options?.bindingChange && (!original || startupRetryBindingChange(current, original) !== options.bindingChange)) {
        throw new AgentMuxError('The original recovery binding changed during observation.', 'STALE_AGENT_SESSION')
      }
      if (!original?.supervision || !isDeepStrictEqual(original.supervision, root.supervision)) throw new AgentMuxError('The original recovery intent changed during observation.', 'AGENT_CONTINUITY_SUPERSEDED')
      const observation = options?.observation
      const updated = { ...original, supervision, ...(observation ?? {}) }
      if (observation && observation.nextActionAt === undefined) delete updated.nextActionAt
      return { ...current, continuityOperations: { ...current.continuityOperations, [root.operationId]: updated, ...(extra ? { [extra.operationId]: extra } : {}) },
        ...(extra ? { continuity: extra } : current.continuity?.operationId === root.operationId ? { continuity: updated } : {}), updatedAt: Math.max(current.updatedAt + 1, Date.now()) }
    }, root.operationId)
  }

  private async advance(id: string, rootId: string, bindingCandidate?: RecoveryCandidate): Promise<void | 'deferred'> {
    const session = bindingCandidate ? await this.observation(() => this.deps.readStartup(id)) : await this.deps.read(id)
    const root = session?.continuityOperations?.[rootId], supervision = root?.supervision
    if (this.disposed || bindingCandidate && !this.startupObservations.current(bindingCandidate)) return
    const bindingChange = session && root && startupRetryBindingChange(session, root)
    if (bindingCandidate && !bindingChange) {
      if (!session || !root || !isStartupBackendRetry(root)) return
      return 'deferred'
    }
    if (!session || !root || !supervision) { this.release(id); return }
    if (terminal(supervision.phase)) {
      const reobservation = JSON.stringify([id, rootId])
      if (supervision.phase === 'paused' && this.reobservations.has(reobservation)) {
        // A regular Session publication cannot revoke an exact wake waiting on
        // this SID owner. Consume it only after the observing state is durable.
        await this.save(session, root, { ...supervision, phase: 'observing', observedAt: Date.now() }, undefined,
          { observation: { rechecks: 0, ...(supervision.attemptCount === 0 ? { nextActionAt: Date.now() } : {}) } })
        this.reobservations.delete(reobservation)
        return await this.advance(id, rootId)
      }
      this.clearTimer(id, rootId); this.roots.get(id)?.delete(rootId)
      if (!this.roots.get(id)?.size) this.release(id)
      return
    }
    const active = session.continuityOperations?.[supervision.activeAttemptOperationId]
    if (startupPreflightPending(root, active) && startupStartOperation(session, rootId)) {
      this.enqueueStartupStart(session, root)
      return
    }
    const settle = async (phase: AgentMuxContinuitySupervision['phase'], reason: string, process?: AgentMuxContinuitySupervision['process']) => {
      const next = { ...supervision, phase, reason, ...(process ? { process } : {}), observedAt: Date.now() }; delete next.nextAttemptAt
      // Both original reads succeeded. Uncertainty about why the Run ended is
      // independent of a previous failure to read its lifecycle or status.
      const resolved = reason === 'exit-outcome-unverified' && supervision.observationError
      if (resolved) delete next.observationError
      await this.save(session, root, next, undefined, bindingChange ? { bindingChange } : resolved ? { observation: { rechecks: 0 } } : undefined)
      if (terminal(phase)) { this.clearTimer(id, rootId); this.roots.get(id)?.delete(rootId); if (!this.roots.get(id)?.size) this.release(id) }
    }
    if (bindingChange === 'host-changed') {
      this.release(id)
      this.deps.failed(id, new AgentMuxError('The original recovery Host changed; its metadata and Run are retained.', 'AGENT_CONTINUITY_SUPERSEDED'),
        active?.newRun ?? active?.previousRun ?? root.previousRun)
      return
    }
    if (bindingChange) {
      try { return await settle('paused', bindingChange) }
      catch (error) {
        if (!bindingCandidate && !this.disposed) this.enqueueStartupStart(session, root)
        throw error
      }
    }
    if (session.hostId !== 'local') { this.release(id); throw new AgentMuxError('The original recovery Host changed; its metadata and Run are retained.', 'AGENT_CONTINUITY_SUPERSEDED') }
    if (active && supervision.attemptCount === 0) {
      if (active.operationId !== rootId || !sameRun(active.previousRun, session.run)) return await settle('paused', 'current-run-changed')
      if (active.nextActionAt === undefined) return await settle('paused', active.reason)
      if (active.nextActionAt !== undefined && active.nextActionAt > Date.now()) {
        this.at(id, rootId, active.nextActionAt, () => this.wake(id)); return
      }
      await this.deps.perform(operationInput(active)); return
    }
    if (!active || !root.nativeTarget || !matchesProviderNativeSessionTarget(root.nativeTarget, session.nativeHandle) ||
      !matchesProviderNativeSessionTarget(root.nativeTarget, active.nativeTarget) || !matchesProviderNativeSessionTarget(active.nativeTarget, session.nativeHandle)) return await settle('paused', 'original-target-changed')
    const nativeTarget = root.nativeTarget
    if (supervision.observationError && root.nextActionAt !== undefined && root.nextActionAt > Date.now()) {
      this.at(id, rootId, root.nextActionAt, () => this.wake(id)); return
    }
    const recheckObservation = async (error: unknown, reason: 'lifecycle-unverified' | 'runtime-unverified', process?: AgentMuxContinuitySupervision['process']) => {
      if (this.disposed) return
      const now = Date.now(), rechecks = root.rechecks + 1
      const nextActionAt = rechecks < root.policy.recheckMaxAttempts ? Math.min(Number.MAX_SAFE_INTEGER, now + root.policy.recheckIntervalMs) : undefined
      await this.save(session, root, { ...supervision, phase: nextActionAt === undefined ? 'paused' : supervision.phase,
        reason, observedAt: now, ...(process ? { process } : {}),
        observationError: { code: error instanceof AgentMuxError ? error.code : 'AGENT_CONTINUITY_OBSERVATION_UNCONFIRMED',
          message: error instanceof Error ? error.message : String(error), observedAt: now } }, undefined,
        { observation: { rechecks, ...(nextActionAt === undefined ? {} : { nextActionAt }) } })
      if (nextActionAt !== undefined) this.at(id, rootId, nextActionAt, () => this.wake(id))
    }
    // A failed lifecycle read cannot clear a Stop or consume the scheduled retry.
    let lifecycle: Awaited<ReturnType<Dependencies['lifecycle']>>
    try { lifecycle = await this.observation(() => this.deps.lifecycle(id)) }
    catch (error) { return await recheckObservation(error, 'lifecycle-unverified') }
    const activeRun = active.newRun ?? (active.frontendReconnect || active.kind === 'reattachable' ? active.previousRun : undefined)
    const startRefused = active.kind === 'unavailable' && active.reason === 'start-not-applied'
    const controlledRun = activeRun ?? (startRefused ? active.previousRun : undefined)
    if (lifecycle?.kind === 'stop' && controlledRun && sameRun(lifecycle.expectedRun, session.run) &&
      sameRun(controlledRun, session.run)) return await settle('cancelled', 'user-stop')
    const cancellation = supervision.cancellation
    if (cancellation && activeRun && sameRun(cancellation.run, activeRun) &&
      sameRun(cancellation.run, session.run) && matchesProviderNativeSessionTarget(root.nativeTarget, cancellation.nativeTarget) && matchesProviderNativeSessionTarget(cancellation.nativeTarget, session.nativeHandle)) return await settle('cancelled', 'explicit-cancellation')
    const sameRunFrontend = frontendOnly(root, session.run)
    const pendingFrontendOnly = (sameRunFrontend || active.trigger === 'manual' && active.intentOperationId === rootId) &&
      active.frontendReconnect && active.kind === 'pending' && activeRun && sameRun(activeRun, session.run)
    const continueOriginalOperation = async () => {
      if (active.kind === 'pending' && active.nextActionAt === undefined && active.rechecks >= root.policy.recheckMaxAttempts) {
        return await settle('paused', isUnstartedStartupRetry(root, active) ? active.reason : 'original-operation-unconfirmed')
      }
      if (active.nextActionAt !== undefined && active.nextActionAt > Date.now()) {
        this.at(id, rootId, active.nextActionAt, () => this.wake(id)); return
      }
      await this.deps.perform(operationInput(active), active.intentOperationId)
    }
    const retryBackend = async (reason: string, process?: AgentMuxContinuitySupervision['process']) => {
      if (supervision.attemptCount >= supervision.attemptLimit) return await settle('paused', 'retry-budget-exhausted', process)
      if (supervision.phase !== 'retry-wait' || supervision.nextAttemptAt === undefined) {
        const base = agentContinuityRetryBaseDelay(root.policy, supervision.attemptCount)
        // Stagger automatic retries for Sessions sharing the same Runtime.
        const bound = Math.min(1000, Math.floor(base / 4)), digest = createHash('sha256').update(JSON.stringify([id, rootId, supervision.attemptCount + 1])).digest()
        const nextAttemptAt = Math.min(Number.MAX_SAFE_INTEGER, Date.now() + base + (bound ? digest.readUInt32BE(0) % (bound + 1) : 0))
        await this.save(session, root, { ...supervision, phase: 'retry-wait', reason, ...(process ? { process } : {}),
          nextAttemptAt, observedAt: Date.now() })
        this.at(id, rootId, nextAttemptAt, () => this.wake(id)); return
      }
      if (supervision.nextAttemptAt > Date.now()) { this.at(id, rootId, supervision.nextAttemptAt, () => this.wake(id)); return }
      const staged = isAutomaticStartupBackend(root) && isAutomaticStartupBackend(active)
      const attemptCount = supervision.attemptCount + 1
      const operationId = recoveryAttemptId(id, rootId, attemptCount)
      const attempt: AgentMuxContinuityOperation = { operationId, agentSessionId: id, intentOperationId: rootId, ...optionalInputEpoch(root.inputEpoch), trigger: root.trigger, ...(root.standingIntent ? { standingIntent: root.standingIntent } : {}), policy: root.policy,
        previousRun: { ...session.run }, nativeTarget: structuredClone(nativeTarget), admittedAt: Date.now(), observedAt: Date.now(), rechecks: 0,
        kind: 'pending', reason: staged ? 'start-capacity' : 'runtime-unverified', evidence: process ? { kind: 'run-ended', state: 'exited', observedAt: process.observedAt } : active.evidence,
        interruptedWorking: false, recoveryInputs: { reminder: '', continuation: '' } }
      const next = { ...supervision, phase: 'observing' as const, reason: staged ? 'attempt-preparing' : 'attempt-admitted', activeAttemptOperationId: operationId,
        attemptCount: staged ? supervision.attemptCount : attemptCount, observedAt: Date.now() }
      delete next.nextAttemptAt
      delete next.observationError
      const saved = await this.save(session, root, next, attempt, { observation: { rechecks: 0 } })
      if (this.disposed) return
      if (staged) this.observe(saved)
      else await this.deps.perform(operationInput(attempt), rootId)
    }
    if (startRefused && !activeRun && sameRun(active.previousRun, session.run)) {
      if (active.errorCode === 'CTXMUX_backend_unavailable' && !root.launchInput && !root.messageInput && !active.launchInput && !active.messageInput) {
        return await retryBackend('runtime-start-refused')
      }
      return await settle('paused', 'start-not-applied')
    }
    if (!activeRun || !sameRun(activeRun, session.run) || active.frontendReconnect && active.kind === 'pending' && !pendingFrontendOnly) {
      if (!sameRun(active.previousRun, session.run)) return await settle('paused', 'current-run-changed')
      // Prepared/unknown Start is the same original action. Its own re-entry never starts again.
      if (active.kind === 'starting' || active.reason === 'operation-unconfirmed' || active.kind === 'pending') {
        return await continueOriginalOperation()
      }
      return await settle('paused', 'original-start-unconfirmed')
    }
    let run: CtxmuxAdapterRun
    try {
      const watchError = this.watchErrors.get(id); this.watchErrors.delete(id)
      if (watchError?.run === session.run.runId) throw watchError.error
      run = await this.observation(() => this.deps.status(session, root.trigger === 'startup' ? this.startupStatusSignal() : undefined)); if (run.state.type === 'running') await this.watch(id, run); else this.closeWatch(id)
    }
    catch (error) {
      return await recheckObservation(error, 'runtime-unverified', { run: { ...session.run }, state: 'unknown', observedAt: Date.now() })
    }
    if (run.runId !== session.run.runId || run.workspacePath !== session.workspacePath) return await settle('paused', 'current-run-changed')
    const process = observedProcess(run)
    if (run.state.type === 'running') {
      // Reconcile this exact pending frontend only while its original backend
      // is alive; an ended frontend-only Run cannot turn into an automatic Start.
      if (pendingFrontendOnly) return await continueOriginalOperation()
      const frontend = await this.deps.frontend?.(session)
      const exactFrontend = frontend && sameRun(frontend.run, session.run) ? frontend : undefined
      const failedFrontend = exactFrontend?.state === 'detached' && exactFrontend.backendState === 'running' &&
        typeof exactFrontend.exitCode === 'number' && exactFrontend.exitCode !== 0
      if (failedFrontend) {
        if (supervision.attemptCount >= supervision.attemptLimit) return await settle('paused', 'frontend-retry-budget-exhausted', process)
        if (supervision.phase !== 'retry-wait' || supervision.nextAttemptAt === undefined) {
          const base = agentContinuityRetryBaseDelay(root.policy, supervision.attemptCount)
          const nextAttemptAt = Math.min(Number.MAX_SAFE_INTEGER, Date.now() + base)
          await this.save(session, root, { ...supervision, phase: 'retry-wait', reason: 'frontend-nonzero-exit', process, nextAttemptAt, observedAt: Date.now() })
          this.at(id, rootId, nextAttemptAt, () => this.wake(id)); return
        }
        if (supervision.nextAttemptAt > Date.now()) { this.at(id, rootId, supervision.nextAttemptAt, () => this.wake(id)); return }
        const attemptCount = supervision.attemptCount + 1
        const operationId = 'frontend-' + createHash('sha256').update(JSON.stringify([id, rootId, attemptCount])).digest('base64url')
        const attempt: AgentMuxContinuityOperation = { operationId, agentSessionId: id, intentOperationId: rootId, ...optionalInputEpoch(root.inputEpoch), trigger: root.trigger, ...(root.standingIntent ? { standingIntent: root.standingIntent } : {}), policy: root.policy,
          previousRun: { ...session.run }, nativeTarget: structuredClone(root.nativeTarget), admittedAt: Date.now(), observedAt: Date.now(), rechecks: 0,
          kind: 'pending', reason: 'runtime-unverified', evidence: { kind: 'run-running', observedAt: Date.now() },
          interruptedWorking: false, recoveryInputs: { reminder: '', continuation: '' } }
        const next = { ...supervision, phase: 'observing' as const, reason: 'frontend-attempt-admitted', activeAttemptOperationId: operationId, attemptCount, observedAt: Date.now() }
        delete next.nextAttemptAt
        await this.save(session, root, next, attempt, { observation: { rechecks: 0 } })
        if (!this.disposed) await this.deps.perform(operationInput(attempt), rootId)
        return
      }
      if (session.nativeActor?.frontendControl) {
        if (exactFrontend?.state === 'detached' && exactFrontend.exitCode === 0) return await settle('settled', 'frontend-normal-exit', process)
        // Provider attachment is a connection fact, independent of terminal capability.
        // An old ACK without this generation stays untouched; neither fact proves bootstrap.
        // Keep this admitted intent quiet but live for a later exact frontend exit;
        // every further attempt still consumes its original, durable finite budget.
        if (exactFrontend?.state === 'attached' && (!active.frontendReconnect || exactFrontend.frontendId === active.frontendReconnect.frontendId)) {
          if (supervision.phase !== 'observing' || supervision.reason !== 'frontend-attached') await this.save(session, root,
            { ...supervision, phase: 'observing', reason: 'frontend-attached', process, observedAt: Date.now() })
          return
        }
        // Unknown attachment cannot retire the still-running Run's lifecycle reader.
        // Its later authoritative exit must advance this same finite recovery intent.
        if (supervision.phase !== 'observing' || supervision.reason !== 'provider-unverified' ||
          supervision.process?.state !== 'running' || !sameRun(supervision.process.run, session.run)) await this.save(session, root,
          { ...supervision, phase: 'observing', reason: 'provider-unverified', process, observedAt: Date.now() })
        return
      }
      const context = supervision.contextEvidence
      if (context && sameRun(context.run, session.run) && matchesProviderNativeSessionTarget(root.nativeTarget, context.nativeTarget) && matchesProviderNativeSessionTarget(context.nativeTarget, session.nativeHandle)) return await settle('settled', 'context-observed', process)
      if (supervision.phase !== 'observing' || supervision.process?.state !== 'running' || !sameRun(supervision.process.run, session.run)) {
        await this.save(session, root, { ...supervision, phase: 'observing', reason: 'context-unconfirmed', process, observedAt: Date.now() }, undefined, { observation: { rechecks: root.rechecks } })
      }
      return
    }
    // A same-Run frontend observation admits no replacement backend. Existing
    // native-resume roots retain their separately authorized lifecycle policy.
    if (sameRunFrontend) return await settle('settled', 'frontend-backend-ended', process)
    const code = verifiedExitCode(run)
    if (code === undefined) return await settle('paused', 'exit-outcome-unverified', process)
    if (code === 0) return await settle('settled', 'normal-exit', process)
    if (!root.policy.resumeAfterExit) return await settle('paused', 'resume-disabled', process)
    return await retryBackend('confirmed-nonzero-exit', process)
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.startupObservations.close()
    this.startupStarts.close()
    this.readyStartupStarts.clear()
    this.observationController.abort(new AgentMuxError('Original recovery observation owner was disposed; lifecycle and input receipts are retained.', 'AGENT_CONTINUITY_OBSERVATION_CANCELLED'))
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear(); this.roots.clear(); this.facts.clear(); this.reobservations.clear(); this.watchErrors.clear()
    for (const id of this.watches.keys()) this.closeWatch(id)
    await Promise.allSettled([...this.tails.values()])
    await Promise.allSettled([...this.closing])
  }
}
