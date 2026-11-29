import { rpcRecord } from './rpc-data.js'
import { AgentMuxError } from './errors.js'
import { agentPromptNotApplied, agentPromptInputId, agentPromptLogicalInputId, validateAgentPromptInputKey, type AgentPromptInputKey } from './agent-prompt-condition.js'
import type { AgentNativeBinding, AgentNativeSessionHandle, AgentOperationDevice, AgentMessageChannel, AgentPromptSubmissionRecord } from './types.js'

/** In-process Host context, never a wire argument or a persisted grant. */
export type AgentInputCallContext = Readonly<{
  /** Verified explicit selection by the original Goal owner for this permission response. */
  goalApproval?: import('./goal-approval.js').GoalApprovalAuthority
  /** The validated original Focus scope of an exact-condition public input. */
  focusTask?: import('./focus-control.js').AgentMuxFocusTaskReference
  /** Trusted Host capture attribution, never accepted from public business arguments. */
  inputContextSource?: import('./browser-input-context.js').BrowserInputContextSource
  captureReader?: import('./agent-input-context-capture.js').AgentInputContextCaptureReader
  /** Ends semantic intake until Core accepts its waiting owner, or raw observation before native dispatch. */
  requestSignal?: AbortSignal
  /** Trusted Host author owner; identity is attribution, while this callback checks current authority. */
  externalAuthor?: { identity: import('./external-author.js').AgentExternalMessageAuthor; assertCurrent(intent: import('./external-author.js').AgentExternalInputIntent): void | Promise<void> }
  externalAction?: { identity: import('./external-author.js').AgentExternalInteractionAuthor; assertCurrent(intent: import("./client-contract.js").AgentMuxAgentInteractionInput): void | Promise<void> }
  externalQuestion?: { identity: import('./external-author.js').AgentExternalInteractionAuthor; assertCurrent(intent: import("./client-contract.js").AgentMuxSessionQuestionReplyInput): void | Promise<void> }
  /** Restricts the original action using its current author owner; cannot mint authority. */
  assertCurrent?(): void | Promise<void>
  /** The original Thread scheduler authorizes this exact still-unhanded input on a proven semantic successor Run. */
  scheduledThreadContinuation?: true
  /** Accepted-input owner only: retain the exact live invocation's restrict-only author checks.
   * This function and its release handle never cross the wire or enter the journal. */
  retainAcceptedInputAuthority?(key: AgentPromptInputKey): Promise<{ assertCurrent(): Promise<void>; release(): void }>
  /** Host adapter only. Receives the original confirmed append without a second journal transaction. */
  onMessageReceipt?(receipt: import('./agent-global-message-queue.js').AgentMuxMessageReceipt): void
  /** Automatic producers may forbid steering; this restriction grants no input authority. */
  nativeIdleOnly?: true
  /** Recheck the original continuation in the input owner's final exact Session decision. */
  recoveryInput?: {
    initialIdle?: { sourceId: string; id: string }
    assertSession(session: import('./types.js').AgentMuxStoredAgentSession): void
  }
  /** Exact Core reservation created by the Inbox owner for this original future input. */
  futureReminderNoticeId?: string
  /** An explicitly prioritized background message, ordered before unclaimed background inputs only. */
  backgroundPriority?: true
}>

/** Original Host restriction for raw bytes, valid only before native dispatch.
 * A lost reply after dispatch never cancels or replays the original operation. */
export type AgentRawInputCallContext = Pick<AgentInputCallContext, 'requestSignal' | 'assertCurrent'> & {
  /** Completed preparation on this Host, before admission. Never supplied on the wire. */
  runtimePreparationMs?: number
}

