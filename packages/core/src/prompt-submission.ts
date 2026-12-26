import { agentInputIdentity, type AgentInputIdentity } from './agent-input-identity.js'
import { withAgentInputClaimLease, type AgentInputClaimLease } from './agent-input-claim-lease.js'
import type { AgentInputCarrier, AgentInputHandoff } from './agent-input-handoff.js'
import type { InputPerformanceHandle, InputPerformanceStage } from './performance-diagnostics.js'
import { isTransportUnavailable } from './agent-input-recheck.js'
import { isNativeTransportGap, readAgentPromptPreparationWait, type AgentPromptPreparationRetryFence } from './prompt-preparation.js'
import { createHash } from 'node:crypto'
import { fileUploadRevision } from './public-rpc-files.js'
import { prepareInputImages, inputImageMembership, type AgentInputResourceOwner } from './agent-input-resource.js'
import { isDeepStrictEqual } from 'node:util'
import { AgentProviderRegistry, type AgentProviderPromptExecutionContext, type AgentProviderPreparedPromptTransport } from './agent-provider.js'
import { agentTurnCompletionIdentity, agentTurnEndBoundary, restoredInputOrigin, cloneSession, sameNativeHandle, sameRun } from './agent-session-identity.js'
import { sessionSemanticResumeSourceRuns } from './agent-session-resume-sources.js'
import { hasSelectedNativeTarget } from './agent-native-source.js'
import { agentHasActiveSubagents, subagentScopeMatches } from './agent-subagent-state.js'
import { invalidateAgentIdleEvidence, nativeTurnCutAtInputClaim } from './agent-semantic-state.js'
import { AgentMuxAgentSessionRegistry } from './agent-session-registry.js'
import type { AgentMuxAgentSessionStore } from './agent-session-store.js'
import { assertTerminalReceiptOwner, normalizePromptInputIntent, terminalPromptPhaseOperationIdentity } from './prompt-submission-record.js'
import { inputChunkBytes, retainedInputFits } from './recoverable-input-frame.js'
import { AgentMuxClientEventPublisher } from './client-event-publisher.js'
import type { AgentCapabilityBinding } from './agent-capability.js'
import {
  CtxmuxRunAdapter,
  type CtxmuxAdapterRun
} from './ctxmux-run-adapter.js'
import { AgentMuxError, agentMuxCancellationError } from './errors.js'
import { agentPromptInputId, agentPromptNotApplied, validateAgentPromptInputKey, assertAgentInputEpoch, type AgentPromptAdmissionIntent, type AgentPromptInputKey, type AgentPromptCondition } from './agent-prompt-condition.js'
import { AgentScreenEvidenceStore } from './screen-evidence.js'
import { createNativeInputCorrelation, nativeInputSourceId } from './native-input-correlation.js'
import { agentInteractionActiveRequest, agentInteractionResponseUnavailableReason } from './agent-interaction-state.js'
import type { AgentMuxMessageIdleBoundary } from './agent-message-notification.js'
import type {
  AgentMuxAgentSession,
  AgentMuxRunRef,
  AgentMuxStoredAgentSession,
  AgentPromptInputPlan,
  AgentNativePromptInputPlan,
  AgentPromptExecution,
  AgentPromptMessageContent,
  AgentFuturePromptOccurrence,
  AgentTerminalPromptDeliveryState,
  AgentTerminalPromptReadinessState,
  AgentTerminalInputPhaseState,
  AgentTerminalInputChunkState
} from './types.js'

function observeInput<T>(diagnostic: InputPerformanceHandle | undefined, phase: Exclude<InputPerformanceStage, 'queued'>,
  read: () => Promise<T>, detail?: 'input-journal' | 'native-receipt'): Promise<T> {
  return diagnostic ? diagnostic.measure(phase, read, detail) : read()
}

const TERMINAL_PROMPT_RENDER_TIMEOUT_MS = 10_000

/** Bound the optional initial-composer observation; expiry never disables prompt input. */
const TERMINAL_COMPOSER_READY_TIMEOUT_MS = 120_000

function promptBelongsToPreviousNativeSource(session: AgentMuxAgentSession, submissionId: string): boolean {
  return [session.nativeConfirmation, ...(session.nativeConfirmationHistory ?? [])]
    .some(receipt => receipt?.previousPromptSubmissionId === submissionId)
}

function promptFailureCauseDetail(error: unknown): string {
  const cause = error instanceof AgentMuxError
    ? { code: error.code, name: error.name, message: error.message, ...(error.detail === undefined ? {} : { detail: error.detail }),
      ...(error.controlFailure === undefined ? {} : { controlFailure: error.controlFailure }) }
    : { code: error instanceof Error ? error.name : 'unknown', message: error instanceof Error ? error.message : String(error) }
  return JSON.stringify(cause)
}

/** Invocation-local pre-input failure; it says nothing about an older logical operation. */
export function promptPreparationFailure(error: unknown): AgentMuxError {
  if (error instanceof AgentMuxError && error.code === 'AGENT_PROMPT_PREPARATION_FAILED') return error
  const wait = readAgentPromptPreparationWait({ code: 'AGENT_PROMPT_PREPARATION_FAILED', detail: promptFailureCauseDetail(error) })
  const message = wait?.reason === 'context-compaction'
    ? 'The Agent is compacting its context. The original message is kept; retry shortly after compaction finishes.'
    : wait?.reason === 'native-busy' ? 'The Agent is temporarily preparing its native input. The original message is kept; retry shortly.'
    : 'This call ended during read-only preparation before attempting input. The original operation and healthy terminal are kept.'
  const failure = new AgentMuxError(message,
    'AGENT_PROMPT_PREPARATION_FAILED', promptFailureCauseDetail(error), { disposition: 'not_applied', confirmedInputBytes: 0 })
  Object.defineProperty(failure, 'cause', { value: error, configurable: true })
  return failure
}

/** One original pre-input observation, not durable authorization or another submission owner. */
export type AgentPromptProtocolInputBoundary = {
  /** Propagate a failed preclaim Session/Run read to the waiting input owner. */
  targetReadFailed?: (error: unknown) => never
  requiresFrozenCursor: boolean
  acknowledged?: { startByte: number; endByte: number; processId: number | null }
  nativeReplyGaps?: { startByte: number; endByte: number }[]
  invalid: boolean
  pending?: number
  origin?: { inputByte: number | null; processId: number | null }
  cancelled?: Error
  /** Invocation-local lane release; closed before any claim may be persisted. */
  preclaim?: { interruption: Error; claimStarted: boolean; observation?: {
    phase: AgentPromptPreparationPhase
    phaseEnteredAt: number
    lastCompletedPhase: AgentPromptPreparationPhase | null
    lastPhaseCompletedAt: number | null
    deadline: number
    pane: { predicateEvaluations: number; predicateEvaluationsCapped: boolean; lastPredicateResult: boolean | null
      frameObservedAt: number | null; outputThroughByte: number | null; geometryRevision: number | null
      evidenceGeneration: number | null; authoritative: boolean | null; completeFrameAvailable: true | null
      cols: number | null; rows: number | null; cursor: { row: number; column: number } | null } | null
  } }
}

/** Join owner-confirmed Native reply gaps before the original request acquires its input claim. */
export async function creditNativeTerminalReplyInput(
  kernel: Pick<CtxmuxRunAdapter, 'confirmNativeTerminalReplyInput'>, protocol: AgentPromptProtocolInputBoundary | undefined,
  run: CtxmuxAdapterRun, signal: AbortSignal
): Promise<void> {
  const ready = () => protocol?.preclaim?.claimStarted === false &&
    !protocol.invalid && !protocol.pending && !protocol.cancelled
  if (!run.terminalReplyProfile || !protocol || !ready()) return
  const { origin, acknowledged, nativeReplyGaps, requiresFrozenCursor } = protocol
  // Manual Send confirms its mouse ACK's opening boundary. Unrelated trailing bytes remain admissible.
  const startByte = origin?.inputByte, cursor = run.acceptedInputBytes
  const endByte = requiresFrozenCursor ? cursor : acknowledged?.endByte ?? null
  if (!origin || startByte == null || cursor === null || endByte === null || endByte > cursor || startByte >= endByte || origin.processId !== run.pid ||
      acknowledged && (acknowledged.processId !== run.pid || acknowledged.endByte > endByte)) return
  const confirmed = acknowledged && acknowledged.endByte > startByte ? acknowledged : undefined
  const gaps = confirmed ? [
    ...(nativeReplyGaps ?? []),
    { startByte, endByte: confirmed.startByte },
    { startByte: confirmed.endByte, endByte }
  ].filter(gap => gap.startByte < gap.endByte) : [{ startByte, endByte }]
  if (!gaps.length || !await kernel.confirmNativeTerminalReplyInput(run, gaps, signal)) return
  // A competing input observation can replace the provisional boundary while this read is pending.
  if (!signal.aborted && ready() && protocol.origin === origin && origin.inputByte === startByte && protocol.acknowledged === acknowledged) {
    protocol.acknowledged = { startByte: Math.min(startByte, confirmed?.startByte ?? startByte), endByte, processId: run.pid }
    delete protocol.nativeReplyGaps
  }
}

/** Diagnostic locations within one original preclaim budget; never input authority. */
export type AgentPromptPreparationPhase = 'input-lane' | 'current-run' | 'submission-store' |
  'session-refresh' | 'current-pane' | 'native-transport-verifier' | 'final-run-status' | 'claim-entry'

export function beginPromptPreparationPhase(boundary: AgentPromptProtocolInputBoundary | undefined, phase: AgentPromptPreparationPhase): void {
  const preclaim = boundary?.preclaim
  if (!preclaim?.observation || preclaim.claimStarted) return
  preclaim.observation.phase = phase
  preclaim.observation.phaseEnteredAt = Date.now()
}

export function completePromptPreparationPhase(boundary: AgentPromptProtocolInputBoundary | undefined): void {
  const preclaim = boundary?.preclaim
  if (!preclaim?.observation || preclaim.claimStarted) return
  preclaim.observation.lastCompletedPhase = preclaim.observation.phase
  preclaim.observation.lastPhaseCompletedAt = Date.now()
}

/** Serialize now: a later return must not change the original emitted timeout. */
export function promptPreparationObservationDetail(boundary: AgentPromptProtocolInputBoundary | undefined): string | undefined {
  const observation = boundary?.preclaim?.observation
  // Diagnostics retain the original phase/reason even when a pane was incomplete.
  // These records are never input qualification or retry authority.
  return observation ? JSON.stringify({ preclaimObservation: observation }) : undefined
}

export type AgentPromptTransportQualification = Readonly<{
  agentSessionId: string
  run: AgentMuxRunRef
  processId: number | null
  nativeHandleIdentity: string
  submissionId: string
  promptDigest: string
  inputByte: number
  deadline: number
  transport: AgentProviderPreparedPromptTransport
}>

/** Credit only this observation's contiguous, confirmed protocol bytes before its first claim. */
function preparedInputByte(qualified: AgentPromptTransportQualification, protocol?: AgentPromptProtocolInputBoundary): number {
  if (protocol?.cancelled) throw protocol.cancelled
  const range = protocol?.acknowledged
  if (protocol?.invalid || protocol?.nativeReplyGaps?.length || range && (range.processId !== qualified.processId ||
      range.endByte > qualified.inputByte && range.startByte > qualified.inputByte)) {
    throw new AgentMuxError('The original preparation input boundary is unconfirmed.', 'AGENT_PROMPT_IMMEDIATE_TRANSPORT_UNCONFIRMED')
  }
  return range ? Math.max(qualified.inputByte, range.endByte) : qualified.inputByte
}

/** Abandon only a read-only observation when its original preparation expires or is cancelled. */
export async function observePromptInput<T>(signal: AbortSignal, read: () => Promise<T>): Promise<T> {
  signal.throwIfAborted()
  let abort!: () => void
  const cancelled = new Promise<never>((_resolve, reject) => {
    abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
  })
  try { return await Promise.race([read(), cancelled]) }
  finally { signal.removeEventListener('abort', abort) }
}

function promptMessageIdentity(message: AgentPromptMessageContent | undefined): string {
  return JSON.stringify(message === undefined ? null : [message.userContent, message.systemContext,
    message.authorAgentSessionId, message.authorHuman === true, message.sourceDevice, message.sourceChannel, message.authorExternal, message.questionReply, message.a2aNotificationId, message.inputContext, message.inputContextSource, message.inputContextCaptureProof, message.inputImages, ...(message.focusTask === undefined ? [] : [message.focusTask]),
    ...(message.declaredTrigger === undefined ? [] : [message.declaredTrigger])])
}

/**
 * Details attached to readiness refusals are deliberately a small, machine-readable set of
 * lifecycle facts.  Keep this formatter local to the Core owner: prompt text, digests and PTY
 * bytes must never be copied into an error that may cross a client boundary.
 */