/** Original input identity, waiting generation and stop action are distinct. */
export type AgentInputWaitRef = { key: AgentPromptInputKey; waitGeneration: number }
export type AgentInputSelector = { key: AgentPromptInputKey; inspectNativeAdoption?: true } | { kind: 'message-control'; originalControlOperationId: string }
export type AgentInputWaitReason =
  | { phase: 'runtime'; reason: 'runtime-unavailable'; wake: 'runtime-restored'; failure?: import('./delivery-attempt.js').DeliveryFailure }
  | { phase: 'session'; reason: 'session-resume-needed'; wake: 'session-restored'; failure?: import('./delivery-attempt.js').DeliveryFailure }
  /** The Run's Provider has not reported its native conversation start yet; its first-start prompts are still on screen. */
  | { phase: 'session'; reason: 'native-session-starting'; wake: 'session-restored'; failure?: never; initialization?: import('./agent-initialization.js').AgentInputInitializationObservation }
  | { phase: 'authorization'; reason: 'author-authorization-needed'; wake: 'explicit-rejoin'; failure?: import('./delivery-attempt.js').DeliveryFailure }
  | { phase: 'observer'; reason: 'observer-stopped'; wake: 'explicit-rejoin'; failure: import('./delivery-attempt.js').DeliveryFailure; observation?: { phase: string } }
  | { phase: 'native-environment'; reason: 'original-environment-unconfirmed' | 'original-target-changed'; wake: 'explicit-rejoin';
      mechanism?: 'unconfirmed' | 'unavailable'; observation?: { phase: string; failure: import('./delivery-attempt.js').DeliveryFailure } }
  | { phase: 'input-environment'; reason: 'original-input-unconfirmed' | 'original-target-changed'; wake: 'explicit-rejoin'; failure: import('./delivery-attempt.js').DeliveryFailure; observation?: { phase: string } }
  | { phase: 'service'; reason: 'observation-failed'; wake: 'explicit-rejoin' | 'session-restored'; failure: import('./delivery-attempt.js').DeliveryFailure; observation?: { phase: string }; initialization?: import('./agent-initialization.js').AgentInputInitializationObservation }

/** Provider/executor identify the original target; Native locators are retained observations, not a terminal input gate. */
export type AgentInputSavedEnvironment = {
  providerId: string
  executorId: string
  nativeHandle?: AgentNativeSessionHandle
  nativeBinding?: Pick<AgentNativeBinding, 'source' | 'run'>
}
export type AgentInputJournalIntent = {
  key: AgentPromptInputKey
  admissionIntent: Exclude<import('./agent-prompt-condition.js').AgentPromptAdmissionIntent, { kind: 'exact-condition' }>
  execution: 'immediate'
  environment: AgentInputSavedEnvironment
  source:
    | { kind: 'prompt'; authorProfile?: import('./author-profile.js').AgentPreparedAuthorProfile; inputImages?: import('./agent-input-resource.js').AgentInputImage[]; prompt: string; agentMuxNote?: string; authorHuman?: boolean; backgroundPriority?: true; sourceChannel?: AgentMessageChannel; sourceDevice?: AgentOperationDevice;
        /** Original Core intake confirmed local human authority without an invocation-local restrictor. */
        recoveryAuthorization?: 'local-human';
        inputContext?: import('./browser-input-context.js').BrowserInputContext; inputContextSource?: import('./browser-input-context.js').BrowserInputContextSource;
        inputContextCaptureProof?: import('./agent-input-context-capture.js').AgentInputContextCaptureProof;
        /** Wire frozen at first intake, before waiting or Provider preparation. */
        promptWire?: string }
    | { kind: 'message'; messageId: string; originalControlOperationId: string;
        /** Original wire, frozen at the first journal save before waiting. */
        promptWire?: string; representation?: import('./agent-message-input.js').AgentMessageInputRepresentation }
}

export function isHumanPromptAdmission(kind: string | undefined): boolean {
  return kind === 'manual-actor' || kind === 'session-conversation'
}

/** Restore only authority retained by original local intake. This restores the
 * waiting observer, not permission to rebind a conversation input to another Run. */
export function isRestorableLocalPromptInput(intent: AgentInputJournalIntent): boolean {
  return intent.source.kind === 'prompt' && intent.source.authorHuman === true &&
    intent.source.recoveryAuthorization === 'local-human' && intent.source.inputContext === undefined &&
    isHumanPromptAdmission(intent.admissionIntent.kind)
}
export type AgentInputDispatchLink = { ref: AgentInputWaitRef; gateId: string; deliveryKey?: AgentPromptInputKey }
/** A confirmed whole-input refusal remains at previousKey; this successor has its own transport identity. */
export type AgentInputRetry = { attemptId: string; previousKey: AgentPromptInputKey; previousGateId: string; previousWaitGeneration: number }
export type AgentInputJournalEntry = { sequence: number; recordedAt: number; intent: AgentInputJournalIntent; control: AgentInputWaitControl }
export type AgentInputWaitControl = {
  ref: AgentInputWaitRef
  state: 'enabled' | 'stopped-before-dispatch' | 'dispatch-authorized'
  at: number
  waiting?: AgentInputWaitReason
  gateId?: string
  /** Original carrier and live-writer boundary, frozen in the same gate transaction. */
  handoff?: import('./agent-input-handoff.js').AgentInputHandoff
  /** Frozen only by the original dispatch gate after confirmed same-Session recovery. */
  deliveryKey?: AgentPromptInputKey
  retry?: AgentInputRetry
}

/** The original journal identity survives an unclaimed input's first delivery to a resumed Run. */
export function agentInputDeliveryKey(value: Pick<AgentInputWaitControl, 'ref' | 'deliveryKey' | 'retry'>): AgentPromptInputKey {
  return value.deliveryKey ?? (value.retry ? { ...value.ref.key, attemptId: value.retry.attemptId } : value.ref.key)
}

/** A delivery binding changes only the executing Run, never the original producer or logical input. */
export function validateAgentInputDeliveryKey(originalValue: AgentPromptInputKey, value: unknown): AgentPromptInputKey {
  const original = validateAgentPromptInputKey(originalValue), key = validateAgentPromptInputKey(value)
  if (original.kind !== key.kind || original.agentSessionId !== key.agentSessionId ||
      agentPromptLogicalInputId(original) !== agentPromptLogicalInputId(key) || original.attemptId !== undefined ||
      original.expectedRun.runId === key.expectedRun.runId && key.attemptId === undefined) throw new AgentMuxError(
    'A resumed input delivery must retain its original Session, producer and logical identity.', 'INVALID_AGENT_INPUT_CONTROL')
  return key
}
export function validateAgentInputRetry(key: AgentPromptInputKey, value: unknown): AgentInputRetry {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(field => !['attemptId', 'previousKey', 'previousGateId', 'previousWaitGeneration'].includes(field))) throw new AgentMuxError('Original input retry is invalid.', 'INVALID_AGENT_INPUT_CONTROL')
  const retry = value as AgentInputRetry, previousKey = validateAgentPromptInputKey(retry.previousKey)
  validateAgentInputDeliveryKey(key, { ...key, attemptId: validateAgentInputControlId(retry.attemptId) })
  if (previousKey.kind !== key.kind || previousKey.agentSessionId !== key.agentSessionId ||
      agentPromptLogicalInputId(previousKey) !== agentPromptLogicalInputId(key) || previousKey.attemptId === retry.attemptId ||
      !Number.isSafeInteger(retry.previousWaitGeneration) || retry.previousWaitGeneration < 1) throw new AgentMuxError('Retry must retain its exact original input predecessor.', 'INVALID_AGENT_INPUT_CONTROL')
  return { ...retry, previousKey, previousGateId: validateAgentInputControlId(retry.previousGateId) }
}
export type AgentInputWaitStopReceipt = {
  ref: AgentInputWaitRef
  cancelOperationId: string
  outcome: 'stopped-before-dispatch' | 'observation-stopped' | 'already-settled' | 'stale-generation'
  at: number
}
/** Admission is a projection of the original Session owner, never journal outcome. */
export type AgentInputNativeAdoption =
  | { state: 'observed'; recordId: string; turnId?: string; refresh?: 'unavailable' }
  | { state: 'unconfirmed' | 'ambiguous' | 'unavailable' }

export function parseAgentInputNativeAdoption(value: unknown): AgentInputNativeAdoption {
  const observed = rpcRecord(value, ['state', 'recordId', 'turnId', 'refresh'], 'CONTROL_PROTOCOL_ERROR')
  const id = (field: unknown) => typeof field === 'string' && field.length > 0 && !/[\0\r\n]/u.test(field)
  if (observed.state === 'observed' && id(observed.recordId) && (observed.turnId === undefined || id(observed.turnId)) &&
      (observed.refresh === undefined || observed.refresh === 'unavailable')) return value as AgentInputNativeAdoption
  if (['unconfirmed', 'ambiguous', 'unavailable'].includes(String(observed.state)) &&
      observed.recordId === undefined && observed.turnId === undefined && observed.refresh === undefined) return value as AgentInputNativeAdoption
  throw new AgentMuxError('The original native adoption observation is invalid.', 'CONTROL_PROTOCOL_ERROR')
}