function promptReadinessDetail(
  fields: Readonly<Record<string, string | number | boolean | undefined>>
): string {
  return Object.entries(fields)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}=${String(value)}`)
    .join(' ')
}

function terminalPromptChunkIdentity(operationId: string, startByte: number, endByte: number): string {
  return createHash('sha256').update(JSON.stringify(['agentmux-terminal-chunk-v1', operationId, startByte, endByte])).digest('base64url')
}

/** Freeze the complete byte layout in the phase claim, before the first write. */
function terminalPromptInputPhase(runId: string, ownerInstanceId: string, operationId: string, startByte: number, data: string): AgentTerminalInputPhaseState {
  const bytes = Buffer.from(data), endByte = startByte + bytes.byteLength
  const phase: AgentTerminalInputPhaseState = { operationId, inputByteRange: { startByte, endByte }, acknowledged: false }
  const identity = { ownerInstanceId, operationId, expectedByte: startByte }
  if (retainedInputFits(runId, identity, bytes)) return phase
  const limit = inputChunkBytes(runId, { ...identity, operationId: terminalPromptChunkIdentity(operationId, startByte, endByte) })
  phase.chunks = []
  for (let start = startByte; start < endByte; start += limit) {
    const end = Math.min(start + limit, endByte)
    phase.chunks.push({ operationId: terminalPromptChunkIdentity(operationId, start, end),
      inputByteRange: { startByte: start, endByte: end }, acknowledged: false })
  }
  return phase
}

type PromptSubmissionDeps = {
  store: AgentMuxAgentSessionStore
  inputJournalId?: string
  inputResources?: AgentInputResourceOwner
  kernel: CtxmuxRunAdapter
  providers: AgentProviderRegistry
  registry: AgentMuxAgentSessionRegistry
  publisher: AgentMuxClientEventPublisher
  screenEvidence: AgentScreenEvidenceStore
  requireAgentSession: (agentSessionId: string) => AgentMuxStoredAgentSession
  providerArgs?: (session: AgentMuxAgentSession, run: CtxmuxAdapterRun) => readonly string[]
  providerCommand?: (session: AgentMuxAgentSession, run: CtxmuxAdapterRun) => string
  providerExecutionEnvironment?: (session: AgentMuxAgentSession) => Promise<Readonly<Record<string, string | undefined>> | undefined>
  providerNativeContext?: (session: AgentMuxAgentSession, run: CtxmuxAdapterRun) => Promise<AgentProviderPromptExecutionContext>
  /** Under the original Session input lock, refuse another saved producer contract. */
  assertUncontrolledInput?: (key: AgentPromptInputKey) => Promise<void>
  withUncontrolledInputClaim?: (key: AgentPromptInputKey, claim: () => Promise<AgentMuxStoredAgentSession>, notificationId?: string) => Promise<AgentMuxStoredAgentSession>
  /** A newly committed claim only; never invoked by receipt-only rejoin. */
  onInputAccepted?: (key: AgentPromptInputKey, at: number, dispatched: boolean) => Promise<void>
  assertAgentRun: (session: AgentMuxAgentSession, run: CtxmuxAdapterRun) => void
  updateExactAgentSession: (
    agentSessionId: string,
    expectedRun: AgentMuxRunRef,
    update: (current: AgentMuxStoredAgentSession) => AgentMuxStoredAgentSession,
    futureIntentId?: string,
    author?: Readonly<AgentCapabilityBinding>
  ) => Promise<AgentMuxStoredAgentSession>
}

/** Invocation-local authenticated author; never persisted as a reusable grant. */
export type AgentPromptInputAuthority = Readonly<{
  focusTask?: import('./focus-control.js').AgentMuxFocusTaskReference
  /** Producer attribution only; it never grants dispatch or Browser control. */
  inputContextSource?: import('./browser-input-context.js').BrowserInputContextSource
  authorProfile?: import('./author-profile.js').AgentPreparedAuthorProfile
  inputImages?: import('./agent-input-resource.js').AgentInputImage[]
  inputContextCaptureProof?: import('./agent-input-context-capture.js').AgentInputContextCaptureProof
  /** Only Core-authenticated Agent authors contribute the atomic metadata binding. */
  binding?: Readonly<AgentCapabilityBinding>
  /** Structured attribution from the trusted Host context; never supplied by prompt text. */
  externalAuthor?: import('./external-author.js').AgentExternalMessageAuthor
  assertCurrent(): Promise<void>
  /** Recheck an exact producer restriction against the Store's current Session. */
  assertSession?(current: AgentMuxStoredAgentSession): void
  /** Original input ownership, separate from a completed unary observation. */
  retainForAcceptedInput?: import('./agent-input-wait.js').AgentInputCallContext['retainAcceptedInputAuthority']
}>

export type AgentPostLaunchInputControl = Pick<AgentPromptInputAuthority, 'assertCurrent' | 'assertSession'> & { inputEpoch?: string; messageId?: string }

/** Private producer restrictions, never a public prompt option or reusable grant. */
export type AgentPromptInputControl = {
  /** Local evidence only. Never infer the dispatch phase from a wire error. */
  onNativeVerificationGap?: () => void
  authority?: AgentPromptInputAuthority
  authorizeDispatch?: (lease: AgentInputClaimLease, carrier: AgentInputCarrier) => Promise<import('./agent-input-wait.js').AgentInputDispatchLink | null>
  assertTerminalStartup?: (session: AgentMuxAgentSession) => void
  handoff?: AgentInputHandoff
  claimLease?: AgentInputClaimLease
  onlyIfUnclaimed?: boolean
  requiredNativeSource?: { providerId: string; nativeSessionId: string }
  idleOnly?: AgentMuxMessageIdleBoundary
  restoredFrom?: string
  /** An automatic producer may narrow native dispatch without granting admission. */
  nativeIdleOnly?: true
  recoveryInput?: import('./agent-input-wait.js').AgentInputCallContext['recoveryInput']
  futureReminderNoticeId?: string
  /** The original producer wrapped this prompt with its AMUX message identity. */
  messageId?: string
  /** A continuation keeps the original representation and payload. */
  frozenImageWire?: { imageDelivery: 'file-references' | undefined }
}

export function promptInteractionUnsettled(pending: AgentMuxStoredAgentSession['pendingInteraction']): boolean {
  return Boolean(pending && [pending.request, ...(pending.additionalRequests ?? [])].some(request =>
    request.kind !== 'permission' || !request.permissionHook?.nativeTurnEnded))
}

/** The same target must be addressable at observation and at admission. A missing
 * transcript locator cannot invalidate a known object. The Provider still checks the live actor. */
export function defaultNativePromptSource(current: AgentMuxStoredAgentSession, pid: number | null) {
  const handle = current.nativeHandle
  if (current.hostId !== 'local' || pid === null || handle?.kind !== 'provider' || handle.providerId !== current.providerId ||
      current.nativeBinding && !sameRun(current.nativeBinding.run, current.run) ||
      !hasSelectedNativeTarget(current) && (current.observedNativeHandle && !sameNativeHandle(current.observedNativeHandle, handle) ||
        current.nativeSourceObservation && sameRun(current.nativeSourceObservation.run, current.run) &&
          current.nativeSourceObservation.state !== 'unknown')) return undefined
  return { providerId: handle.providerId, nativeSessionId: handle.sessionId }
}

/**
 * Prompt 两阶段提交 owner（f-23q8faabh / T-004）：把 payload → 渲染验证 → submit 的状态机、
 * 服务窗降级（原则 11 第 2 类）与 composer readiness 观察从 client 里抽出来。client 退化为
 * facade：`submitAgentPrompt` 仍在 client 上做序列化与 timeline 记录，实际的 CtxMux 输入编排
 * 与降级都委托到这里。对外错误码与事件形状不变。屏幕证据仍由 {@link AgentScreenEvidenceStore}
 * 拥有，本模块只消费它。
 */
export class AgentPromptSubmissionCoordinator {
  private readonly readinessCancels = new Map<string, () => void>()

  constructor(private readonly deps: PromptSubmissionDeps) {}

  cancelAllReadiness(): void {
    for (const cancel of this.readinessCancels.values()) cancel()
    this.readinessCancels.clear()
  }

  /** Cancel one Run's screen observation when its authoritative process lifecycle ends. */
  cancelReadiness(agentSessionId: string): void {
    this.readinessCancels.get(agentSessionId)?.()
  }

  /** Called outside the input lane. A claimed/unknown original operation is never prepared anew. */
  async qualifyInputTransport(session: AgentMuxAgentSession, run: CtxmuxAdapterRun, submissionId: string,
    prompt: string, signal: AbortSignal, onPreparationStarted?: () => void,
    deadline = Date.now() + 40_000, retryFence?: AgentPromptPreparationRetryFence): Promise<AgentPromptTransportQualification | undefined> {
    const provider = this.deps.providers.get(session.providerId)
    if (provider.catalog.capabilities.promptExecution?.immediate !== 'interrupt-before-input' || !provider.preparePromptExecutionTransport) return undefined
    const current = await this.deps.registry.refresh(session.agentSessionId, session.run)
    const previous = current.promptCompletionAdmission
    const unfinished = previous && !previous.acknowledged && !current.terminalPromptSubmission?.submit.acknowledged &&
      !(previous.frameRefresh?.acknowledged && current.terminalPromptSubmission === undefined)
    if (previous?.submissionId === submissionId || current.terminalPromptSubmission?.submissionId === submissionId || unfinished) {
      if (retryFence) throw new AgentMuxError('Input was admitted while this original preparation was waiting. Automatic retry stopped; inspect the original receipt before manual recovery.', 'AGENT_PROMPT_RETRY_FENCE_CHANGED')
      return undefined
    }
    onPreparationStarted?.()
    try {
      this.deps.assertAgentRun(current, run)
      if (run.state.type !== 'running' || run.acceptedInputBytes === null) {
        throw new AgentMuxError('The original Run input fence is unconfirmed.', 'AGENT_PROMPT_IMMEDIATE_TRANSPORT_UNCONFIRMED')
      }
      const context: AgentProviderPromptExecutionContext = { args: this.deps.providerArgs?.(current, run) ?? run.args, workspacePath: current.workspacePath, signal,
        ...(current.hostId === 'local' && run.pid !== null ? { processId: run.pid } : {}),
        ...(current.nativeHandle ? { nativeHandle: current.nativeHandle } : {}),
        ...(current.nativePromptPredecessor?.run.runId === current.run.runId &&
          current.retiredRuns.at(-1)?.runId === current.nativePromptPredecessor.previousRun.runId
          ? { nativePromptPredecessor: current.nativePromptPredecessor } : {}) }
      const evidence = await provider.readPromptExecutionEvidence?.(context)
      const nativeSourceId = evidence?.sourceId
      const transport = await provider.preparePromptExecutionTransport({ ...context, signal,
        ...(evidence ? { nativeSourceId: evidence.sourceId } : {}) })
      if (!evidence || !transport || transport.nativeSourceId !== evidence.sourceId) {
        throw new AgentMuxError('The original native input transport is unconfirmed.', 'AGENT_PROMPT_IMMEDIATE_TRANSPORT_UNCONFIRMED')
      }
      if (retryFence && (run.acceptedInputBytes !== retryFence.inputByte || nativeSourceId !== retryFence.nativeSourceId)) {
        throw new AgentMuxError('The original input or native source changed during retry waiting. Automatic preparation retry stopped; the original message and terminal are kept.', 'AGENT_PROMPT_RETRY_FENCE_CHANGED')
      }
      signal.throwIfAborted()
      return { agentSessionId: current.agentSessionId, run: current.run, processId: run.pid,
        nativeHandleIdentity: JSON.stringify(current.nativeHandle ?? null), submissionId,
        promptDigest: createHash('sha256').update(prompt).digest('base64url'), inputByte: run.acceptedInputBytes,
        deadline, transport }
    } catch (error) {
      await this.publishDeliveryDegrade(current, { state: 'unverified', mode: 'degraded',
        reason: 'immediate-context-unconfirmed', submissionId, run: current.run, observedAt: Date.now() })
      throw promptPreparationFailure(error)
    }
  }

  async submitInputPlan(
    session: AgentMuxAgentSession,
    run: CtxmuxAdapterRun,
    submissionId: string,
    prompt: string,
    plan: AgentPromptInputPlan | AgentNativePromptInputPlan,
    binding: AgentPromptCondition | Exclude<AgentPromptAdmissionIntent, { kind: 'exact-condition' }>,
    expectedCompletionId?: string,
    signal?: AbortSignal,
    allowUncertainTurn = false,
    renderSignal?: AbortSignal,
    expectedInputByte?: number,
    message?: AgentPromptMessageContent,
    execution: AgentPromptExecution = 'default',
    expectedFutureIntent?: AgentFuturePromptOccurrence,
    assertSession?: (session: AgentMuxAgentSession) => void,
    transportQualification?: AgentPromptTransportQualification,
    identity?: AgentInputIdentity,
    control?: AgentPromptInputControl,
    diagnostic?: InputPerformanceHandle,
    protocolInput?: AgentPromptProtocolInputBoundary
  ): Promise<AgentPromptMessageContent | undefined> {
    const condition = 'kind' in binding ? undefined : binding
    const manual = condition === undefined
    const admissionIntent: AgentPromptAdmissionIntent = condition
      ? { kind: 'exact-condition', condition: structuredClone(condition) }
      : structuredClone(binding as Exclude<AgentPromptAdmissionIntent, { kind: 'exact-condition' }>)
    if (manual && (expectedCompletionId !== undefined || expectedFutureIntent !== undefined || control?.restoredFrom !== undefined)) throw new AgentMuxError(
      'Automatic input must keep its exact admission condition.', 'INVALID_AGENT_PROMPT')
    // The explicit producer supplies message identity; this public coordinator's
    // omitted key means its original prompt API, never a guess from input text.
    const delivery = validateAgentPromptInputKey(identity?.delivery ?? { kind: 'prompt',
      agentSessionId: session.agentSessionId, expectedRun: binding.expectedRun, submissionId })
    if (delivery.agentSessionId !== session.agentSessionId || !sameRun(delivery.expectedRun, session.run) ||
        delivery.expectedRun.runId !== run.runId || !sameRun(delivery.expectedRun, binding.expectedRun) ||
        agentPromptInputId(delivery) !== submissionId) throw new AgentMuxError(
      'This input key does not belong to the original producer, Session, Run or operation. The Agent remains available.', 'INVALID_AGENT_PROMPT')
    if (control?.idleOnly && (manual || execution !== 'default' || expectedFutureIntent !== undefined ||
        delivery.kind !== 'prompt' || message?.a2aNotificationId !== submissionId || message.systemContext !== prompt ||
        message.userContent !== undefined || message.authorAgentSessionId !== undefined || message.authorHuman !== undefined || message.authorExternal !== undefined ||
        expectedCompletionId !== control.idleOnly.completionId ||
        (control.idleOnly.nativeEvidence ? expectedCompletionId !== undefined || !control.idleOnly.nativeEvidence.sourceId || !control.idleOnly.nativeEvidence.id : !expectedCompletionId) ||
        expectedInputByte !== control.idleOnly.inputByte ||
        !Number.isSafeInteger(expectedInputByte) || expectedInputByte! < 0)) throw new AgentMuxError(
      'An idle notification must retain its original platform input, exact idle opportunity and input fence. Ordinary input remains available.', 'INVALID_AGENT_PROMPT')
    try {
      const boundary = protocolInput
      beginPromptPreparationPhase(boundary, 'submission-store')
      return await observeInput(diagnostic, 'submission-store', () => withAgentInputClaimLease(this.deps.store, this.deps.inputJournalId ?? 'unbound-coordinator', delivery, async lease => {
        const lockedControl = control ? { ...control, claimLease: lease } : undefined
        try {
          if (!control?.authorizeDispatch) await this.deps.assertUncontrolledInput?.(delivery)
          completePromptPreparationPhase(boundary)
          beginPromptPreparationPhase(boundary, 'session-refresh')
          // No claim/rejoin has started in this callback. End only this initial
          // observation for human input; preserve its raw cancellation reason,
          // since the exact historical receipt below has not yet been read.
          let current = await observeInput(diagnostic, 'session-state', () => this.deps.registry.refresh(session.agentSessionId, session.run, undefined, renderSignal).catch(boundary?.targetReadFailed))
          assertAgentInputEpoch(current, binding)
          completePromptPreparationPhase(boundary)
          beginPromptPreparationPhase(boundary, 'current-run')
          // Both reads are pinned by the same input lease and epoch. Observe
          // receipt failures immediately, but preserve the Run failure priority.
          const status = observeInput(diagnostic, 'current-run', () => this.deps.kernel.status(run.runId).catch(boundary?.targetReadFailed))
          const receipt = observeInput(diagnostic, 'input-receipt', async () => this.deps.store.readPromptAdmission(current.agentSessionId, binding.expectedRun, submissionId))
            .then(value => ({ value }), (error: unknown) => ({ error }))
          let currentRun = await status
          completePromptPreparationPhase(boundary)
          this.deps.assertAgentRun(current, currentRun)
          if (currentRun.state.type !== 'running') {
            throw new AgentMuxError('Agent Run is not running.', 'AGENT_RUN_NOT_RUNNING')
          }
          // The exact original claim remains authoritative after a later input
          // moves the latest projection. Never reinterpret Native as PTY bytes.
          const observed = await receipt
          if ('error' in observed) throw observed.error
          const original = observed.value
          if (control?.onlyIfUnclaimed && original) throw new AgentMuxError(
            'The original deferred input already has a claim. Inspect its exact receipt; this owner will not replay it.', 'AGENT_PROMPT_INPUT_UNCONFIRMED')
          const originalAdmission = original?.admission
          if (originalAdmission && (originalAdmission.transport === 'native' || originalAdmission.transport === 'launch' || current.promptCompletionAdmission?.submissionId !== submissionId)) {
            const intent = originalAdmission.intent
            if (!intent || !originalAdmission.inputKey) throw new AgentMuxError(
              'The original input identity is unconfirmed; its historical claim cannot be replaced.', 'AGENT_PROMPT_INPUT_UNCONFIRMED', 'unknown')
            if (!isDeepStrictEqual(originalAdmission.inputKey, delivery) || originalAdmission.restoredFrom !== control?.restoredFrom || intent.prompt !== prompt ||
                promptMessageIdentity(intent.message) !== promptMessageIdentity(message) || (intent.execution ?? 'default') !== execution ||
                !isDeepStrictEqual(intent.admissionIntent, admissionIntent)) {
              throw new AgentMuxError('The original input conflicts with this request.', 'AGENT_PROMPT_OPERATION_CONFLICT')
            }
            if (originalAdmission.acknowledged && (originalAdmission.transport !== 'native' || originalAdmission.native.outcome === 'admitted')) return structuredClone(intent.message)
            if (agentPromptNotApplied({ run: original!.run, promptCompletionAdmission: originalAdmission,
              ...(original!.terminalPromptSubmission ? { terminalPromptSubmission: original!.terminalPromptSubmission } : {}) })) throw new AgentMuxError(
              'This delivery attempt was not applied and its receipt is retained. A saved input can be continued through its original input owner.', 'AGENT_PROMPT_INPUT_NOT_APPLIED', 'not_applied')
            throw new AgentMuxError('The original admission is unknown; its frozen history cannot be replayed through a new terminal claim.', 'AGENT_PROMPT_INPUT_UNCONFIRMED', 'unknown')
          }
          const previous = current.promptCompletionAdmission
          const unfinished = previous && !previous.acknowledged && !current.terminalPromptSubmission?.submit.acknowledged &&
            !(previous.frameRefresh?.acknowledged && current.terminalPromptSubmission === undefined)
          try {
            const predecessor = previous === undefined ? null : previous.submissionId
            if (condition && predecessor !== submissionId &&
              (predecessor === undefined || predecessor !== condition.afterSubmissionId)) {
              if (predecessor !== undefined) throw new AgentMuxError(
                'This attempt wrote no input because the original prompt condition changed. The original message and delivery history are kept; inspect the conversation before composing a new message.',
                'AGENT_PROMPT_CONDITION_CHANGED', undefined, { disposition: 'not_applied', confirmedInputBytes: 0 })
              throw new AgentMuxError('A later prompt admission has replaced this message\'s original condition. Its delivery is unknown; your message and the current Run are kept.',
                'AGENT_PROMPT_INPUT_UNCONFIRMED', 'unknown')
            }
            const nativePredecessor = previous?.transport === 'native' || previous?.transport === 'launch' || previous?.intent?.plan.kind === 'native-rpc'
            // This private producer admits a different platform input through the
            // original Provider's idle queue. It cannot replay the unknown input;
            // its exact source, condition and idle fences are still checked below.
            const independentIdleNotification = control?.idleOnly !== undefined && nativePredecessor && previous?.submissionId !== submissionId
            if (manual && previous && previous.submissionId !== submissionId && unfinished && !nativePredecessor &&
                !previous.notApplied && !current.terminalPromptSubmission?.submit.notApplied) throw new AgentMuxError(
              'The original terminal input is incomplete. Recover that exact input; this independent message cannot replace its bytes.', 'AGENT_PROMPT_SUBMISSION_BUSY')
            if (previous?.submissionId === submissionId || current.terminalPromptSubmission?.submissionId === submissionId ||
              (previous && unfinished && !previous.notApplied && !current.terminalPromptSubmission?.submit.notApplied && !(manual && nativePredecessor) && !independentIdleNotification)) {
              if (!previous?.intent || !previous.submissionId || !sameRun(previous.intent.run, current.run)) {
                throw new AgentMuxError('The original prompt Input request cannot be confirmed. Its message and Run are kept; use the terminal while delivery is reviewed.', 'AGENT_PROMPT_INPUT_UNCONFIRMED')
              }
              if (!previous.inputKey) throw new AgentMuxError(
                'The original input producer key is unconfirmed. Its payload, receipt and healthy Agent are kept; no source was inferred or replayed.', 'AGENT_PROMPT_INPUT_UNCONFIRMED', 'unknown')
              if (previous.submissionId === submissionId && !isDeepStrictEqual(previous.inputKey, delivery)) throw new AgentMuxError(
                'The original input producer key conflicts with this request. Keep its frozen identity and payload.', 'AGENT_PROMPT_OPERATION_CONFLICT')
              if (previous.submissionId === submissionId && previous.intent.message === undefined && message !== undefined) {
                throw new AgentMuxError('Original message source facts are unconfirmed. The original Input and healthy Agent are kept; use the terminal while its source is reviewed.', 'AGENT_PROMPT_INPUT_UNCONFIRMED', 'unknown')
              }
              if (previous.submissionId === submissionId && (previous.restoredFrom !== control?.restoredFrom || previous.intent.prompt !== prompt ||
                  promptMessageIdentity(previous.intent.message) !== promptMessageIdentity(message) ||
                  (previous.intent.execution ?? 'default') !== execution ||
                  previous.intent.admissionIntent !== undefined && (manual || previous.intent.admissionIntent.kind === 'manual-actor') &&
                    !isDeepStrictEqual(previous.intent.admissionIntent, admissionIntent))) {
                throw new AgentMuxError('Agent prompt operation was reused with conflicting Session or content.', 'AGENT_PROMPT_OPERATION_CONFLICT')
              }
              if (manual && previous.submissionId === submissionId && previous.intent.admissionIntent === undefined) throw new AgentMuxError(
                'The original input admission intent is unconfirmed. Its frozen plan is kept and will not be upgraded to a new manual intent.', 'AGENT_PROMPT_INPUT_UNCONFIRMED', 'unknown')
              if (previous.submissionId === submissionId && agentPromptNotApplied(current)?.submissionId === submissionId) {
                throw new AgentMuxError('Core confirmed this whole delivery attempt was not applied. Its receipt is retained; a saved input can be continued through its original input owner. The Agent remains available.',
                  'AGENT_PROMPT_INPUT_NOT_APPLIED', 'not_applied')
              }
              if (previous.restoredFrom !== undefined) {
                if (previous.submissionId === submissionId && (previous.acknowledged || current.terminalPromptSubmission?.submit.acknowledged))
                  return structuredClone(previous.intent.message)
                throw new AgentMuxError('The original restored-idle input retains its exact receipt. Inspect it before attempting new input.', 'AGENT_PROMPT_INPUT_UNCONFIRMED', 'unknown')
              }
              if (unfinished) await this.publishDeliveryDegrade(current, {
                state: 'unverified', mode: 'degraded', reason: 'input-unconfirmed',
                submissionId: previous.submissionId, run: { ...current.run }, observedAt: Date.now()
              })
              // The old Core is excluded, but Native may still own its request. Join that exact
              // request; a fresh cursor or a changed Provider plan cannot replace it.
              if (previous.transport === 'native' || previous.transport === 'launch' || previous.intent.plan.kind === 'native-rpc' || previous.intent.plan.kind === 'runtime-launch') throw new AgentMuxError('The original Native admission cannot be replayed through a terminal.', 'AGENT_PROMPT_INPUT_UNCONFIRMED')
              try {
                if (protocolInput?.preclaim) protocolInput.preclaim.claimStarted = true
                await this.submitOwnedInputPlan(current, currentRun, previous.submissionId,
                  previous.intent.prompt, previous.intent.plan, agentInputIdentity(previous.inputKey, previous.inputDispatch), undefined, signal, true, renderSignal, undefined, previous.intent.message, previous.intent.execution, undefined, assertSession,
                  undefined, previous.intent.admissionIntent, previous.submissionId === submissionId ? lockedControl : undefined, diagnostic, protocolInput)
              } catch (error) {
                const settled = await observeInput(diagnostic, 'session-state', () => this.deps.registry.refresh(session.agentSessionId, session.run))
                const refreshOnlySettled = settled.promptCompletionAdmission?.submissionId === previous.submissionId &&
                  settled.promptCompletionAdmission.frameRefresh?.acknowledged && settled.terminalPromptSubmission === undefined
                const submitRejected = settled.terminalPromptSubmission?.submissionId === previous.submissionId &&
                  settled.terminalPromptSubmission.submit.notApplied
                if (previous.submissionId === submissionId ||
                  settled.promptCompletionAdmission?.submissionId !== previous.submissionId ||
                  (!refreshOnlySettled && !submitRejected)) throw error
                // Only a different intent proceeds after confirmed harmless refresh
                // or an actual rejected submit. The old prompt remains unsent.
              }
              if (previous.submissionId === submissionId) return structuredClone(previous.intent.message)
              current = await observeInput(diagnostic, 'session-state', () => this.deps.registry.refresh(session.agentSessionId, session.run))
              currentRun = await observeInput(diagnostic, 'current-run', () => this.deps.kernel.status(run.runId))
              this.deps.assertAgentRun(current, currentRun)
            }
            await this.submitOwnedInputPlan(current, currentRun, submissionId, prompt, plan,
              identity ? { ...identity, delivery } : agentInputIdentity(delivery), expectedCompletionId, signal, allowUncertainTurn, renderSignal, expectedInputByte, message, execution, expectedFutureIntent, assertSession, transportQualification, admissionIntent, lockedControl, diagnostic, protocolInput)
            return structuredClone(message)
          } catch (error) {
            if (error instanceof AgentMuxError && error.code === 'AGENT_PROMPT_INPUT_UNCONFIRMED' &&
              (previous?.submissionId === submissionId || previous &&
                (previous.submissionId === undefined || unfinished && previous.submissionId === condition?.afterSubmissionId))) {
              await this.publishDeliveryDegrade(current, { state: 'unverified', mode: 'degraded',
                reason: 'input-unconfirmed', submissionId: previous?.submissionId ?? submissionId,
                run: { ...current.run }, observedAt: Date.now() })
            }
            throw error
          }
        } finally {
          // The original store also awaits lock cleanup after its callback.
          beginPromptPreparationPhase(boundary, 'submission-store')
        }
      }))
    } catch (error) {
      if (error instanceof AgentMuxError && error.code === 'AGENT_PROMPT_SUBMISSION_BUSY') {
        const observed = this.deps.requireAgentSession(session.agentSessionId)
        throw new AgentMuxError(error.message, error.code, promptReadinessDetail({
          runId: observed.run.runId,
          activeSubmissionId: observed.promptCompletionAdmission?.submissionId,
          observedFrom: 'session-projection'
        }))
      }
      throw error
    }
  }

  private async submitOwnedInputPlan(
    session: AgentMuxAgentSession,
    run: CtxmuxAdapterRun,
    submissionId: string,
    prompt: string,
    plan: AgentPromptInputPlan | AgentNativePromptInputPlan,
    identity: AgentInputIdentity,
    expectedCompletionId?: string,
    signal?: AbortSignal,
    allowUncertainTurn = false,
    renderSignal?: AbortSignal,
    expectedInputByte?: number,
    message?: AgentPromptMessageContent,
    execution: AgentPromptExecution = 'default',
    expectedFutureIntent?: AgentFuturePromptOccurrence,
    assertSession?: (session: AgentMuxAgentSession) => void,
    transportQualification?: AgentPromptTransportQualification,
    admissionIntent?: AgentPromptAdmissionIntent,
    control?: AgentPromptInputControl,
    diagnostic?: InputPerformanceHandle,
    protocolInput?: AgentPromptProtocolInputBoundary
  ): Promise<void> {
    const inputKey = identity.delivery
    const provider = this.deps.providers.get(session.providerId)
    const manual = admissionIntent?.kind === 'manual-actor'
    const frozen = session.promptCompletionAdmission
    const rejoiningFrozenPlan = frozen?.submissionId === submissionId && frozen.intent !== undefined &&
      sameRun(frozen.intent.run, session.run) && frozen.intent.prompt === prompt &&
      (frozen.intent.execution ?? 'default') === execution &&
      promptMessageIdentity(frozen.intent.message) === promptMessageIdentity(message) &&
      JSON.stringify(frozen.intent.plan) === JSON.stringify(plan)
    // A new manual intent grants ordinary terminal input, regardless of catalog.
    // A saved exact plan retains its original authorization and frozen progress.
    const frozenPreparation = rejoiningFrozenPlan && plan.kind === 'render-then-submit' && plan.prepare !== undefined
    const currentTerminal = manual || admissionIntent?.kind === 'session-conversation' || execution === 'immediate' &&
      provider.catalog.capabilities.promptExecution?.immediate === 'terminal-submit' && !frozenPreparation
    if (currentTerminal && plan.kind === 'render-then-submit' && plan.prepare) throw new AgentMuxError(
      'Current-terminal input cannot prepare, interrupt or refresh the original TUI.', 'AGENT_PROMPT_OPERATION_CONFLICT')
    // A fresh human input can use a draft that predates this semantic resume.
    // Recheck the witnessed lineage around the asynchronous Host read and claim.
    const imageSession = message?.authorHuman && message.inputImages?.some(image =>
      image.upload.expectedRun.runId !== identity.original.expectedRun.runId) ? session : undefined
    const checkImageSource = (current: AgentMuxAgentSession) => {
      if (!imageSession || !message?.inputImages || message.userContent === undefined) return
      const eligible = inputImageMembership(identity.original, current)
      const body = message.userContent
      const revision = fileUploadRevision(new TextEncoder().encode(body))
      if (current.hostId !== imageSession.hostId || current.executorId !== imageSession.executorId ||
          current.providerId !== imageSession.providerId || message.inputImages.some(image => !eligible(image, body, revision))) {
        throw new AgentMuxError('The original image source changed before dispatch.', 'AGENT_PROMPT_SOURCE_CHANGED')
      }
    }
    const carrier = control?.handoff?.carrier
    if (carrier?.kind === 'pty' || carrier?.kind === 'native') plan = carrier.plan
    let selectedCarrier: AgentInputCarrier = { kind: 'pty', plan: plan as AgentPromptInputPlan }
    let inputDispatch = session.promptCompletionAdmission?.submissionId === submissionId ? session.promptCompletionAdmission.inputDispatch : undefined
    if (inputDispatch) {
      signal = undefined
      if (protocolInput?.preclaim) protocolInput.preclaim.claimStarted = true
    }
    let newClaim: { admission: NonNullable<AgentMuxStoredAgentSession['promptCompletionAdmission']>;
      terminal: AgentMuxStoredAgentSession['terminalPromptSubmission'] } | undefined
    let inputAttempted = false
    // Only this original input owner can confirm that a new operation has not reached any durable claim.
    let nativeClaimAttempted = frozen?.submissionId === submissionId || Boolean(inputDispatch)
    const nativePreparationFailure = (error: unknown): unknown => {
      const preclaim = protocolInput?.preclaim
      // The input lane recognizes the original yield by identity and waits for its ACK.
      if (nativeClaimAttempted || (preclaim && error === preclaim.interruption)) return error
      const original = error instanceof AgentMuxError ? error : undefined
      if (original?.controlFailure && (original.controlFailure.disposition !== 'not_applied' || original.controlFailure.confirmedInputBytes !== 0))
        return original
      const detail = original && original.detail === undefined ? JSON.stringify({ unclaimedPromptInput: inputKey }) : original?.detail
      const failure = new AgentMuxError(error instanceof Error ? error.message : String(error),
        original?.code ?? 'AGENT_NATIVE_INPUT_UNAVAILABLE', detail, { disposition: 'not_applied', confirmedInputBytes: 0 },
        original?.logId, original?.creationFailure, original?.storageFailure, original?.executionFailure)
      Object.defineProperty(failure, 'cause', { value: error })
      return failure
    }
    // Reuse the durable decoder before any journal dispatch claim. The selected
    // carrier plan and complete producer content must remain readable together.
    const messageId = rejoiningFrozenPlan ? frozen.intent?.messageId : control?.messageId
    const textHandle = messageId && !message?.questionReply && !this.deps.registry.isDurabilityUnconfirmed(session.agentSessionId) &&
      session.nativeHandle?.kind === 'provider' && session.nativeHandle.providerId === session.providerId &&
      (!session.nativeBinding || sameRun(session.nativeBinding.run, session.run)) &&
      (!session.observedNativeHandle || sameNativeHandle(session.observedNativeHandle, session.nativeHandle)) ? session.nativeHandle : undefined
    const textInputSource = rejoiningFrozenPlan ? frozen.intent?.textInputSource
      : textHandle ? { providerId: textHandle.providerId, nativeSessionId: textHandle.sessionId } : undefined
    const freezeIntent = (selectedPlan: AgentPromptInputPlan | AgentNativePromptInputPlan, wire = prompt, imageDelivery?: 'file-references') => normalizePromptInputIntent({
      run: { ...session.run }, ownerInstanceId: this.deps.kernel.identity().daemonInstanceId,
      prompt: wire, plan: selectedPlan, execution,
      ...(imageDelivery ? { imageDelivery } : {}),
      ...(messageId === undefined ? {} : { messageId }),
      ...(textInputSource ? { textInputSource } : {}),
      ...(admissionIntent ? { admissionIntent: structuredClone(admissionIntent) } : {}),
      ...(message === undefined ? {} : { message: structuredClone(message) })
    })
    // Future admission reads and CAS only this intent, alongside the original Session/Run.
    const withClaim = (write: () => Promise<AgentMuxStoredAgentSession>) =>
      observeInput(diagnostic, 'input-claim', () => !control?.authorizeDispatch && this.deps.withUncontrolledInputClaim
        ? this.deps.withUncontrolledInputClaim(inputKey, write, control?.futureReminderNoticeId ?? message?.a2aNotificationId)
        : write())
    const updateSession: PromptSubmissionDeps['updateExactAgentSession'] = (id, expectedRun, update) =>
      withClaim(() => this.deps.updateExactAgentSession(id, expectedRun, update, expectedFutureIntent?.intentId))
    const beginClaim = () => {
      const preclaim = protocolInput?.preclaim
      if (!preclaim || preclaim.claimStarted) return
      // Dispatch and persistence may commit before their ACK returns. Only
      // read-only work may yield; unknown results stay with this original claim.
      renderSignal?.throwIfAborted()
      preclaim.claimStarted = true
    }
    const claimSession: PromptSubmissionDeps['updateExactAgentSession'] = async (id, expectedRun, update) => {
      if (control?.authorizeDispatch && !inputDispatch) {
        const current = await refreshSession(id, expectedRun)
        assertAdmission(current)
        checkImageSource(current)
      }
      if (recoveryIdle) await assertNativeIdle()
      await observeInput(diagnostic, 'input-authority', async () => { await control?.authority?.assertCurrent() })
      if (signal?.aborted) throw agentMuxCancellationError('Prompt delivery was cancelled before admission.', 'AGENT_PROMPT_CANCELLED', signal.reason)
      let dispatchCarrier = selectedCarrier
      if (control?.authorizeDispatch && !inputDispatch && selectedCarrier.kind === 'pty') {
        if (carrier?.kind === 'pty') {
          const retained = carrier.qualification
          if (retained && (retained.inputByte !== run.acceptedInputBytes || retained.processId !== run.pid ||
              retained.nativeSourceId !== transportQualification?.transport.nativeSourceId)) {
            throw new AgentMuxError('The retained handoff input boundary changed.', 'AGENT_PROMPT_IMMEDIATE_TRANSPORT_UNCONFIRMED')
          }
          dispatchCarrier = carrier
        } else if (transportQualification) dispatchCarrier = { ...selectedCarrier, qualification: {
          nativeSourceId: transportQualification.transport.nativeSourceId, processId: transportQualification.processId,
          inputByte: preparedInputByte(transportQualification, protocolInput)
        } }
      }
      nativeClaimAttempted = true
      beginClaim()
      if (control?.authorizeDispatch && !inputDispatch) {
        const link = await observeInput(diagnostic, 'input-authority', () => control.authorizeDispatch!(control.claimLease!, dispatchCarrier))
        if (!link) throw new AgentMuxError('The original waiting generation stopped before dispatch.', 'AGENT_INPUT_WAIT_STOPPED')
        inputDispatch = link
        // The original gate won. A later observer cancellation cannot recall it.
        signal = undefined
      }
      let createsClaim = false
      const claim = () => this.deps.updateExactAgentSession(id, expectedRun, stored => {
        let next: AgentMuxStoredAgentSession
        try {
          control?.recoveryInput?.assertSession(stored)
          control?.authority?.assertSession?.(stored)
          checkImageSource(stored)
          next = update(stored)
        }
        catch (error) {
          if (expectedFutureIntent && !carrier && !rejoiningFrozenPlan && !newClaim && stored.promptCompletionAdmission?.submissionId !== submissionId &&
              stored.terminalPromptSubmission?.submissionId !== submissionId) throw promptPreparationFailure(error)
          throw error
        }
        // Only the last successful CAS callback can establish this fact. A
        // rejoined claim or a failed/uncertain metadata write never does.
        createsClaim = stored.promptCompletionAdmission?.submissionId !== submissionId &&
          next.promptCompletionAdmission?.submissionId === submissionId && isDeepStrictEqual(next.promptCompletionAdmission.inputKey, inputKey)
        return next
      }, expectedFutureIntent?.intentId, control?.authority?.binding)
      const result = await withClaim(claim)
      if (createsClaim) {
        newClaim = { admission: structuredClone(result.promptCompletionAdmission!), terminal: structuredClone(result.terminalPromptSubmission) }
        if (this.deps.onInputAccepted) await observeInput(diagnostic, 'input-receipt',
          () => this.deps.onInputAccepted!(inputKey, result.updatedAt, !!inputDispatch), 'input-journal')
      }
      return result
    }
    const refreshSession = (id: string, expectedRun: AgentMuxRunRef): Promise<AgentMuxStoredAgentSession> =>
      observeInput(diagnostic, 'session-state', () => this.deps.registry.refresh(id, expectedRun, expectedFutureIntent?.intentId))
    if (promptBelongsToPreviousNativeSource(session, submissionId)) {
      // A known acknowledgement is a receipt-only retry. Never re-enter the old input plan.
      if (session.promptCompletionAdmission?.submissionId === submissionId && session.promptCompletionAdmission.acknowledged === true ||
        session.terminalPromptSubmission?.submissionId === submissionId && session.terminalPromptSubmission.submit.acknowledged === true) return
      throw new AgentMuxError('This original prompt belongs to the previous native conversation. Its operation and receipt are retained; it will not replay into the current source. Raw Agent input remains available.', 'AGENT_PROMPT_SOURCE_CHANGED')
    }
    let nativeFutureAdmissionReady = false
    let futureInitialIdle: { sourceId: string; id: string; predecessor: NonNullable<AgentMuxAgentSession['nativePromptPredecessor']>; handle: AgentMuxAgentSession['nativeHandle']; operationId: string; inputByte: number } | undefined
    const restoredFrom = control?.restoredFrom
    const restoredIdleBoundary = (current: AgentMuxStoredAgentSession) => {
      const origin = restoredInputOrigin(current)
      if (!origin || origin.inputByte !== expectedInputByte || current.retiredRuns.at(-1)?.runId !== origin.predecessor.previousRun.runId ||
          current.semanticStatus?.state === 'working' ||
          subagentScopeMatches(current.nativeSubagents, current) && (current.nativeSubagents.unconfirmed || agentHasActiveSubagents(current.nativeSubagents))) return
      if (restoredFrom !== undefined && (agentTurnCompletionIdentity(current) !== undefined || agentTurnEndBoundary(current) !== undefined ||
          !sessionSemanticResumeSourceRuns(current).includes(restoredFrom))) return
      const retainedInputs = Object.values(current.continuityOperations ?? {}).some(value => value.newRun?.runId === current.run.runId &&
        (value.launchInput !== undefined || value.messageInput !== undefined || value.recoveryDelivery?.key.expectedRun.runId === current.run.runId &&
          !['accepted', 'not-applied', 'superseded'].includes(value.recoveryDelivery.phase)))
      if (retainedInputs ||
          current.initialInput?.key?.expectedRun.runId === current.run.runId ||
          current.initialInput && !current.initialInput.key && current.creation?.createdRun?.runId === current.run.runId ||
          current.promptCompletionAdmission && current.promptCompletionAdmission.submissionId !== submissionId && !agentPromptNotApplied(current) ||
          current.terminalPromptSubmission && current.terminalPromptSubmission.submissionId !== submissionId && !agentPromptNotApplied(current)) return
      return { ...origin, handle: current.nativeHandle }
    }
    const assertRestoredInitialIdle = async (): Promise<void> => {
      if (!expectedFutureIntent && restoredFrom === undefined) return
      const current = await refreshSession(session.agentSessionId, session.run)
      if (expectedFutureIntent && !futureInitialIdle && (agentTurnCompletionIdentity(current) !== undefined || agentTurnEndBoundary(current) !== undefined)) return
      assertInteraction(current)
      const boundary = restoredIdleBoundary(current)
      if (!boundary || !futureInitialIdle && (current.promptCompletionAdmission || current.terminalPromptSubmission) && !agentPromptNotApplied(current)) throw new AgentMuxError(
        'The original restored input boundary is unconfirmed or already has an input. Its future occurrence remains due.', 'AGENT_TURN_END_UNCONFIRMED')
      if (!this.deps.providerNativeContext) throw new AgentMuxError('The original native execution context is unconfirmed.', 'AGENT_TURN_END_UNCONFIRMED')
      const context: AgentProviderPromptExecutionContext = { ...await this.deps.providerNativeContext(current, run), ...(signal ? { signal } : {}) }
      const evidence = await provider.readPromptExecutionEvidence?.(context)
      if (evidence?.state !== 'idle' || futureInitialIdle && (!isDeepStrictEqual(boundary, {
        predecessor: futureInitialIdle.predecessor, handle: futureInitialIdle.handle, operationId: futureInitialIdle.operationId, inputByte: futureInitialIdle.inputByte }) ||
        evidence.sourceId !== futureInitialIdle.sourceId || evidence.id !== futureInitialIdle.id)) throw new AgentMuxError(
          'The original restored native idle source changed. Its future occurrence remains due.', 'AGENT_TURN_END_UNCONFIRMED')
      futureInitialIdle ??= { ...boundary, sourceId: evidence.sourceId, id: evidence.id }
    }
    const restoredBoundaryCurrent = (current: AgentMuxStoredAgentSession): boolean => futureInitialIdle !== undefined &&
      isDeepStrictEqual(restoredIdleBoundary(current), { predecessor: futureInitialIdle.predecessor, handle: futureInitialIdle.handle,
        operationId: futureInitialIdle.operationId, inputByte: futureInitialIdle.inputByte })
    const assertRestoredClaimCurrent = (current: AgentMuxStoredAgentSession): void => {
      if (!futureInitialIdle) return
      const saved = expectedFutureIntent && current.futurePromptIntents?.[expectedFutureIntent.intentId]
      if (!restoredBoundaryCurrent(current) || restoredFrom !== undefined && current.promptCompletionAdmission?.restoredFrom !== restoredFrom ||
          expectedFutureIntent && (!saved?.active || saved.prompt !== prompt || promptMessageIdentity(saved.message) !== promptMessageIdentity(message) ||
            saved.lastOccurrenceAt !== expectedFutureIntent.occurrenceAt || saved.lastOperationId !== submissionId)) throw new AgentMuxError(
        'The original claimed input or restored idle boundary changed before dispatch.', 'AGENT_COMPLETION_CHANGED')
    }
    const explicitConversationInput = execution === 'immediate' && inputKey.kind === 'prompt' && message?.authorHuman === true &&
      (admissionIntent?.kind === 'native-conversation' || admissionIntent?.kind === 'session-conversation') &&
      expectedCompletionId === undefined && expectedFutureIntent === undefined && !control?.idleOnly && !control?.nativeIdleOnly
    const assertInteraction = (current: AgentMuxAgentSession): void => {
      assertAgentInputEpoch(current, admissionIntent?.kind === 'exact-condition' ? admissionIntent.condition : admissionIntent ?? {})
      assertSession?.(current)
      if (transportQualification && (transportQualification.agentSessionId !== current.agentSessionId ||
          !sameRun(transportQualification.run, current.run) ||
          transportQualification.nativeHandleIdentity !== JSON.stringify(current.nativeHandle ?? null))) {
        throw new AgentMuxError('The original native Session changed during input preparation.', 'AGENT_PROMPT_IMMEDIATE_TRANSPORT_UNCONFIRMED')
      }
      const unanswered = promptInteractionUnsettled(current.pendingInteraction)
      // Only a prepared, frozen semantic queue can carry this new explicit message while
      // preserving the original request. A method, catalog entry or PTY plan grants nothing.
      const interactionQueue = explicitConversationInput && selectedCarrier.kind === 'native' &&
        selectedCarrier.plan.interactionQueue === true && selectedCarrier.plan.operation === 'start-or-steer'
      if (unanswered && !interactionQueue) throw new AgentMuxError(
        'Answer the pending Agent interaction before submitting another prompt.', 'AGENT_INTERACTION_PENDING')
    }
    const recoveryIdle = control?.recoveryInput?.initialIdle
    const beforeInput = control && (async (): Promise<void> => {
      try {
        if (!inputAttempted) {
          await assertRestoredInitialIdle()
          if (recoveryIdle) await assertNativeIdle()
        }
        await control.authority?.assertCurrent()
        // Keep the author binding and exact recipient under the existing CAS.
        // No later metadata/read await separates this decision from Runtime input.
        await this.deps.updateExactAgentSession(session.agentSessionId, session.run, stored => {
          assertInteraction(stored)
          control.recoveryInput?.assertSession(stored)
          control.authority?.assertSession?.(stored)
          if (!inputAttempted) assertRestoredClaimCurrent(stored)
          const admission = stored.promptCompletionAdmission
          if (admission?.transport === 'native' || admission?.transport === 'launch' || admission?.submissionId !== submissionId ||
              !isDeepStrictEqual(admission.inputKey, inputKey)) throw new AgentMuxError(
            'The original terminal input claim changed before dispatch.', 'STALE_AGENT_SESSION')
          return stored
        }, expectedFutureIntent?.intentId, control.authority?.binding)
      } catch (error) {
        // This original owner successfully created a new claim, has no prepare
        // phase, and has not called Runtime Input at all. Preserve the failed
        // read/cause separately from the confirmed non-application of this key.
        if (currentTerminal && newClaim && !inputAttempted) {
          try {
            await this.deps.updateExactAgentSession(session.agentSessionId, session.run, stored => {
              const admission = stored.promptCompletionAdmission, phases = stored.terminalPromptSubmission
              if (!admission || admission.transport === 'native' || admission.transport === 'launch' || !isDeepStrictEqual(admission, newClaim!.admission) ||
                  !isDeepStrictEqual(phases, newClaim!.terminal)) {
                throw new AgentMuxError('The original no-input claim is unconfirmed.', 'AGENT_PROMPT_INPUT_UNCONFIRMED')
              }
              return { ...stored, promptCompletionAdmission: { ...admission, notApplied: true }, updatedAt: Math.max(stored.updatedAt, Date.now()) }
            })
          } catch (settlementError) {
            this.deps.publisher.publish({ type: 'agent-error', agentSessionId: session.agentSessionId, code: 'AGENT_PROMPT_NOTICE_UNCONFIRMED',
              message: settlementError instanceof Error ? settlementError.message : String(settlementError),
              evidence: { source: 'agentmux', run: session.run, observedAt: Date.now() } })
          }
        }
        throw error
      }
      // Conservative even if the transport throws synchronously: from this
      // point no observer or read error may claim the whole input was unapplied.
      inputAttempted = true
    })
    const assertAdmission = (current: AgentMuxAgentSession): void => {
      if (promptBelongsToPreviousNativeSource(current, submissionId)) throw new AgentMuxError('Native conversation changed before prompt admission.', 'AGENT_PROMPT_SOURCE_CHANGED')
      if (signal?.aborted) throw agentMuxCancellationError('Prompt delivery was cancelled before admission.', 'AGENT_PROMPT_CANCELLED', signal.reason)
      const preclaim = protocolInput?.preclaim
      if (preclaim && !preclaim.claimStarted && renderSignal?.aborted && renderSignal.reason === preclaim.interruption) {
        throw preclaim.interruption
      }
      if (transportQualification) {
        const firstInput = current.promptCompletionAdmission?.submissionId !== submissionId || !current.promptCompletionAdmission.frameRefresh
        if (renderSignal?.aborted || Date.now() >= transportQualification.deadline || run.pid !== transportQualification.processId ||
            firstInput && run.acceptedInputBytes !== preparedInputByte(transportQualification, protocolInput)) {
          throw new AgentMuxError('The original input boundary changed before admission.', 'AGENT_PROMPT_IMMEDIATE_TRANSPORT_UNCONFIRMED')
        }
      }
      assertInteraction(current)
      if (expectedCompletionId === undefined && expectedFutureIntent === undefined && restoredFrom === undefined && !control?.idleOnly) return
      if (expectedInputByte === undefined) throw new AgentMuxError('Automatic prompt admission is missing its input fence.', 'INVALID_AGENT_PROMPT')
      if (run.acceptedInputBytes === null) throw new AgentMuxError('Automatic input fence is unconfirmed; the terminal remains available.', 'CTXMUX_INPUT_CURSOR_MISSING')
      if (run.acceptedInputBytes !== expectedInputByte) throw new AgentMuxError('Human input changed before automatic delivery.', 'AGENT_COMPLETION_CHANGED')
      // Each new platform notice has its own native idle-queue claim. A prior
      // native admission cannot consume that producer's still-current boundary.
      const independentIdleNotification = control?.idleOnly !== undefined && current.promptCompletionAdmission?.transport === 'native' &&
        current.promptCompletionAdmission.submissionId !== submissionId
      if (expectedFutureIntent !== undefined) {
        const saved = current.futurePromptIntents?.[expectedFutureIntent.intentId]
        if (!saved?.active || saved.prompt !== prompt || promptMessageIdentity(saved.message) !== promptMessageIdentity(message) ||
            (saved.lastOccurrenceAt !== undefined && saved.lastOccurrenceAt >= expectedFutureIntent.occurrenceAt)) {
          throw new AgentMuxError('The saved future-message intent or occurrence no longer authorizes this Input.', 'AGENT_FUTURE_INTENT_CHANGED')
        }
        // A future message may use a consumed, still-idle native boundary; it cannot invent one.
        if (agentTurnCompletionIdentity(current) === undefined && agentTurnEndBoundary(current) === undefined &&
            !restoredBoundaryCurrent(current as AgentMuxStoredAgentSession) || current.semanticStatus?.state === 'working') {
          throw new AgentMuxError('The Agent idle boundary is unconfirmed. The future message remains due.', 'AGENT_TURN_END_UNCONFIRMED')
        }
        if (!futureInitialIdle && current.promptCompletionAdmission?.completionId === agentTurnCompletionIdentity(current) && !nativeFutureAdmissionReady) {
          throw new AgentMuxError('The previous admission consumed this idle boundary; an atomic native idle admission is unconfirmed. The future message remains due and manual input remains available.', 'AGENT_TURN_END_UNCONFIRMED')
        }
      } else if (restoredFrom !== undefined) {
        if (!restoredBoundaryCurrent(current as AgentMuxStoredAgentSession)) throw new AgentMuxError(
          'The original restored idle boundary changed before automatic delivery.', 'AGENT_COMPLETION_CHANGED')
      } else if (!control?.idleOnly?.nativeEvidence && (agentTurnCompletionIdentity(current) !== expectedCompletionId || current.promptCompletionAdmission?.completionId === expectedCompletionId && !independentIdleNotification)) {
        throw new AgentMuxError('The completed turn changed before automatic delivery.', 'AGENT_COMPLETION_CHANGED')
      }
    }
    // Default semantic messages address the original durable Core conversation.
    // A manual terminal intent and any previously frozen byte plan stay terminal.
    const defaultMessageInput = control?.requiredNativeSource || control?.idleOnly || inputKey.kind === 'message' || expectedFutureIntent !== undefined || restoredFrom !== undefined
    const sessionConversation = admissionIntent?.kind === 'session-conversation'
    const managedPlan = plan.kind === 'native-rpc' && (plan.operation === 'submit' || plan.operation === 'steer' &&
      provider.managedStructured?.protocolId === plan.protocolId && provider.managedStructured.supportsSteering) ? plan : undefined
    const managed = managedPlan && provider.managedStructured?.protocolId === managedPlan.protocolId ? provider.managedStructured : undefined
    const defaultSemanticInput = (managedPlan || sessionConversation || execution === 'default' && admissionIntent?.kind === 'exact-condition') && !rejoiningFrozenPlan
    const nativeIdleOnly = Boolean(control?.idleOnly || control?.nativeIdleOnly || control?.recoveryInput || expectedCompletionId !== undefined || expectedFutureIntent !== undefined || restoredFrom !== undefined)
    const nativeInputAvailable = managedPlan ? !nativeIdleOnly && managed?.prepareInput !== undefined
      : provider.prepareNativeInput !== undefined && (!nativeIdleOnly || provider.catalog.capabilities.nativeConversationInput?.idleQueue !== false)
    const defaultNativeSource = (current: AgentMuxStoredAgentSession) => {
      if (!defaultSemanticInput || !managedPlan && !sessionConversation && !defaultMessageInput && !hasSelectedNativeTarget(current) ||
          !nativeInputAvailable || this.deps.registry.isDurabilityUnconfirmed(current.agentSessionId)) return undefined
      const source = defaultNativePromptSource(current, run.pid)
      if (control?.requiredNativeSource && !isDeepStrictEqual(source, control.requiredNativeSource)) return undefined
      return source
    }
    try { await assertRestoredInitialIdle() }
    catch (error) {
      if (!carrier && !rejoiningFrozenPlan && !newClaim) throw promptPreparationFailure(error)
      throw error
    }
    const nativeOriginal = carrier?.kind === 'native' || admissionIntent?.kind === 'native-conversation' || defaultSemanticInput
      ? await refreshSession(session.agentSessionId, session.run) : undefined
    const assertNativeIdle = async (): Promise<void> => {
      const expected = control?.idleOnly?.nativeEvidence ?? recoveryIdle
      if (!expected) return
      const current = await refreshSession(session.agentSessionId, session.run)
      assertInteraction(current)
      const context: AgentProviderPromptExecutionContext = { args: this.deps.providerArgs?.(current, run) ?? run.args,
        workspacePath: current.workspacePath, ...(signal ? { signal } : {}),
        ...(current.hostId === 'local' && run.pid !== null ? { processId: run.pid } : {}),
        ...(current.nativeHandle ? { nativeHandle: current.nativeHandle } : {}),
        ...(current.nativePromptPredecessor?.run.runId === current.run.runId &&
          current.retiredRuns.at(-1)?.runId === current.nativePromptPredecessor.previousRun.runId
          ? { nativePromptPredecessor: current.nativePromptPredecessor } : {}) }
      const evidence = await provider.readPromptExecutionEvidence?.(context)
      if (current.semanticStatus?.state === 'working' && (!recoveryIdle || current.semanticStatus.nativeTurnId !== undefined) ||
          evidence?.state !== 'idle' ||
          evidence.sourceId !== expected.sourceId || evidence.id !== expected.id) throw new AgentMuxError(
        'The original Provider initial idle opportunity changed or is unconfirmed. The Inbox and manual input remain available.', 'AGENT_TURN_END_UNCONFIRMED')
    }
    // A caller-selected original native target is checked as that target. It
    // must not acquire the default-source predecessor condition.
    const source = admissionIntent?.kind === 'native-conversation' ? undefined
      : carrier?.kind === 'native' ? { providerId: session.providerId, nativeSessionId: carrier.plan.threadId }
      : carrier?.kind === 'pty' ? undefined : nativeOriginal && defaultNativeSource(nativeOriginal)
    // Selecting a target does not prove transport availability or the TUI's current
    // conversation. Its semantic message must keep that target even when unavailable.
    if ((control?.requiredNativeSource || control?.idleOnly || control?.nativeIdleOnly || defaultSemanticInput && nativeOriginal &&
        (hasSelectedNativeTarget(nativeOriginal) && (!sessionConversation || provider.prepareNativeInput !== undefined) ||
          sessionConversation && provider.prepareNativeInput !== undefined && nativeOriginal.nativeHandle?.kind === 'provider')) && !source) throw nativePreparationFailure(new AgentMuxError(
      'The original native input source is unconfirmed. No input was sent; the Agent and terminal remain available.', 'AGENT_NATIVE_INPUT_UNAVAILABLE'))
    const target: { source: { providerId: string; nativeSessionId: string }; expectedTurnId?: string } | undefined =
      admissionIntent?.kind === 'native-conversation' ? admissionIntent : source ? { source } : undefined
    if (target) { try {
      if (!nativeInputAvailable || run.pid === null || session.hostId !== 'local' || target.source.providerId !== session.providerId || !message) {
        throw new AgentMuxError('This exact native input target has no confirmed Provider transport. The original terminal remains available.', 'AGENT_NATIVE_INPUT_UNAVAILABLE')
      }
      const original = nativeOriginal!, processId = run.pid
      const command = run.program && (this.deps.providerCommand?.(session, run) ?? run.program)
      const context: import('./agent-provider.js').AgentProviderNativeInputPreparationContext = { processId,
        onDispatchTiming(checkMs, requestMs) {
          diagnostic?.localPhase('provider-send-check', checkMs)
          diagnostic?.localPhase('provider-request', requestMs)
        },
        ...(command ? { command } : {}),
        ...(original.nativeActor ? { nativeActor: original.nativeActor } : {}),
        ...(original.nativeHandle ? { nativeHandle: original.nativeHandle } : {}),
        workspacePath: session.workspacePath, signal: signal ?? new AbortController().signal }
      const queueOnly = nativeIdleOnly || carrier?.kind === 'native' && carrier.plan.operation === 'queue-idle'
      const operation = managedPlan?.operation ?? (queueOnly ? 'queue-idle' : target.expectedTurnId === undefined ? 'start-or-steer' : 'steer')
      // A new session-conversation request names a conversation, so its original
      // Provider may choose the idle queue before a carrier has been frozen.
      const allowIdleQueue = !carrier && operation === 'start-or-steer' && sessionConversation
      const prepared = await observeInput(diagnostic, 'provider-prepare', () => {
        if (managedPlan) {
          if (!context.nativeActor || context.nativeActor.protocolId !== managedPlan.protocolId ||
              context.nativeActor.actorId !== managedPlan.actorId || target.expectedTurnId !== managedPlan.expectedTurnId ||
              !managed?.prepareInput) throw new AgentMuxError('The original ACP input target changed.', 'AGENT_NATIVE_INPUT_UNAVAILABLE')
          return managed.prepareInput({ ...context, nativeActor: context.nativeActor }, managedPlan)
        }
        return provider.prepareNativeInput!(context, { ...target.source,
          ...(target.expectedTurnId === undefined ? {} : { expectedTurnId: target.expectedTurnId }), ...(queueOnly ? { idleOnly: true } : {}),
          ...(allowIdleQueue ? { allowIdleQueue: true } : {}) })
      })
      try {
        if (prepared.plan.sourceId !== nativeInputSourceId(target.source) || prepared.plan.threadId !== target.source.nativeSessionId ||
            prepared.plan.expectedTurnId !== target.expectedTurnId ||
            prepared.plan.operation !== operation && !(allowIdleQueue && prepared.plan.operation === 'queue-idle')) throw new AgentMuxError(
          'The prepared native plan does not address the original source and input operation. No input was sent.', 'AGENT_NATIVE_INPUT_UNAVAILABLE')
        const capabilities = await observeInput(diagnostic, 'provider-verify', () => prepared.assertCurrent())
        const selectedImages = message.inputImages
        const imagePacket = selectedImages?.length ? await observeInput(diagnostic, 'provider-prepare', () => prepareInputImages(this.deps.inputResources, {
          prompt, body: message.userContent, selected: selectedImages, hostId: session.hostId, key: identity.original, session: imageSession,
          supportsImages: Boolean(prepared.images || capabilities?.images), frozen: control?.frozenImageWire, signal
        })) : undefined
        // The exact Provider queue arbitrates idle dispatch atomically; a screen cannot renew a consumed boundary.
        nativeFutureAdmissionReady = nativeIdleOnly && prepared.plan.operation === 'queue-idle'
        await observeInput(diagnostic, 'provider-verify', () => assertNativeIdle())
        const correlation = carrier?.kind === 'native' ? carrier.plan.clientCorrelation : createNativeInputCorrelation(inputKey)
        const freshPlan = { ...prepared.plan, ...(correlation ? { clientCorrelation: correlation } : {}) }
        // Reopening an older send cannot add permission to cross a pending interaction.
        // Losing a previously required capability still fails the exact-plan check.
        if (carrier?.kind === 'native' && !carrier.plan.interactionQueue) delete freshPlan.interactionQueue
        if (carrier?.kind === 'native' && !isDeepStrictEqual(carrier.plan, freshPlan)) throw new AgentMuxError(
          'The original native carrier preparation changed. Keep its original gate and plan.', 'AGENT_PROMPT_SOURCE_CHANGED')
        const frozenPlan = carrier?.kind === 'native' ? carrier.plan : freshPlan
        selectedCarrier = { kind: 'native', plan: frozenPlan }
        const intent = freezeIntent(frozenPlan, imagePacket?.prompt, imagePacket?.imageDelivery)
        const claimed = await claimSession(session.agentSessionId, session.run, stored => {
          assertAdmission(stored)
          if (source && (!isDeepStrictEqual(defaultNativeSource(stored), source) || !sessionConversation && (admissionIntent?.kind !== 'exact-condition' ||
              (stored.promptCompletionAdmission === undefined ? null : stored.promptCompletionAdmission.submissionId) !== admissionIntent.condition.afterSubmissionId))) throw new AgentMuxError(
            'The original message source or predecessor changed before native admission. No input was sent.', 'AGENT_PROMPT_CONDITION_CHANGED')
          if (!isDeepStrictEqual(stored.nativeActor, original.nativeActor) || stored.promptCompletionAdmission?.submissionId === submissionId) throw new AgentMuxError('The original native claim changed before dispatch.', 'AGENT_PROMPT_INPUT_UNCONFIRMED')
          const claimedAt = Date.now()
          const next: AgentMuxStoredAgentSession = { ...invalidateAgentIdleEvidence(stored), updatedAt: Math.max(stored.updatedAt, claimedAt),
            promptCompletionAdmission: { submissionId, operationId: submissionId, inputKey: structuredClone(inputKey),
              nativeTurnCut: nativeTurnCutAtInputClaim(stored, claimedAt),
              ...(expectedCompletionId === undefined ? {} : { completionId: expectedCompletionId }),
              ...(restoredFrom === undefined ? {} : { restoredFrom }),
              ...(expectedFutureIntent === undefined ? {} : { futureIntent: { ...expectedFutureIntent } }),
              ...(inputDispatch ? { inputDispatch: structuredClone(inputDispatch) } : {}),
              intent,
              transport: 'native', acknowledged: false, native: { plan: frozenPlan, outcome: 'claimed' } } }
          delete next.terminalPromptSubmission
          if (expectedFutureIntent) {
            const saved = stored.futurePromptIntents![expectedFutureIntent.intentId]!
            next.futurePromptIntents = { ...stored.futurePromptIntents, [expectedFutureIntent.intentId]: { ...saved,
              lastOccurrenceAt: expectedFutureIntent.occurrenceAt, lastOperationId: submissionId } }
          }
          return next
        })
        // The original claim/history owner has acknowledged the complete frozen token before native send.
        const record = { agentSessionId: claimed.agentSessionId, run: { ...claimed.run }, admission: claimed.promptCompletionAdmission! }
        if (!newClaim || record.admission.transport !== 'native') throw new AgentMuxError('The original native input claim is unconfirmed; no input was replayed.', 'AGENT_PROMPT_INPUT_UNCONFIRMED')
        let result: Awaited<ReturnType<typeof prepared.send>> | undefined
        let failure: unknown
        let dispatchAttempted = false, verificationGap = false
        try {
          const current = await refreshSession(session.agentSessionId, session.run)
          if (!isDeepStrictEqual(current.promptCompletionAdmission, record.admission) || !isDeepStrictEqual(current.nativeActor, original.nativeActor) ||
              source && !isDeepStrictEqual(defaultNativeSource(current), source)) throw new AgentMuxError('The original native input claim changed.', 'STALE_AGENT_SESSION')
          const currentCapabilities = await observeInput(diagnostic, 'provider-verify', () => prepared.assertCurrent())
            .catch(error => { verificationGap = isNativeTransportGap(error); throw error })
          if (imagePacket?.images && !prepared.images && !currentCapabilities?.images) throw new AgentMuxError(
            'The original provider no longer confirms image input.', 'AGENT_PROMPT_IMAGE_UNAVAILABLE')
          await observeInput(diagnostic, 'provider-verify', () => assertNativeIdle())
          await assertRestoredInitialIdle()
          const currentRun = await observeInput(diagnostic, 'current-run', () => this.deps.kernel.status(run.runId))
            .catch(error => { verificationGap = isTransportUnavailable(error); throw error })
          this.deps.assertAgentRun(claimed, currentRun)
          if (currentRun.state.type !== 'running' || currentRun.pid !== run.pid) throw new AgentMuxError('The original native Run changed before input.', 'STALE_AGENT_SESSION')
          const nativeInputByte = control?.idleOnly?.inputByte ?? expectedInputByte
          if (nativeIdleOnly && nativeInputByte !== undefined && currentRun.acceptedInputBytes !== nativeInputByte) throw new AgentMuxError(
            'The original input fence changed before automatic admission. Ordinary input remains available.', 'AGENT_COMPLETION_CHANGED')
          // Provider/Runtime reads can yield to an accepted recovery cancellation.
          await observeInput(diagnostic, 'input-authority', async () => { await control?.authority?.assertCurrent() })
          if (futureInitialIdle || control?.recoveryInput || control?.authority?.assertSession) await this.deps.updateExactAgentSession(session.agentSessionId, session.run, stored => {
            assertInteraction(stored)
            assertRestoredClaimCurrent(stored)
            control?.recoveryInput?.assertSession(stored)
            control?.authority?.assertSession?.(stored)
            if (!isDeepStrictEqual(stored.promptCompletionAdmission, record.admission)) throw new AgentMuxError('The original native input claim changed.', 'STALE_AGENT_SESSION')
            return stored
          }, expectedFutureIntent?.intentId, control?.authority?.binding)
          dispatchAttempted = true
          result = await observeInput(diagnostic, 'provider-send', () => prepared.send(intent.prompt, frozenPlan, imagePacket?.images))
        } catch (error) { failure = error }
        const next = structuredClone(record)
        if (next.admission.transport !== 'native') throw new AgentMuxError('Native input cannot settle PTY bytes.', 'AGENT_PROMPT_INPUT_UNCONFIRMED')
        next.admission.native = { plan: frozenPlan, ...(result ?? { outcome: dispatchAttempted ? 'unknown' as const : 'not-applied' as const }) }
        if (result?.outcome === 'admitted') next.admission.acknowledged = true
        if (result?.outcome === 'not-applied' || !dispatchAttempted) next.admission.notApplied = true
        await observeInput(diagnostic, 'input-receipt', () => this.deps.store.settlePromptAdmission(record, next), 'native-receipt')
        await refreshSession(session.agentSessionId, session.run)
        if (!dispatchAttempted) {
          if (verificationGap) control?.onNativeVerificationGap?.()
          const error = new AgentMuxError('The original native input was not sent because its prepared source or admission changed. Its receipt is retained; the Agent and terminal remain available.', 'AGENT_PROMPT_INPUT_NOT_APPLIED', undefined, { disposition: 'not_applied', confirmedInputBytes: 0 })
          Object.defineProperty(error, 'cause', { value: failure }); throw error
        }
        if (!result) {
          const error = new AgentMuxError('The original native request outcome is unknown. Its frozen operation and correlation are retained; it will not be replayed.', 'AGENT_PROMPT_INPUT_UNCONFIRMED', undefined, { disposition: 'unknown', confirmedInputBytes: null })
          Object.defineProperty(error, 'cause', { value: failure }); throw error
        }
        if (result.outcome === 'not-applied') throw new AgentMuxError('The original native actor rejected this delivery attempt. Its receipt is retained; a saved input can be continued through its original input owner.', 'AGENT_PROMPT_INPUT_NOT_APPLIED', undefined, { disposition: 'not_applied', confirmedInputBytes: 0 })
        return
      } finally {
        try { await observeInput(diagnostic, 'provider-cleanup', async () => { await prepared.dispose() }) }
        catch {
          // Helper cleanup cannot change the already settled original input receipt.
          this.deps.publisher.publish({ type: 'agent-error', code: 'AGENT_NATIVE_INPUT_CLEANUP_FAILED',
            message: `The private native input helper for Agent ${session.agentSessionId}, input ${submissionId} could not be fully released. The original input receipt is unchanged; inspect Runtime diagnostics before retrying cleanup.`,
            evidence: { source: 'agentmux', observedAt: Date.now(), run: { ...session.run } } })
        }
      }
    } catch (error) { throw nativePreparationFailure(error) } }
    if (plan.kind === 'native-rpc' || carrier?.kind === 'launch') throw new AgentMuxError(
      'The original carrier is unavailable; its input cannot use another transport.', 'AGENT_PROMPT_INPUT_UNCONFIRMED')
    control?.assertTerminalStartup?.(session)
    const selectedImages = message?.inputImages
    const terminalImages = selectedImages?.length && message && (!rejoiningFrozenPlan || control?.frozenImageWire?.imageDelivery)
      ? await observeInput(diagnostic, 'provider-prepare', () => prepareInputImages(this.deps.inputResources, {
        prompt, body: message.userContent, selected: selectedImages, hostId: session.hostId, key: identity.original, session: imageSession,
        supportsImages: false, frozen: control?.frozenImageWire, signal: renderSignal ?? signal
      })) : undefined
    if (terminalImages && !rejoiningFrozenPlan) {
      const preparedPlan = provider.planPromptInput(terminalImages.prompt, manual ? { currentTerminal: true } :
        sessionConversation || execution === 'default' ? undefined : { execution })
      if (carrier?.kind === 'pty' && !isDeepStrictEqual(carrier.plan, preparedPlan)) throw new AgentMuxError(
        'The original terminal image payload changed. Inspect its original input receipt.', 'AGENT_PROMPT_INPUT_UNCONFIRMED')
      plan = preparedPlan
      selectedCarrier = { ...selectedCarrier, kind: 'pty', plan }
    }
    const intent = freezeIntent(plan, terminalImages?.prompt, terminalImages?.imageDelivery)
    const assertTurnBoundary = (current: AgentMuxAgentSession, hasPreviousPrompt: boolean): boolean => {
      // Native cancellation ends a turn without completing it successfully. Both input
      // plans consume that boundary in the same admission; composer observations do not prove it.
      const completionId = agentTurnCompletionIdentity(current)
      const completed = completionId !== undefined && (current.promptCompletionAdmission?.completionId !== completionId || expectedFutureIntent !== undefined)
      const ended = agentTurnEndBoundary(current) !== undefined
      const uncertain = !completed && !ended &&
        (hasPreviousPrompt || current.semanticStatus?.state === 'working' &&
          (!recoveryIdle || current.semanticStatus.nativeTurnId !== undefined))
      if (uncertain && ((!allowUncertainTurn && !currentTerminal) || expectedCompletionId !== undefined)) {
        const beforeClaim = !rejoiningFrozenPlan && !newClaim && !inputAttempted && !inputDispatch && !control?.authorizeDispatch &&
          current.promptCompletionAdmission?.submissionId !== submissionId && current.terminalPromptSubmission?.submissionId !== submissionId
        throw new AgentMuxError(
          'The previous turn has not been confirmed complete. Your message is kept. Wait for its completion or explicitly continue; the Agent may still be working.',
          'AGENT_TURN_END_UNCONFIRMED', undefined, beforeClaim ? { disposition: 'not_applied', confirmedInputBytes: 0 } : undefined
        )
      }
      return uncertain
    }
    const settledDelivery = (
      stored: AgentMuxStoredAgentSession,
      uncertain: boolean
    ): AgentTerminalPromptDeliveryState | undefined => {
      if (uncertain) {
        return {
          state: 'unverified',
          mode: 'degraded',
          reason: 'turn-end-unconfirmed',
          submissionId,
          run: { ...stored.run },
          observedAt: Date.now()
        }
      }
      if (
        stored.terminalPromptDelivery?.submissionId === submissionId &&
        stored.terminalPromptDelivery?.reason === 'input-unconfirmed'
      ) {
        return undefined
      }
      return stored.terminalPromptDelivery
    }
    const publishSettledNotice = async (uncertain: boolean): Promise<void> => {
      if (uncertain) {
        await this.publishDeliveryDegrade(session, {
          state: 'unverified',
          mode: 'degraded',
          reason: 'turn-end-unconfirmed',
          submissionId,
          run: { ...session.run },
          observedAt: Date.now()
        })
      } else {
        await this.clearDelivery(session, submissionId)
      }
    }
    const claimInput = (current: AgentMuxStoredAgentSession, operationId: string, startByte: number, endByte: number, uncertainTurn: boolean): AgentMuxStoredAgentSession => {
      beginClaim()
      const completionId = agentTurnCompletionIdentity(current)
      const ended = agentTurnEndBoundary(current) !== undefined
      const observedAt = Date.now()
      const nativeTurnCut = current.promptCompletionAdmission?.submissionId === submissionId
        ? current.promptCompletionAdmission.nativeTurnCut : nativeTurnCutAtInputClaim(current, observedAt)
      const next: AgentMuxStoredAgentSession = { ...invalidateAgentIdleEvidence(current), updatedAt: Math.max(current.updatedAt, observedAt), promptCompletionAdmission: {
        submissionId, inputKey: structuredClone(inputKey), ...(inputDispatch ? { inputDispatch: structuredClone(inputDispatch) } : {}),
        ...(completionId ? { completionId } : {}), ...(restoredFrom === undefined ? {} : { restoredFrom }),
        ...(nativeTurnCut ? { nativeTurnCut } : {}),
        ...(expectedFutureIntent ? { futureIntent: { ...expectedFutureIntent } } : {}), operationId, startByte, endByte, outputCursorBytes: run.latestOutputBytes,
        intent,
        acknowledged: false,
        ...(current.promptCompletionAdmission?.submissionId === submissionId && current.promptCompletionAdmission.frameRefresh
          ? { frameRefresh: current.promptCompletionAdmission.frameRefresh } : {}),
        ...(uncertainTurn ? { uncertainTurn: true } : {})
      }, ...(ended ? { terminalPromptReadiness: { ...current.terminalPromptReadiness!, consumedBySubmissionId: submissionId } } : {}),
      ...(uncertainTurn ? { terminalPromptDelivery: {
        state: 'unverified' as const, mode: 'degraded' as const, reason: 'turn-end-unconfirmed' as const,
        submissionId, run: { ...current.run }, observedAt
      } } : {}) }
      delete next.terminalPromptSubmission
      if (expectedFutureIntent) {
        const saved = current.futurePromptIntents![expectedFutureIntent.intentId]!
        next.futurePromptIntents = { ...current.futurePromptIntents, [expectedFutureIntent.intentId]: { ...saved, lastOccurrenceAt: expectedFutureIntent.occurrenceAt, lastOperationId: submissionId } }
      }
      if (!uncertainTurn) delete next.terminalPromptDelivery
      return next
    }
    const cancelConsumedNativeReadiness = (current: AgentMuxAgentSession): void => {
      if (current.terminalPromptReadiness?.source === 'native-stop' &&
        current.terminalPromptReadiness.consumedBySubmissionId === submissionId) this.cancelReadiness(current.agentSessionId)
    }
    // The bytes are already applied. Commit their receipt against the locked
    // input claim, without repeating dispatch or retrying a whole Session CAS.
    const saveReceipt = (claim: AgentMuxStoredAgentSession,
      change: (stored: AgentMuxStoredAgentSession) => AgentMuxStoredAgentSession) =>
      withClaim(() => this.deps.registry.update(session.agentSessionId, session.run, stored => {
        assertTerminalReceiptOwner(claim, stored)
        return change(stored)
      }, undefined, expectedFutureIntent?.intentId, undefined, 'terminal-receipt'))
    const acknowledgeTerminal = (claim: AgentMuxStoredAgentSession, uncertain: boolean) =>
      saveReceipt(claim, stored => {
        const delivery = settledDelivery(stored, uncertain)
        const state = stored.terminalPromptSubmission
        const next: AgentMuxStoredAgentSession = {
          ...stored,
          promptCompletionAdmission: {
            ...stored.promptCompletionAdmission!,
            acknowledged: true,
            notApplied: false,
            ...(uncertain ? { uncertainTurn: true } : {})
          },
          ...(state ? { terminalPromptSubmission: {
            ...state,
            payload: { ...state.payload, acknowledged: true },
            submit: { ...state.submit, acknowledged: true }
          } } : {}),
          ...(delivery ? { terminalPromptDelivery: delivery } : {}),
          updatedAt: Math.max(stored.updatedAt, Date.now())
        }
        if (!delivery && next.terminalPromptDelivery?.submissionId === submissionId) delete next.terminalPromptDelivery
        return next
      })
    if (plan.kind === 'single-phase') {
      const operationId = terminalPromptPhaseOperationIdentity(session, submissionId, 'payload', plan.data)
      const expectedByte = run.acceptedInputBytes
      if (expectedByte === null) {
        throw new AgentMuxError('CtxMux omitted its accepted Input byte cursor.', 'CTXMUX_INPUT_CURSOR_MISSING')
      }
      let uncertainTurn = false
      const current = await claimSession(session.agentSessionId, session.run, (stored) => {
        const admitted = stored.promptCompletionAdmission
        if ((admitted?.transport === 'native' || admitted?.transport === 'launch') && (admitted.submissionId === submissionId || !manual && !admitted.acknowledged && !agentPromptNotApplied(stored))) throw new AgentMuxError('A Native admission cannot be interpreted as PTY bytes.', 'AGENT_PROMPT_INPUT_UNCONFIRMED')
        if (admitted && admitted.transport !== 'native' && admitted.transport !== 'launch' && (admitted.operationId === operationId || admitted.submissionId === submissionId)) {
          if (admitted.operationId !== operationId ||
            admitted.endByte - admitted.startByte !== Buffer.byteLength(plan.data)) {
            throw new AgentMuxError('Agent prompt operation was reused with conflicting Session or content.', 'AGENT_PROMPT_OPERATION_CONFLICT')
          }
          if (run.acceptedInputBytes === null || run.acceptedInputBytes < admitted.endByte) assertInteraction(stored)
          uncertainTurn = admitted.uncertainTurn === true
          return stored
        }
        assertAdmission(stored)
        const incomplete = admitted !== undefined && admitted.transport !== 'native' && admitted.transport !== 'launch' && (run.acceptedInputBytes === null || run.acceptedInputBytes < admitted.endByte)
        const replaceableClaim = admitted?.notApplied === true
        if (incomplete && !replaceableClaim) {
          throw new AgentMuxError('Another Agent prompt operation is incomplete for this Run.', 'AGENT_PROMPT_SUBMISSION_BUSY')
        }
        uncertainTurn = assertTurnBoundary(stored, admitted !== undefined)
        const claimed = claimInput(stored, operationId, expectedByte, expectedByte + Buffer.byteLength(plan.data), uncertainTurn)
        const phase = terminalPromptInputPhase(session.run.runId, intent.ownerInstanceId, operationId, expectedByte, plan.data)
        if (phase.chunks && claimed.promptCompletionAdmission?.transport !== 'native' && claimed.promptCompletionAdmission?.transport !== 'launch') claimed.promptCompletionAdmission = {
          ...claimed.promptCompletionAdmission!, chunks: phase.chunks }
        return claimed
      })
      const admitted = current.promptCompletionAdmission?.transport !== 'native' && current.promptCompletionAdmission?.transport !== 'launch' && current.promptCompletionAdmission?.operationId === operationId ? current.promptCompletionAdmission : undefined
      cancelConsumedNativeReadiness(current)
      if (uncertainTurn) await this.publishDeliveryDegrade(session, {
        state: 'unverified', mode: 'degraded', reason: 'turn-end-unconfirmed',
        submissionId, run: { ...session.run }, observedAt: Date.now()
      })
      if (admitted?.acknowledged) {
        if (expectedByte < admitted.endByte) throw new AgentMuxError(
          'CtxMux Input cursor precedes the persisted prompt phase receipt.', 'AGENT_PROMPT_SUBMISSION_STATE_INVALID')
        await publishSettledNotice(uncertainTurn)
        return
      }
      let receiptClaim = current
      await this.applyInputPhase(session, submissionId, {
        operationId, inputByteRange: { startByte: admitted!.startByte, endByte: admitted!.endByte },
        acknowledged: false, ...(admitted!.chunks ? { chunks: admitted!.chunks } : {})
      }, plan.data, expectedByte, async chunk => {
        receiptClaim = await saveReceipt(receiptClaim, stored => {
          const original = stored.promptCompletionAdmission
          if (original?.submissionId !== submissionId || original.operationId !== operationId || !original.chunks?.some(item =>
            item.operationId === chunk.operationId && isDeepStrictEqual(item.inputByteRange, chunk.inputByteRange))) {
            throw new AgentMuxError('The original prompt chunk claim changed.', 'AGENT_PROMPT_OPERATION_CONFLICT')
          }
          return { ...stored, promptCompletionAdmission: { ...original, chunks: original.chunks.map(item =>
            item.operationId === chunk.operationId ? { ...item, acknowledged: true } : item) }, updatedAt: Math.max(stored.updatedAt, Date.now()) }
        })
      }, undefined, beforeInput, diagnostic)
      await acknowledgeTerminal(receiptClaim, uncertainTurn)
      await publishSettledNotice(uncertainTurn)
      return
    }
    if (!plan.payload || !(plan.kind === 'render-then-submit' ? plan.renderedText : plan.payloadText) || !plan.submit) {
      throw new AgentMuxError(
        'Provider terminal prompt phases cannot be empty.',
        'INVALID_AGENT_PROVIDER'
      )
    }

    const immediateStrategy = provider.catalog.capabilities.promptExecution?.immediate
    if (plan.kind === 'render-then-submit' && (currentTerminal ? Boolean(plan.prepare) : execution === 'default' ? Boolean(plan.prepare) :
        !(plan.prepare && (immediateStrategy === 'interrupt-before-input' || rejoiningFrozenPlan)))) {
      throw new AgentMuxError('Provider preparation does not match this single prompt execution authorization.', 'AGENT_PROMPT_OPERATION_CONFLICT')
    }
    const nativeContext: AgentProviderPromptExecutionContext = { args: this.deps.providerArgs?.(session, run) ?? run.args, workspacePath: session.workspacePath,
      ...(session.hostId === 'local' && run.pid !== null ? { processId: run.pid } : {}),
      ...(session.nativeHandle ? { nativeHandle: session.nativeHandle } : {}) }
    if (session.nativePromptPredecessor?.run.runId === session.run.runId &&
      session.retiredRuns.at(-1)?.runId === session.nativePromptPredecessor.previousRun.runId) {
      Object.assign(nativeContext, { nativePromptPredecessor: session.nativePromptPredecessor })
    }
    let payloadConsumption: import('./types.js').AgentPromptPayloadConsumption | undefined
    if (plan.kind === 'payload-then-submit') {
      const saved = this.deps.requireAgentSession(session.agentSessionId), original = saved.terminalPromptSubmission
      const rejoining = original?.submissionId === submissionId || saved.promptCompletionAdmission?.submissionId === submissionId
      try {
        const command = this.deps.providerCommand?.(session, run) ?? run.program
        if (command !== null) nativeContext.command = command
        const env = await this.deps.providerExecutionEnvironment?.(session)
        if (env !== undefined) nativeContext.env = env
        if (!provider.promptPayloadConsumption) throw new AgentMuxError('Provider omitted native payload consumption.', 'INVALID_AGENT_PROVIDER')
        payloadConsumption = original?.submissionId === submissionId && sameRun(original.run, session.run)
          ? original.payloadConsumption : await provider.promptPayloadConsumption.prepare(nativeContext, plan.payloadText)
        if (!payloadConsumption?.sourceId || !payloadConsumption.baselineId) throw new AgentMuxError('The original native payload baseline is unavailable.', 'AGENT_PROMPT_PAYLOAD_CONSUMPTION_UNCONFIRMED')
      } catch (error) {
        // This read-only failure precedes this new operation's first claim/write.
        // It must not reclassify any retained original claim or partial input.
        if (!rejoining) throw promptPreparationFailure(error)
        throw error
      }
    }
    let preparation: NonNullable<AgentMuxAgentSession['terminalPromptSubmission']>['prepare']
    const verifyTransport = async (nativeSourceId: string | undefined, firstInputFence: boolean): Promise<void> => {
      const qualified = transportQualification
      if (qualified && (qualified.agentSessionId !== session.agentSessionId || !sameRun(qualified.run, session.run) ||
          qualified.processId !== run.pid || qualified.nativeHandleIdentity !== JSON.stringify(session.nativeHandle ?? null) ||
          qualified.submissionId !== submissionId || qualified.promptDigest !== createHash('sha256').update(prompt).digest('base64url') ||
          qualified.transport.nativeSourceId !== nativeSourceId || Date.now() >= qualified.deadline)) {
        throw new AgentMuxError('Original transport preparation no longer matches this message.', 'AGENT_PROMPT_IMMEDIATE_TRANSPORT_UNCONFIRMED')
      }
      const remaining = qualified ? qualified.deadline - Date.now() : 8_000
      const signals = [AbortSignal.timeout(Math.max(1, remaining)), ...(renderSignal ? [renderSignal] : []), ...(signal ? [signal] : [])]
      const context = { ...nativeContext, ...(nativeSourceId ? { nativeSourceId } : {}), signal: AbortSignal.any(signals) }
      beginPromptPreparationPhase(protocolInput, 'native-transport-verifier')
      const confirmed = await observePromptInput(context.signal, async () => qualified
        ? await qualified.transport.verifyCurrentTransport(context)
        : !provider.verifyPromptExecutionTransport || await provider.verifyPromptExecutionTransport(context))
      completePromptPreparationPhase(protocolInput)
      if (!confirmed) throw new AgentMuxError('The native input transport is unconfirmed.', 'AGENT_PROMPT_IMMEDIATE_TRANSPORT_UNCONFIRMED')
      if (qualified) {
        beginPromptPreparationPhase(protocolInput, 'final-run-status')
        const fresh = await observePromptInput(context.signal, () => this.deps.kernel.status(run.runId).catch(protocolInput?.targetReadFailed))
        completePromptPreparationPhase(protocolInput)
        this.deps.assertAgentRun(session, fresh)
        context.signal.throwIfAborted()
        if (firstInputFence && fresh.terminalReplyProfile && !(carrier?.kind === 'pty' && carrier.qualification)) {
          await creditNativeTerminalReplyInput(this.deps.kernel, protocolInput, fresh, context.signal)
          context.signal.throwIfAborted()
        }
        if (fresh.state.type !== 'running' || fresh.pid !== qualified.processId ||
            firstInputFence && fresh.acceptedInputBytes !== preparedInputByte(qualified, protocolInput)) {
          throw new AgentMuxError('Input or process identity changed during preparation.', 'AGENT_PROMPT_IMMEDIATE_TRANSPORT_UNCONFIRMED')
        }
        run = fresh
      }
    }
    if (plan.prepare && session.terminalPromptSubmission?.submissionId !== submissionId) {
      const rejoiningOriginal = session.promptCompletionAdmission?.submissionId === submissionId
      let inputAttempted = false
      try {
        const transportEvidence = provider.readPromptExecutionEvidence ? await provider.readPromptExecutionEvidence(nativeContext) : undefined
        await verifyTransport(transportEvidence?.sourceId, session.promptCompletionAdmission?.submissionId !== submissionId || !session.promptCompletionAdmission.frameRefresh)
        let frameRefresh = session.promptCompletionAdmission?.submissionId === submissionId
          ? session.promptCompletionAdmission.frameRefresh : undefined
        const joiningRefresh = frameRefresh && run.acceptedInputBytes !== null && run.acceptedInputBytes >= frameRefresh.inputByteRange.endByte
        if (!joiningRefresh && transportEvidence?.terminalComposer !== 'empty') throw new AgentMuxError(
          'The original native terminal composer is unconfirmed.', 'AGENT_PROMPT_IMMEDIATE_CONTEXT_UNCONFIRMED')
        if (plan.prepare.refresh && (!frozenPreparation || frameRefresh)) {
          // Only this explicit intent authorizes native non-submitting refresh. The
          // restored grid remains owner-confirmed before any native redraw occurs.
          if (expectedCompletionId !== undefined) throw new AgentMuxError('Automatic admission cannot authorize native refresh.', 'INVALID_AGENT_PROMPT')
          let resizeRevision = frameRefresh?.resizeRevision ?? -1
          if (!frozenPreparation) await this.deps.screenEvidence.wait(session, run.latestOutputBytes, false, screen => {
            resizeRevision = screen.geometryRevision
            return true
          }, { timeoutMs: 2_000, timeoutMessage: 'Native screen attributes are unconfirmed.',
            terminalMessage: 'Agent Run exited before native refresh.',
            ...(frameRefresh ? { checkpointFrameFence: { outputByte: frameRefresh.outputCursorBytes, resizeRevision: frameRefresh.resizeRevision } } : {}),
            ...(renderSignal ? { signal: renderSignal } : {}) })
          if (!transportEvidence || frameRefresh && frameRefresh.nativeSourceId !== transportEvidence.sourceId) {
            throw new AgentMuxError('Native refresh source is unconfirmed.', 'AGENT_PROMPT_IMMEDIATE_CONTEXT_UNCONFIRMED')
          }
          if (frameRefresh && (frameRefresh.operationId !== terminalPromptPhaseOperationIdentity(session, submissionId, 'refresh',
              JSON.stringify([plan.prepare.refresh, frameRefresh.nativeSourceId, frameRefresh.resizeRevision])) ||
              frameRefresh.inputByteRange.endByte - frameRefresh.inputByteRange.startByte !== Buffer.byteLength(plan.prepare.refresh))) {
            throw new AgentMuxError('Native refresh intent was reused with conflicting content.', 'AGENT_PROMPT_OPERATION_CONFLICT')
          }
          // An acknowledged refresh at an older geometry can be renewed. An
          // uncertain request always rejoins its original Runtime receipt first.
          if (!frameRefresh || !frozenPreparation && frameRefresh.acknowledged && frameRefresh.resizeRevision !== resizeRevision) {
            if (transportQualification) await verifyTransport(transportEvidence.sourceId, frameRefresh === undefined)
            const refreshedRun = await observeInput(diagnostic, 'current-run', () => this.deps.kernel.status(run.runId))
            this.deps.assertAgentRun(session, refreshedRun)
            run = refreshedRun
            if (run.acceptedInputBytes === null) throw new AgentMuxError('CtxMux omitted its accepted Input byte cursor.', 'CTXMUX_INPUT_CURSOR_MISSING')
            const operationId = terminalPromptPhaseOperationIdentity(session, submissionId, 'refresh',
              JSON.stringify([plan.prepare.refresh, transportEvidence.sourceId, resizeRevision]))
            const startByte = transportQualification && frameRefresh === undefined ? preparedInputByte(transportQualification, protocolInput) : run.acceptedInputBytes
            const endByte = startByte + Buffer.byteLength(plan.prepare.refresh)
            const frozen = await updateSession(session.agentSessionId, session.run, stored => {
              assertAdmission(stored)
              const next = claimInput(stored, operationId, startByte, endByte, false)
              return { ...next, promptCompletionAdmission: { ...next.promptCompletionAdmission!, frameRefresh: {
                operationId, inputByteRange: { startByte, endByte }, acknowledged: false,
                outputCursorBytes: run.latestOutputBytes, resizeRevision, nativeSourceId: transportEvidence.sourceId
              } } }
            })
            frameRefresh = frozen.promptCompletionAdmission!.frameRefresh!
          }
          if (frameRefresh.notApplied) throw new AgentMuxError('The original refresh was not applied; its range cannot be reused.', 'AGENT_PROMPT_INPUT_NOT_APPLIED', 'not_applied')
          if (!frameRefresh.acknowledged) {
            const current = await refreshSession(session.agentSessionId, session.run)
            if (run.acceptedInputBytes === null || run.acceptedInputBytes < frameRefresh.inputByteRange.endByte) assertAdmission(current)
            inputAttempted = true
            const accepted = await this.applyInput(session, submissionId, {
              ownerInstanceId: current.promptCompletionAdmission!.intent!.ownerInstanceId,
              operationId: frameRefresh.operationId, expectedByte: frameRefresh.inputByteRange.startByte, data: plan.prepare.refresh
            }, 'refresh')
            if (accepted.appliedByteRange.startByte !== frameRefresh.inputByteRange.startByte ||
                accepted.appliedByteRange.endByte !== frameRefresh.inputByteRange.endByte ||
                accepted.run.acceptedInputBytes === null || accepted.run.acceptedInputBytes < frameRefresh.inputByteRange.endByte) {
              throw new AgentMuxError('Native refresh receipt does not match its frozen Input.', 'AGENT_PROMPT_SUBMISSION_RECEIPT_MISMATCH')
            }
            run = accepted.run
            const frozen = frameRefresh
            await updateSession(session.agentSessionId, session.run, stored => {
              if (stored.promptCompletionAdmission?.submissionId !== submissionId ||
                  stored.promptCompletionAdmission.frameRefresh?.operationId !== frozen.operationId) {
                throw new AgentMuxError('Native refresh admission changed before settlement.', 'STALE_AGENT_SESSION')
              }
              return { ...stored, promptCompletionAdmission: { ...stored.promptCompletionAdmission,
                frameRefresh: { ...frozen, acknowledged: true } }, updatedAt: Math.max(stored.updatedAt, Date.now()) }
            })
            frameRefresh = { ...frameRefresh, acknowledged: true }
          } else if (run.acceptedInputBytes === null || run.acceptedInputBytes < frameRefresh.inputByteRange.endByte) {
            throw new AgentMuxError('CtxMux Input cursor precedes native refresh receipt.', 'AGENT_PROMPT_SUBMISSION_STATE_INVALID')
          }
        }
        const nativeEvidence = await provider.readPromptExecutionEvidence?.(nativeContext)
        if (!nativeEvidence || nativeEvidence.terminalComposer !== 'empty' ||
            transportEvidence?.sourceId !== nativeEvidence.sourceId || nativeEvidence.state === 'working' && !nativeEvidence.nativeTurnId) {
          throw new AgentMuxError('The original native turn and empty terminal composer are unconfirmed.', 'AGENT_PROMPT_IMMEDIATE_CONTEXT_UNCONFIRMED')
        }
        if (transportQualification) await verifyTransport(nativeEvidence.sourceId, frameRefresh === undefined)
        const context = nativeEvidence.state === 'working' ? 'interruptible' : 'idle'
        preparation = { context, nativeSourceId: nativeEvidence.sourceId, previousReceiptId: nativeEvidence.id,
          ...(nativeEvidence.nativeTurnId ? { nativeTurnId: nativeEvidence.nativeTurnId } : {}),
          ...(context === 'idle' ? { readyThroughByte: run.latestOutputBytes } : {}) }
      } catch (error) {
        const preclaim = protocolInput?.preclaim
        if (!rejoiningOriginal && !inputAttempted && preclaim && !preclaim.claimStarted && error === preclaim.interruption) throw error
        await this.publishDeliveryDegrade(session, { state: 'unverified', mode: 'degraded',
          reason: 'immediate-context-unconfirmed', submissionId, run: { ...session.run }, observedAt: Date.now() })
        if (!rejoiningOriginal && !inputAttempted) throw promptPreparationFailure(error)
        throw new AgentMuxError('Immediate execution context is unconfirmed. This message is kept; ordinary input and the healthy Run remain available. Review native pending input or draft, then retry this exact message.',
          'AGENT_PROMPT_IMMEDIATE_CONTEXT_UNCONFIRMED', promptFailureCauseDetail(error), error instanceof AgentMuxError ? error.controlFailure : undefined)
      }
    }
    const promptDigest = createHash('sha256').update(intent.prompt).digest('base64url')
    const payloadOperationId = terminalPromptPhaseOperationIdentity(
      session,
      submissionId,
      'payload',
      plan.payload
    )
    const submitOperationId = terminalPromptPhaseOperationIdentity(
      session,
      submissionId,
      'submit',
      plan.submit
    )
    const payloadBytes = Buffer.byteLength(plan.payload)
    const submitBytes = Buffer.byteLength(plan.submit)
    type Submission = NonNullable<AgentMuxAgentSession['terminalPromptSubmission']>
    const assertSubmission = (value: Submission): void => {
      if (
        value.run.runId !== session.run.runId ||
        value.submissionId !== submissionId ||
        value.promptDigest !== promptDigest ||
        Boolean(value.prepare) !== Boolean(plan.prepare) ||
        (value.prepare?.interrupt && (!plan.prepare ||
          value.prepare.interrupt.operationId !== terminalPromptPhaseOperationIdentity(session, submissionId, 'interrupt', plan.prepare.interrupt) ||
          value.prepare.interrupt.inputByteRange.endByte - value.prepare.interrupt.inputByteRange.startByte !== Buffer.byteLength(plan.prepare.interrupt) ||
          value.prepare.interrupt.inputByteRange.endByte !== value.payload.inputByteRange.startByte)) ||
        (value.readinessEvidence !== undefined && value.readinessEvidence.readyThroughByte < value.readinessEvidence.outputCursorBytes) ||
        (value.readinessEvidence !== undefined && value.outputCursorBytes < value.readinessEvidence.readyThroughByte) ||
        value.payload.operationId !== payloadOperationId ||
        value.submit.operationId !== submitOperationId ||
        value.payload.inputByteRange.endByte - value.payload.inputByteRange.startByte !== payloadBytes ||
        value.submit.inputByteRange.endByte - value.submit.inputByteRange.startByte !== submitBytes ||
        value.payload.inputByteRange.endByte !== value.submit.inputByteRange.startByte
      ) {
        throw new AgentMuxError(
          'Agent prompt operation was reused with conflicting Session or content.',
          'AGENT_PROMPT_OPERATION_CONFLICT'
        )
      }
    }
    const expectedByte = run.acceptedInputBytes
    if (expectedByte === null) {
      throw new AgentMuxError('CtxMux omitted its accepted Input byte cursor.', 'CTXMUX_INPUT_CURSOR_MISSING')
    }
    let uncertainTurn = false
    const claimPromptReadiness = (
      stored: AgentMuxStoredAgentSession
    ): AgentMuxStoredAgentSession => {
      const existing = stored.terminalPromptSubmission
      if (existing?.submissionId === submissionId) {
        assertSubmission(existing)
        // A pending interaction permits receipt recovery only, never additional input bytes.
        if (run.acceptedInputBytes === null || run.acceptedInputBytes < existing.submit.inputByteRange.endByte) assertInteraction(stored)
        uncertainTurn = stored.promptCompletionAdmission?.uncertainTurn === true
        return stored
      }
      assertAdmission(stored)
      const replaceableClaim = stored.promptCompletionAdmission?.notApplied === true || existing?.submit.notApplied === true
      if (existing && !existing.submit.acknowledged && !replaceableClaim) {
        throw new AgentMuxError(
          'Another Agent prompt operation is incomplete for this Run.',
          'AGENT_PROMPT_SUBMISSION_BUSY',
          promptReadinessDetail({
            runId: session.run.runId,
            activeSubmissionId: existing.submissionId,
            payloadAcknowledged: existing.payload.acknowledged,
            submitAcknowledged: existing.submit.acknowledged,
            payloadStartByte: existing.payload.inputByteRange.startByte,
            payloadEndByte: existing.payload.inputByteRange.endByte,
            submitStartByte: existing.submit.inputByteRange.startByte,
            submitEndByte: existing.submit.inputByteRange.endByte,
            acceptedInputBytes: run.acceptedInputBytes ?? 'unknown'
          })
        )
      }
      // A declared steer continues the active turn; it does not invent a turn-end fact.
      uncertainTurn = plan.prepare ? false : assertTurnBoundary(stored, existing !== undefined || stored.promptCompletionAdmission !== undefined)
      if (plan.prepare && (!preparation || (!preparation.nativeSourceId && preparation.previousReceiptId !== stored.hookReceipt?.id))) {
        throw new AgentMuxError('Native context changed before immediate admission.', 'AGENT_PROMPT_IMMEDIATE_CONTEXT_UNCONFIRMED')
      }
      const interruptBytes = preparation?.context === 'interruptible' ? Buffer.byteLength(plan.prepare!.interrupt) : 0
      const interruptOperationId = interruptBytes ? terminalPromptPhaseOperationIdentity(session, submissionId, 'interrupt', plan.prepare!.interrupt) : undefined
      const readiness = stored.terminalPromptReadiness
      const readinessEvidence = readiness && readiness.run.runId === session.run.runId &&
        readiness.outputCursorBytes !== undefined &&
        readiness.readyThroughByte !== undefined &&
        (readiness.consumedBySubmissionId === undefined ||
          (replaceableClaim && readiness.consumedBySubmissionId === existing?.submissionId))
        ? { source: readiness.source, id: readiness.id, outputCursorBytes: readiness.outputCursorBytes,
            readyThroughByte: readiness.readyThroughByte }
        : undefined
      // Readiness is an observation, not a one-use permission to send. The acknowledged
      // transaction above and CtxMux's byte cursor serialize input; stale/missing observations
      // must not lock a healthy Agent out. Payload rendering below still verifies or degrades.
      const outputCursorBytes = Math.max(run.latestOutputBytes, readinessEvidence?.readyThroughByte ?? 0)
      return {
        ...claimInput(stored, interruptOperationId ?? payloadOperationId, expectedByte, expectedByte + interruptBytes + payloadBytes + submitBytes, uncertainTurn),
        ...(readinessEvidence ? { terminalPromptReadiness: {
          ...readiness!, consumedBySubmissionId: submissionId
        } } : {}),
        terminalPromptSubmission: {
          run: { ...stored.run },
          submissionId,
          promptDigest,
          ...(readinessEvidence ? { readinessEvidence } : {}),
          outputCursorBytes,
          ...(payloadConsumption ? { payloadConsumption } : {}),
          ...(preparation ? { prepare: { ...preparation,
            ...(interruptOperationId ? { interrupt: terminalPromptInputPhase(session.run.runId, intent.ownerInstanceId,
              interruptOperationId, expectedByte, plan.prepare!.interrupt) } : {}) } } : {}),
          payload: terminalPromptInputPhase(session.run.runId, intent.ownerInstanceId, payloadOperationId, expectedByte + interruptBytes, plan.payload),
          submit: terminalPromptInputPhase(session.run.runId, intent.ownerInstanceId, submitOperationId, expectedByte + interruptBytes + payloadBytes, plan.submit)
        },
        updatedAt: Date.now()
      }
    }
    beginPromptPreparationPhase(protocolInput, 'claim-entry')
    let current = await claimSession(
      session.agentSessionId, session.run, claimPromptReadiness
    )
    let submission = current.terminalPromptSubmission
    cancelConsumedNativeReadiness(current)
    if (!submission) {
      throw new AgentMuxError(
        'Agent prompt submission claim was not persisted.',
        'AGENT_PROMPT_SUBMISSION_STATE_INVALID'
      )
    }
    assertSubmission(submission)
    if (uncertainTurn) await this.publishDeliveryDegrade(session, {
      state: 'unverified', mode: 'degraded', reason: 'turn-end-unconfirmed',
      submissionId, run: { ...session.run }, observedAt: Date.now()
    })
    let acceptedInputBytes = expectedByte

    const applyPhase = async (
      phaseName: 'interrupt' | 'payload' | 'submit',
      data: string
    ): Promise<void> => {
      const currentSession = await refreshSession(session.agentSessionId, session.run)
      submission = currentSession.terminalPromptSubmission
      if (!submission) {
        throw new AgentMuxError(
          'Agent prompt submission claim disappeared.',
          'AGENT_PROMPT_SUBMISSION_STATE_INVALID'
        )
      }
      assertSubmission(submission)
      const phase = phaseName === 'interrupt' ? submission.prepare?.interrupt : submission[phaseName]
      if (!phase) throw new AgentMuxError('The original preparation phase is missing.', 'AGENT_PROMPT_SUBMISSION_STATE_INVALID')
      if (phase.notApplied) {
        throw new AgentMuxError('The original prompt phase was not applied. Its accepted payload is kept; this input range cannot be reused.',
          'AGENT_PROMPT_INPUT_NOT_APPLIED', 'not_applied')
      }
      if (phase.acknowledged) {
        if (acceptedInputBytes === null || acceptedInputBytes < phase.inputByteRange.endByte) {
          throw new AgentMuxError(
            'CtxMux Input cursor precedes the persisted prompt phase receipt.',
            'AGENT_PROMPT_SUBMISSION_STATE_INVALID'
          )
        }
        return
      }
      // Rendering/receipt waits can outlive the original admission. A new request owns
      // subsequent input; only an already-applied phase may recover its exact receipt.
      if (acceptedInputBytes === null || acceptedInputBytes < phase.inputByteRange.endByte) {
        assertInteraction(currentSession)
      }
      let receiptClaim = currentSession
      acceptedInputBytes = await this.applyInputPhase(session, submissionId, phase, data, acceptedInputBytes, async chunk => {
          const range = chunk.inputByteRange
          receiptClaim = await saveReceipt(receiptClaim, stored => {
            const state = stored.terminalPromptSubmission
            if (!state) throw new AgentMuxError('The original prompt chunk claim disappeared.', 'AGENT_PROMPT_SUBMISSION_STATE_INVALID')
            assertSubmission(state)
            const savedPhase = phaseName === 'interrupt' ? state.prepare?.interrupt : state[phaseName]
            const saved = savedPhase?.chunks?.find(item => item.operationId === chunk.operationId)
            if (!saved || saved.inputByteRange.startByte !== range.startByte || saved.inputByteRange.endByte !== range.endByte) {
              throw new AgentMuxError('The original prompt chunk claim changed.', 'AGENT_PROMPT_OPERATION_CONFLICT')
            }
            const updated = { ...savedPhase!, chunks: savedPhase!.chunks!.map(item => item.operationId === chunk.operationId ? { ...item, acknowledged: true } : item) }
            return { ...stored, terminalPromptSubmission: phaseName === 'interrupt'
              ? { ...state, prepare: { ...state.prepare!, interrupt: updated } } : { ...state, [phaseName]: updated },
              updatedAt: Math.max(stored.updatedAt, Date.now()) }
          })
      }, phaseName, beforeInput, diagnostic)
      if (phaseName === 'interrupt') {
        await saveReceipt(receiptClaim, stored => {
          const state = stored.terminalPromptSubmission
          if (!state?.prepare?.interrupt) throw new AgentMuxError('The original preparation phase disappeared.', 'AGENT_PROMPT_SUBMISSION_STATE_INVALID')
          assertSubmission(state)
          return { ...stored, terminalPromptSubmission: { ...state, prepare: { ...state.prepare,
            interrupt: { ...state.prepare.interrupt, acknowledged: true } } }, updatedAt: Math.max(stored.updatedAt, Date.now()) }
        })
        return
      }
      if (phaseName === 'payload') {
        // 高频受据合并（f-23q8faabh / T-003）：payload 受据不单独整写一次 CAS JSON，随后续
        // submit 受据一次落盘。崩溃窗口内它可从 ctxmux 事实重推——同一 operationId 重放拿到
        // 幂等回执，上面的 appliedByteRange 校验就是恢复路径。
        return
      }
      current = await acknowledgeTerminal(receiptClaim, uncertainTurn)
      submission = current.terminalPromptSubmission
      if (uncertainTurn) {
        await this.publishDeliveryDegrade(session, {
          state: 'unverified',
          mode: 'degraded',
          reason: 'turn-end-unconfirmed',
          submissionId,
          run: { ...session.run },
          observedAt: Date.now()
        })
      }
    }

    if (submission.submit.acknowledged) {
      await applyPhase('submit', plan.submit)
      if (uncertainTurn) {
        await this.publishDeliveryDegrade(session, {
          state: 'unverified',
          mode: 'degraded',
          reason: 'turn-end-unconfirmed',
          submissionId,
          run: { ...session.run },
          observedAt: Date.now()
        })
      }
      return
    }
    if (plan.prepare && submission.prepare &&
        (acceptedInputBytes === null || acceptedInputBytes < submission.payload.inputByteRange.endByte)) {
      const prepared = submission.prepare
      try {
        const readSource = async () => {
          const observed = await refreshSession(session.agentSessionId, session.run)
          const evidence = await provider.readPromptExecutionEvidence?.({ ...nativeContext,
            ...(observed.nativeHandle ? { nativeHandle: observed.nativeHandle } : {}) })
          if (!evidence || !prepared.nativeSourceId || evidence.sourceId !== prepared.nativeSourceId ||
              evidence.terminalComposer !== 'empty' || evidence.nativeTurnId !== prepared.nativeTurnId) {
            throw new AgentMuxError('The original native source, turn or empty composer is unconfirmed.', 'AGENT_PROMPT_IMMEDIATE_CONTEXT_UNCONFIRMED')
          }
          return evidence
        }
        // A saved phase can join its original Runtime receipt even after that turn ended.
        // A new interrupt requires a current, exact native working-turn observation.
        if (prepared.interrupt) {
          if (!prepared.interrupt.acknowledged && (acceptedInputBytes === null || acceptedInputBytes < prepared.interrupt.inputByteRange.endByte)) {
            const before = await readSource()
            if (before.state !== 'working' || before.id !== prepared.previousReceiptId) throw new AgentMuxError(
              'The original native turn no longer confirms this interrupt.', 'AGENT_PROMPT_IMMEDIATE_CONTEXT_UNCONFIRMED')
          }
          await applyPhase('interrupt', plan.prepare.interrupt)
        }
        let barrierReceiptId: string | undefined
        const deadline = Date.now() + TERMINAL_PROMPT_RENDER_TIMEOUT_MS
        for (;;) {
          renderSignal?.throwIfAborted()
          const evidence = await readSource()
          if (prepared.context === 'idle') {
            if (evidence.state === 'working' || evidence.id !== prepared.previousReceiptId) throw new AgentMuxError(
              'The original native idle boundary changed.', 'AGENT_PROMPT_IMMEDIATE_CONTEXT_UNCONFIRMED')
            break
          }
          if (evidence.state === 'ended' && evidence.endReason === 'interrupted' && evidence.id !== prepared.previousReceiptId) {
            barrierReceiptId = evidence.id; break
          }
          if (Date.now() >= deadline) throw new AgentMuxError('The exact native turn interruption is unconfirmed.', 'AGENT_PROMPT_IMMEDIATE_CONTEXT_UNCONFIRMED')
          await new Promise(resolve => setTimeout(resolve, 50))
        }
        const observedRun = await observeInput(diagnostic, 'current-run', () => this.deps.kernel.status(session.run.runId))
        this.deps.assertAgentRun(session, observedRun)
        const readyThroughByte = observedRun.latestOutputBytes
        await updateSession(session.agentSessionId, session.run, stored => {
          const state = stored.terminalPromptSubmission
          if (!state?.prepare) throw new AgentMuxError('The original preparation phase disappeared.', 'AGENT_PROMPT_SUBMISSION_STATE_INVALID')
          assertSubmission(state)
          return { ...stored, terminalPromptSubmission: { ...state, outputCursorBytes: readyThroughByte,
            prepare: { ...state.prepare, readyThroughByte, ...(barrierReceiptId ? { barrierReceiptId } : {}) } },
            updatedAt: Math.max(stored.updatedAt, Date.now()) }
        })
      } catch (error) {
        await this.publishDeliveryDegrade(session, { state: 'unverified', mode: 'degraded',
          reason: 'immediate-context-unconfirmed', submissionId, run: { ...session.run }, observedAt: Date.now() })
        throw new AgentMuxError('Native immediate preparation is unconfirmed. The original message and Run are kept; do not resend it as ordinary input. The terminal remains available.',
          'AGENT_PROMPT_IMMEDIATE_CONTEXT_UNCONFIRMED', promptFailureCauseDetail(error), error instanceof AgentMuxError ? error.controlFailure : undefined)
      }
    }
    await applyPhase('payload', plan.payload)
    submission = this.deps.requireAgentSession(session.agentSessionId).terminalPromptSubmission
    if (!submission) {
      throw new AgentMuxError(
        'Agent prompt submission claim disappeared.',
        'AGENT_PROMPT_SUBMISSION_STATE_INVALID'
      )
    }
    if (
      !submission.submit.acknowledged &&
      acceptedInputBytes !== null &&
      acceptedInputBytes >= submission.submit.inputByteRange.endByte
    ) {
      await applyPhase('submit', plan.submit)
      return
    }
    if (plan.kind === 'payload-then-submit') {
      await this.confirmPayloadConsumption(session, submissionId, submission, plan, nativeContext, renderSignal)
    } else if (!currentTerminal) await this.confirmRenderOrDegrade(session, submissionId, submission, plan.renderedText, renderSignal, diagnostic)
    if (uncertainTurn) await this.publishDeliveryDegrade(session, {
      state: 'unverified', mode: 'degraded', reason: 'turn-end-unconfirmed',
      submissionId, run: { ...session.run }, observedAt: Date.now()
    })
    await applyPhase('submit', plan.submit)
  }

  private async applyInputPhase(
    session: AgentMuxAgentSession,
    submissionId: string,
    phase: AgentTerminalInputPhaseState,
    data: string,
    acceptedInputBytes: number,
    acknowledgeChunk: (chunk: AgentTerminalInputChunkState) => Promise<void>,
    phaseName?: 'interrupt' | 'payload' | 'submit',
    beforeInput?: () => Promise<void>,
    diagnostic?: InputPerformanceHandle
  ): Promise<number> {
    const bytes = phase.chunks ? Buffer.from(data) : undefined
    for (const chunk of phase.chunks ?? [phase]) {
      const range = chunk.inputByteRange
      if (phase.chunks && chunk.operationId !== terminalPromptChunkIdentity(phase.operationId, range.startByte, range.endByte)) {
        throw new AgentMuxError('The original prompt chunk identity changed.', 'AGENT_PROMPT_OPERATION_CONFLICT')
      }
      if (chunk.acknowledged) {
        if (acceptedInputBytes < range.endByte) throw new AgentMuxError(
          'CtxMux Input cursor precedes the persisted prompt chunk receipt.', 'AGENT_PROMPT_SUBMISSION_STATE_INVALID')
        continue
      }
      const current = this.deps.requireAgentSession(session.agentSessionId)
      const accepted = await this.applyInput(session, submissionId, {
        ownerInstanceId: current.promptCompletionAdmission!.intent!.ownerInstanceId,
        operationId: chunk.operationId, expectedByte: range.startByte,
        // Preserve a UTF-8 continuation byte at a chunk edge; never re-encode slices.
        data: bytes ? bytes.subarray(range.startByte - phase.inputByteRange.startByte, range.endByte - phase.inputByteRange.startByte) : data
      }, phaseName, beforeInput, diagnostic).catch((error: unknown) => {
        const admission = current.promptCompletionAdmission
        const prefix = admission?.transport !== 'native' && admission?.transport !== 'launch' && admission ? range.startByte - admission.startByte : 0
        if (!phase.chunks || prefix <= 0 || !(error instanceof AgentMuxError) || error.controlFailure?.disposition !== 'not_applied') throw error
        // That receipt refuses only the next chunk, never the already applied
        // logical-input prefix. Keep the original command facts in its cause.
        const partial = new AgentMuxError('The next input chunk was not applied; the original accepted prefix and exact remaining chunk are retained.',
          'AGENT_PROMPT_INPUT_UNCONFIRMED', 'unknown', { disposition: 'unknown', confirmedInputBytes: prefix },
          error.logId, error.creationFailure, error.storageFailure)
        Object.defineProperty(partial, 'cause', { value: error, configurable: true })
        throw partial
      })
      if (accepted.appliedByteRange.startByte !== range.startByte || accepted.appliedByteRange.endByte !== range.endByte ||
          accepted.run.acceptedInputBytes === null || accepted.run.acceptedInputBytes < range.endByte) {
        throw new AgentMuxError('CtxMux prompt phase receipt does not match the persisted Input claim.', 'AGENT_PROMPT_SUBMISSION_RECEIPT_MISMATCH')
      }
      acceptedInputBytes = accepted.run.acceptedInputBytes
      // Lost ACK / persistence failure rejoins the same frozen chunk. No next
      // chunk is dispatched until the confirmed prefix is durably acknowledged.
      if (phase.chunks) await acknowledgeChunk(chunk)
    }
    return acceptedInputBytes
  }

  private async applyInput(
    session: AgentMuxAgentSession,
    submissionId: string,
    operation: Parameters<CtxmuxRunAdapter['input']>[1],
    phaseName?: 'refresh' | 'interrupt' | 'payload' | 'submit',
    beforeInput?: () => Promise<void>,
    diagnostic?: InputPerformanceHandle
  ): ReturnType<CtxmuxRunAdapter['input']> {
    const admission = this.deps.requireAgentSession(session.agentSessionId).promptCompletionAdmission
    if (admission?.submissionId === submissionId && admission.operationId === operation.operationId && admission.notApplied) {
      // Only partial-plan retries reach here; the serializer keeps a whole-input refusal final.
      // Clear the partial phase's old disposition durably before Native receives its recovery.
      await this.deps.updateExactAgentSession(session.agentSessionId, session.run, current => {
        if (current.promptCompletionAdmission?.submissionId !== submissionId) {
          throw new AgentMuxError('Prompt admission changed before retry.', 'STALE_AGENT_SESSION')
        }
        return { ...current, promptCompletionAdmission: { ...current.promptCompletionAdmission, notApplied: false },
          updatedAt: Math.max(current.updatedAt, Date.now()) }
      })
    }
    if (beforeInput) await beforeInput()
    try {
      return await observeInput(diagnostic, 'native-input', () => this.deps.kernel.input(session.run.runId, operation))
    } catch (error) {
      try {
        const notApplied = error instanceof AgentMuxError && error.detail === 'not_applied' &&
          operation.ownerInstanceId === this.deps.kernel.identity().daemonInstanceId
        if (notApplied) {
          await this.deps.updateExactAgentSession(session.agentSessionId, session.run, current => {
            const admission = current.promptCompletionAdmission
            if (admission?.submissionId !== submissionId) return current
            const submission = current.terminalPromptSubmission
            const phase = phaseName === 'interrupt' ? submission?.prepare?.interrupt
              : phaseName === 'payload' || phaseName === 'submit' ? submission?.[phaseName] : undefined
            if ((phase?.chunks ?? admission.chunks)?.some(chunk => chunk.operationId === operation.operationId)) {
              const effect = [submission?.prepare?.interrupt, submission?.payload, submission?.submit]
                .some(part => part?.acknowledged || part?.chunks?.some(chunk => chunk.acknowledged)) ||
                admission.acknowledged || admission.chunks?.some(chunk => chunk.acknowledged)
              // The refusal concerns this chunk. An accepted prefix remains applied.
              if (operation.expectedByte !== admission.startByte || effect) return current
              return { ...current, promptCompletionAdmission: { ...admission, notApplied: true },
                updatedAt: Math.max(current.updatedAt, Date.now()) }
            }
            if (phaseName === 'refresh' && admission.frameRefresh?.operationId === operation.operationId) {
              return { ...current, promptCompletionAdmission: { ...admission, notApplied: true,
                frameRefresh: { ...admission.frameRefresh, notApplied: true } }, updatedAt: Math.max(current.updatedAt, Date.now()) }
            }
            if (phaseName === 'submit' && error instanceof AgentMuxError && error.code === 'CTXMUX_input_cursor_mismatch' &&
              submission?.submissionId === submissionId && submission.submit.operationId === operation.operationId &&
              submission.submit.inputByteRange.startByte === operation.expectedByte) {
              // Reaching submit requires the original payload's ACK. Persist its receipt
              // together with the terminal rejection, without calling the whole prompt unapplied.
              return { ...current, terminalPromptSubmission: { ...submission,
                payload: { ...submission.payload, acknowledged: true },
                submit: { ...submission.submit, notApplied: true } }, updatedAt: Math.max(current.updatedAt, Date.now()) }
            }
            if (phaseName === 'interrupt' && submission?.prepare?.interrupt?.operationId === operation.operationId) {
              return { ...current, promptCompletionAdmission: { ...admission, notApplied: true },
                terminalPromptSubmission: { ...submission, prepare: { ...submission.prepare,
                  interrupt: { ...submission.prepare.interrupt, notApplied: true } } }, updatedAt: Math.max(current.updatedAt, Date.now()) }
            }
            if (admission.operationId !== operation.operationId) return current
            return { ...current, promptCompletionAdmission: { ...admission, notApplied: true },
              updatedAt: Math.max(current.updatedAt, Date.now()) }
          })
          const saved = this.deps.requireAgentSession(session.agentSessionId)
          if (saved.promptCompletionAdmission?.submissionId === submissionId && !saved.promptCompletionAdmission.notApplied &&
              (saved.promptCompletionAdmission.chunks?.some(chunk => chunk.operationId === operation.operationId) ||
                [saved.terminalPromptSubmission?.prepare?.interrupt, saved.terminalPromptSubmission?.payload, saved.terminalPromptSubmission?.submit]
                  .some(phase => phase?.chunks?.some(chunk => chunk.operationId === operation.operationId)))) {
            await this.publishDeliveryDegrade(session, { state: 'unverified', mode: 'degraded',
              reason: 'input-unconfirmed', submissionId, run: { ...session.run }, observedAt: Date.now() })
          }
        } else {
          await this.publishDeliveryDegrade(session, { state: 'unverified', mode: 'degraded',
            reason: 'input-unconfirmed', submissionId, run: { ...session.run }, observedAt: Date.now() })
        }
      } catch (noticeError) {
        this.deps.publisher.publish({ type: 'agent-error', agentSessionId: session.agentSessionId,
          code: 'AGENT_PROMPT_NOTICE_UNCONFIRMED', message: noticeError instanceof Error ? noticeError.message : String(noticeError),
          evidence: { source: 'user', run: { ...session.run }, observedAt: Date.now() } })
      }
      throw error
    }
  }

  /**
   * 渲染验证的降级包装（原则 11 第 2 类）。走到这里时 payload 的 CtxMux 受据已经确认，Run 的
   * 输入通道是好的；replay 被截断（OUTPUT_GAP）、渲染确认超时，或观察被**换掉**
   * （AGENT_PROMPT_READINESS_CANCELLED——resize / 掉线重挂会 discard 屏幕证据，把这条停着的
   * 等待就地取消）都只说明**我们的证据链**没走通。这三类绝不阻断 `\r`：先向 daemon 要权威 Run
   * 状态确认 Agent 还活着，然后放行提交，同时把「本次交付未经完整屏幕确认」持久成服务窗事实并
   * 广播——绝不静默。第三类此前会被原样抛给用户（#663），于是用户看到一条内部错误码，而 payload
   * 已经躺在 composer 里，占用没解除、重发又会撞 BUSY。
   *
   * 仍然 fail-closed 的两类：Run 已退出或消失（第 1 类，阻断是诚实的——那道
   * `run.state.type !== 'running'` 是承重的，删掉它 exited 与 unknown 两条用例当场红），以及
   * gap / 超时 / 观察替换之外的任何错误（状态冲突、受据不匹配——那是数据损坏，不是慢证据）。
   */
  private async confirmRenderOrDegrade(
    session: AgentMuxAgentSession,
    submissionId: string,
    submission: NonNullable<AgentMuxAgentSession['terminalPromptSubmission']>,
    renderedText: string,
    signal?: AbortSignal,
    diagnostic?: InputPerformanceHandle
  ): Promise<void> {
    try {
      await observeInput(diagnostic, 'render-observation', () => this.waitForRender(session, submission, renderedText, signal))
    } catch (error) {
      if (!(error instanceof AgentMuxError)) throw error
      let reason: AgentTerminalPromptDeliveryState['reason']
      switch (error.code) {
        case 'OUTPUT_GAP':
          reason = 'screen-evidence-gap'
          break
        case 'AGENT_PROMPT_RENDER_TIMEOUT':
          reason = 'prompt-render-timeout'
          break
        case 'AGENT_PROMPT_READINESS_CANCELLED':
        case 'TERMINAL_SIZE_UNKNOWN':
        case 'TERMINAL_WIDTH_UNAVAILABLE':
        case 'TERMINAL_GEOMETRY_CHANGED':
        case 'TERMINAL_HISTORY_POLICY_UNAVAILABLE':
          reason = 'screen-evidence-replaced'
          break
        default:
          throw error
      }
      // 判据是「Agent 还能干活吗」，不是「我们的检查过了吗」。观察开始时的 Run 状态可能已经
      // 过期，向 daemon 要权威状态；Run 真没了就让原始验证错误照常阻断。
      let run: CtxmuxAdapterRun
      try {
        run = await observeInput(diagnostic, 'cancel-recovery-status', () => this.deps.kernel.status(session.run.runId))
      } catch (statusError) {
        if (statusError instanceof AgentMuxError && statusError.code === 'CTXMUX_run_not_found') throw error
        throw statusError
      }
      this.deps.assertAgentRun(session, run)
      if (run.state.type !== 'running') throw error
      await observeInput(diagnostic, 'delivery-notice', () => this.publishDeliveryDegrade(session, {
        state: 'unverified',
        mode: 'degraded',
        reason,
        submissionId,
        run: { ...session.run },
        observedAt: Date.now()
      }))
      return
    }
    // Render success restores screen evidence; it cannot confirm the previous native turn.
    const delivery = this.deps.requireAgentSession(session.agentSessionId).terminalPromptDelivery
    if (delivery?.reason === 'turn-end-unconfirmed' && delivery.submissionId === submissionId) return
    await observeInput(diagnostic, 'delivery-notice', () => this.clearDelivery(session, submissionId))
  }

  private async publishDeliveryDegrade(
    session: AgentMuxAgentSession,
    degraded: AgentTerminalPromptDeliveryState
  ): Promise<void> {
    let next: AgentMuxStoredAgentSession
    try {
      next = await this.deps.updateExactAgentSession(
        session.agentSessionId,
        session.run,
        (current) => ({
          ...current,
          terminalPromptDelivery: structuredClone(degraded),
          updatedAt: Math.max(current.updatedAt, degraded.observedAt)
        })
      )
    } catch (persistError) {
      // Store 是观测面，不是输入通道：告示写不进去不许反过来挡住已受据的提交，否则第 2 类
      // 降级又被我们自己的持久化流程变回了阻断。诊断事件刻意不带 agentSessionId——Agent 是
      // 健康的，不能被渲染层涂成失败；相邻的 agent-session 事件才是有作用域的服务窗告示。
      const canonical = this.deps.requireAgentSession(session.agentSessionId)
      if (!sameRun(canonical.run, session.run)) throw persistError
      this.deps.publisher.publish({
        type: 'agent-error',
        code: 'AGENT_PROMPT_DELIVERY_PERSIST_FAILED',
        message: `Prompt delivery degradation could not be persisted; continuing with an in-memory notice. ${
          persistError instanceof Error ? persistError.message : String(persistError)
        }`,
        evidence: {
          source: 'user',
          observedAt: degraded.observedAt,
          run: { ...session.run }
        }
      })
      next = {
        ...structuredClone(canonical),
        terminalPromptDelivery: structuredClone(degraded)
      }
    }
    this.deps.publisher.publish({ type: 'agent-session', session: cloneSession(next) })
  }

  private async clearDelivery(session: AgentMuxAgentSession, submissionId: string): Promise<void> {
    if (!this.deps.requireAgentSession(session.agentSessionId).terminalPromptDelivery) return
    const next = await this.deps.updateExactAgentSession(
      session.agentSessionId,
      session.run,
      (current) => {
        if (current.terminalPromptDelivery?.submissionId !== submissionId) return current
        if (current.terminalPromptDelivery?.reason === 'turn-end-unconfirmed') return current
        const cleared = { ...current }
        delete cleared.terminalPromptDelivery
        return { ...cleared, updatedAt: Math.max(cleared.updatedAt, Date.now()) }
      }
    )
    this.deps.publisher.publish({ type: 'agent-session', session: cloneSession(next) })
  }

  /** The original native body receipt, followed by its declared input-protocol interval. */
  private async confirmPayloadConsumption(session: AgentMuxAgentSession, submissionId: string,
    submission: NonNullable<AgentMuxAgentSession['terminalPromptSubmission']>,
    plan: Extract<AgentPromptInputPlan, { kind: 'payload-then-submit' }>,
    context: AgentProviderPromptExecutionContext, signal?: AbortSignal): Promise<void> {
    const contribution = this.deps.providers.get(session.providerId).promptPayloadConsumption!
    let original: import('./types.js').AgentPromptPayloadConsumption = structuredClone(submission.payloadConsumption!)
    const deadline = Date.now() + TERMINAL_PROMPT_RENDER_TIMEOUT_MS
    try {
      if (!submission.payloadConsumption) throw new AgentMuxError('The original native payload baseline is missing.', 'AGENT_PROMPT_OPERATION_CONFLICT')
      for (;;) {
        signal?.throwIfAborted()
        const current = this.deps.requireAgentSession(session.agentSessionId)
        if (!sameRun(current.run, session.run) || current.terminalPromptSubmission?.submissionId !== submissionId ||
            !isDeepStrictEqual(current.terminalPromptSubmission.payloadConsumption, submission.payloadConsumption)) {
          throw new AgentMuxError('The original native payload claim changed.', 'AGENT_PROMPT_OPERATION_CONFLICT')
        }
        const observed = await contribution.read({ ...context, ...(signal ? { signal } : {}) }, original, plan.payloadText)
        if (observed && (!original.receipt || observed.receiptId === original.receipt.id)) {
          const baseline = original
          const receipt: { id: string; observedAt: number } = original.receipt ?? { id: observed.receiptId, observedAt: Date.now() }
          if (!original.receipt) {
            await this.deps.updateExactAgentSession(session.agentSessionId, session.run, stored => {
              const state = stored.terminalPromptSubmission
              if (state?.submissionId !== submissionId || !isDeepStrictEqual(state.payloadConsumption, original)) {
                throw new AgentMuxError('The original native payload claim changed.', 'AGENT_PROMPT_OPERATION_CONFLICT')
              }
              return { ...stored, terminalPromptSubmission: { ...state, payload: { ...state.payload, acknowledged: true },
                payloadConsumption: { ...baseline, receipt } }, updatedAt: Math.max(stored.updatedAt, receipt.observedAt) }
            })
            submission = this.deps.requireAgentSession(session.agentSessionId).terminalPromptSubmission!
            original = { ...baseline, receipt }
          }
          const remaining = receipt.observedAt + plan.minimumSubmitDelayMs - Date.now()
          if (remaining <= 0) return
          await observePromptInput(signal ?? new AbortController().signal, () => new Promise(resolve => setTimeout(resolve, remaining)))
          continue // Recheck the same exact native receipt after the protocol interval.
        }
        if (Date.now() >= deadline) throw new AgentMuxError('Native payload consumption remains unconfirmed.', 'AGENT_PROMPT_PAYLOAD_CONSUMPTION_UNCONFIRMED')
        await observePromptInput(signal ?? new AbortController().signal, () => new Promise(resolve => setTimeout(resolve, 25)))
      }
    } catch (error) {
      // Reaching this observation proves the original payload Runtime ACK. Keep
      // that applied prefix even when the independent native observation fails.
      await this.deps.updateExactAgentSession(session.agentSessionId, session.run, stored => {
        const state = stored.terminalPromptSubmission
        if (state?.submissionId !== submissionId) return stored
        return { ...stored, terminalPromptSubmission: { ...state, payload: { ...state.payload, acknowledged: true } }, updatedAt: Math.max(stored.updatedAt, Date.now()) }
      })
      await this.publishDeliveryDegrade(session, { state: 'unverified', mode: 'degraded', reason: 'input-unconfirmed',
        submissionId, run: { ...session.run }, observedAt: Date.now() })
      throw new AgentMuxError('The original payload and submission are kept. Native body consumption is unconfirmed; inspect the original input before continuing. The terminal remains available.',
        'AGENT_PROMPT_PAYLOAD_CONSUMPTION_UNCONFIRMED', promptFailureCauseDetail(error), { disposition: 'unknown', confirmedInputBytes: submission.payload.inputByteRange.endByte - submission.payload.inputByteRange.startByte })
    }
  }

  private async waitForRender(
    session: AgentMuxAgentSession,
    submission: NonNullable<AgentMuxAgentSession['terminalPromptSubmission']>,
    content: string,
    signal?: AbortSignal
  ): Promise<void> {
    const matcher = this.deps.providers.get(session.providerId).terminalPromptRender
    if (!matcher) {
      throw new AgentMuxError(
        'Provider omitted its terminal prompt render matcher.',
        'INVALID_AGENT_PROVIDER'
      )
    }
    let hardLineBreaks = 0
    for (let offset = content.indexOf('\n'); offset !== -1; offset = content.indexOf('\n', offset + 1)) {
      hardLineBreaks += 1
    }
    const deadline = Date.now() + TERMINAL_PROMPT_RENDER_TIMEOUT_MS
    for (;;) {
      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        throw new AgentMuxError(
          'Timed out waiting for the Agent prompt to render.',
          'AGENT_PROMPT_RENDER_TIMEOUT'
        )
      }
      try {
        await this.deps.screenEvidence.wait(
          session,
          submission.outputCursorBytes,
          true,
          (screen) => screen.composerText(matcher.activeComposer, hardLineBreaks) === content,
          {
            timeoutMs: remaining,
            timeoutMessage: 'Timed out waiting for the Agent prompt to render.',
            terminalMessage: 'Agent Run exited before the prompt was rendered.',
            ...(signal ? { signal } : {})
          }
        )
        return
      } catch (error) {
        if (!(error instanceof AgentMuxError) || error.code !== 'TERMINAL_GEOMETRY_CHANGED') throw error
      }
    }
  }

  observeReadiness(
    session: AgentMuxAgentSession,
    readiness: AgentTerminalPromptReadinessState
  ): void {
    const matcher = this.deps.providers.get(session.providerId).terminalPromptRender
    if (!matcher || readiness.outputCursorBytes === undefined || readiness.consumedBySubmissionId !== undefined ||
        readiness.readyThroughByte !== undefined) return
    this.readinessCancels.get(session.agentSessionId)?.()
    const controller = new AbortController()
    const cancel = (): void => {
      if (this.readinessCancels.get(session.agentSessionId) === cancel) {
        this.readinessCancels.delete(session.agentSessionId)
      }
      controller.abort()
    }
    this.readinessCancels.set(session.agentSessionId, cancel)
    const persistReady = async (readyThroughByte: number): Promise<void> => {
      try {
        const markReady = (current: AgentMuxStoredAgentSession): AgentMuxStoredAgentSession => {
          const currentReadiness = current.terminalPromptReadiness
          if (current.inputEpoch !== session.inputEpoch || !currentReadiness ||
              !isDeepStrictEqual(currentReadiness, readiness)) {
            throw new AgentMuxError(
              'Prompt readiness epoch changed before readiness was persisted.',
              'AGENT_PROMPT_READINESS_CONFLICT',
              promptReadinessDetail({
                expectedRunId: session.run.runId,
                expectedReadinessId: readiness.id,
                currentReadinessId: currentReadiness?.id ?? 'none',
                reason: 'readiness-epoch-replaced'
              })
            )
          }
          return {
            ...current,
            terminalPromptReadiness: { ...currentReadiness, readyThroughByte },
            updatedAt: Math.max(current.updatedAt, Date.now())
          }
        }
        if (controller.signal.aborted) return
        const next = await this.deps.registry.update(session.agentSessionId, session.run, markReady,
          controller.signal, undefined, undefined, 'terminal-readiness')
        this.deps.publisher.publish({ type: 'agent-session', session: cloneSession(next) })
      } catch (error) {
        if (controller.signal.aborted && error === controller.signal.reason) return
        this.deps.publisher.publish({
          type: 'agent-error',
          agentSessionId: session.agentSessionId,
          code: error instanceof AgentMuxError ? error.code : 'AGENT_PROMPT_READINESS_FAILED',
          message: error instanceof Error ? error.message : String(error),
          evidence: {
            source: 'terminal-output',
            observedAt: Date.now(),
            run: { ...session.run }
          }
        })
      } finally {
        if (this.readinessCancels.get(session.agentSessionId) === cancel) {
          this.readinessCancels.delete(session.agentSessionId)
        }
      }
    }
    void this.deps.screenEvidence.wait(
      session,
      readiness.outputCursorBytes,
      readiness.source === 'initial-composer',
      (screen) => screen.composerText(matcher.activeComposer) === '',
      {
        // `timeoutMessage` 只有在**同时**传了 `timeoutMs` 时才会被用到：`wait()` 里那个定时器是
        // `if (options.timeoutMs !== undefined)` 才 arm 的。此前这里只给了措辞、没给预算，于是那句
        // 文案是死的、这条等待没有任何上界（#628）。两者必须成对出现。
        timeoutMs: TERMINAL_COMPOSER_READY_TIMEOUT_MS,
        timeoutMessage: 'Timed out waiting for an empty Agent composer.',
        terminalMessage: 'Agent Run exited before its composer became ready.',
        signal: controller.signal,
        ...(readiness.source === 'initial-composer'
          ? { requireFrameAfterBoundary: true }
          : {})
      }
    ).then(persistReady).catch((error) => {
      if (error instanceof AgentMuxError && error.code === 'AGENT_PROMPT_READINESS_CANCELLED') return
      if (this.readinessCancels.get(session.agentSessionId) === cancel) {
        this.readinessCancels.delete(session.agentSessionId)
      }
      if (error instanceof AgentMuxError && error.code === 'TERMINAL_GEOMETRY_CHANGED') {
        try {
          const current = this.deps.requireAgentSession(session.agentSessionId)
          const currentReadiness = current.terminalPromptReadiness
          if (
            sameRun(current.run, session.run) &&
            currentReadiness &&
            currentReadiness.readyThroughByte === undefined
          ) {
            this.observeReadiness(current, currentReadiness)
          }
        } catch {
          // Session left while geometry changed; there is nothing to re-arm.
        }
        return
      }
      this.deps.publisher.publish({
        type: 'agent-error',
        agentSessionId: session.agentSessionId,
        code: error instanceof AgentMuxError ? error.code : 'AGENT_PROMPT_READINESS_FAILED',
        message: error instanceof Error ? error.message : String(error),
        evidence: {
          source: 'terminal-output',
          observedAt: Date.now(),
          run: { ...session.run }
        }
      })
    })
  }
}