export type AgentInputSubmissionReceipt = {
  /** Read-only result on the frozen native source, independent of dispatch and delivery status. */
  nativeAdoption?: AgentInputNativeAdoption
  moteObservationId?: string
  key: AgentPromptInputKey
  ref: AgentInputWaitRef
  originalControlOperationId?: string
  /** A read can see the saved record even when the original durability fence cannot complete. */
  persistence: 'confirmed' | 'observed'
  control: AgentInputWaitControl
  admission: AgentPromptSubmissionRecord | null
  /** The saved input is readable but original Admission could not be observed. */
  admissionFailure?: import('./delivery-attempt.js').DeliveryFailure
  status: 'waiting' | 'stopped' | 'terminal-confirmed' | 'admitted' | 'launch-carried' | 'not-applied' | 'unknown'
  observation: 'owned' | 'rejoin-needed' | 'closed'
  /** Explicitly continue this original reference through Core. It grants no new authority. */
  continuation?: 'rejoin-wait' | 'continue-handoff'
}
/** Interpret the original owner receipt once for SDK and strict wire decoding.
 * A linked terminal ACK confirms ordered input bytes, never Native acceptance. */
export function agentInputSubmissionStatus(control: AgentInputWaitControl, admission: AgentPromptSubmissionRecord | null,
  admissionUnconfirmed = false): AgentInputSubmissionReceipt['status'] {
  const claim = admission?.admission
  const deliveryKey = agentInputDeliveryKey(control)
  const linkedKey = claim?.inputDispatch && agentInputDeliveryKey(claim.inputDispatch)
  const linked = claim?.inputDispatch && control.state === 'dispatch-authorized' &&
    claim.inputDispatch.ref.waitGeneration === control.ref.waitGeneration &&
    claim.inputDispatch.ref.key.kind === control.ref.key.kind &&
    claim.inputDispatch.ref.key.agentSessionId === control.ref.key.agentSessionId &&
    claim.inputDispatch.ref.key.expectedRun.runId === control.ref.key.expectedRun.runId &&
    agentPromptInputId(claim.inputDispatch.ref.key) === agentPromptInputId(control.ref.key) && claim.inputDispatch.gateId === control.gateId &&
    linkedKey?.kind === deliveryKey.kind && linkedKey.agentSessionId === deliveryKey.agentSessionId &&
    linkedKey.expectedRun.runId === deliveryKey.expectedRun.runId && agentPromptInputId(linkedKey) === agentPromptInputId(deliveryKey) &&
    claim.inputKey?.kind === deliveryKey.kind && claim.inputKey.agentSessionId === deliveryKey.agentSessionId &&
    claim.inputKey.expectedRun.runId === deliveryKey.expectedRun.runId &&
    agentPromptInputId(claim.inputKey) === agentPromptInputId(deliveryKey)
  if (linked && claim) return agentPromptSubmissionOutcome(admission)
  return admission || control.state === 'dispatch-authorized' ? 'unknown'
    : control.state === 'stopped-before-dispatch' ? 'stopped' : admissionUnconfirmed ? 'unknown' : 'waiting'
}
/** One original Core receipt outcome; no waiting generation or delivery authority is synthesized. */
export type AgentPromptSubmissionOutcome = 'admitted' | 'terminal-confirmed' | 'not-applied' | 'launch-carried' | 'unknown'
export function agentPromptSubmissionOutcome(admission: AgentPromptSubmissionRecord | null): AgentPromptSubmissionOutcome {
  const launch = admission?.launch
  if (launch) return launch.delivery === 'launch' && launch.state === 'launch-carried' && launch.key?.agentSessionId === admission?.agentSessionId &&
    launch.key.expectedRun.runId === admission.run.runId && launch.key.submissionId === launch.input.submissionId &&
    launch.receipt?.kind === 'runtime-launch' && launch.receipt.operationId === launch.lifecycleOperationId && launch.receipt.run.runId === admission.run.runId
    ? 'launch-carried' : 'unknown'
  const claim = admission?.admission
  if (!claim) return 'unknown'
  if (claim.transport === 'launch') return claim.launch.outcome === 'launch-carried' && claim.acknowledged ? 'launch-carried'
    : claim.launch.outcome === 'not-applied' && claim.notApplied ? 'not-applied' : 'unknown'
  if (claim.transport === 'native') return claim.native.outcome === 'admitted' && claim.acknowledged ? 'admitted'
    : claim.native.outcome === 'not-applied' && claim.notApplied ? 'not-applied' : 'unknown'
  const phases = admission?.terminalPromptSubmission, plan = claim.intent?.plan
  const first = phases?.prepare?.interrupt ?? phases?.payload
  const byteLength = (data: string) => new TextEncoder().encode(data).byteLength
  const confirmedBytes = !phases
    ? plan?.kind === 'single-phase' && claim.endByte - claim.startByte === byteLength(plan.data)
    : (plan?.kind === 'render-then-submit' || plan?.kind === 'payload-then-submit') && phases.run.runId === admission?.run.runId &&
      phases.submissionId === claim.submissionId && first?.operationId === claim.operationId &&
      first.inputByteRange.startByte === claim.startByte && phases.submit.inputByteRange.endByte === claim.endByte &&
      phases.payload.inputByteRange.endByte === phases.submit.inputByteRange.startByte &&
      phases.payload.inputByteRange.endByte - phases.payload.inputByteRange.startByte === byteLength(plan.payload) &&
      phases.submit.inputByteRange.endByte - phases.submit.inputByteRange.startByte === byteLength(plan.submit) &&
      (!phases.prepare?.interrupt || plan.prepare && phases.prepare.interrupt.acknowledged &&
        phases.prepare.interrupt.inputByteRange.endByte === phases.payload.inputByteRange.startByte &&
        phases.prepare.interrupt.inputByteRange.endByte - phases.prepare.interrupt.inputByteRange.startByte === byteLength(plan.prepare.interrupt)) &&
      phases.payload.acknowledged && phases.submit.acknowledged
  if (claim.acknowledged && !claim.notApplied && confirmedBytes) return 'terminal-confirmed'
  if (admission && agentPromptNotApplied({ run: admission.run, promptCompletionAdmission: claim,
    ...(phases ? { terminalPromptSubmission: phases } : {}) })) return 'not-applied'
  return 'unknown'
}
export type AgentInputWaitJournalRecord =
  | { kind: 'input-intent'; sequence: number; intent: AgentInputJournalIntent; at: number }
  /** An original accepted claim, without controlled waiting or dispatch authority. */
  | { kind: 'input-submission'; sequence: number; key: AgentPromptInputKey; at: number }
  | { kind: 'input-control'; sequence: number; control: AgentInputWaitControl }
  | { kind: 'input-stop'; sequence: number; receipt: AgentInputWaitStopReceipt }

/** Producer kind cannot give a second writer the same original logical ID. */
export function agentInputJournalKey(key: AgentPromptInputKey): string {
  const original = validateAgentPromptInputKey(key)
  return JSON.stringify([original.agentSessionId, original.expectedRun.runId, agentPromptInputId(original)])
}
export function validateAgentInputWaitRef(value: unknown): AgentInputWaitRef {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => k !== 'key' && k !== 'waitGeneration')) {
    throw new AgentMuxError('The original input waiting reference is invalid.', 'INVALID_AGENT_INPUT_CONTROL')
  }
  const ref = value as AgentInputWaitRef
  if (!Number.isSafeInteger(ref.waitGeneration) || ref.waitGeneration < 1) throw new AgentMuxError(
    'The original input waiting generation is invalid.', 'INVALID_AGENT_INPUT_CONTROL')
  return { key: validateAgentPromptInputKey(ref.key), waitGeneration: ref.waitGeneration }
}
export function validateAgentInputControlId(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || new TextEncoder().encode(value).byteLength > 512 || /[\0\r\n]/u.test(value)) {
    throw new AgentMuxError('The original input control identity is invalid.', 'INVALID_AGENT_INPUT_CONTROL')
  }
  return value
}
