import { activityEvidenceSupersedes } from '../agent-semantic-state.js'
import { exactRecoveryActivity } from './continuity-activity.js'
import { agentTurnEndBoundary } from '../agent-session-identity.js'
import { isAgentActivityStatusSource } from '../agent-status-freshness.js'
import { hasSelectedNativeTarget } from '../agent-native-source.js'
import { mintObjectId } from '../object-id.js'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { matchesProviderNativeSessionTarget } from '../agent-native-locator.js'
import { AgentMuxError } from '../errors.js'
import { assertAgentInputEpoch, optionalInputEpoch, agentPromptNotApplied } from '../agent-prompt-condition.js'
import type { AgentPromptInputKey } from '../agent-prompt-condition.js'
import type { AgentInputCallContext } from '../agent-input-wait.js'
import type { AgentMuxContinuityInputDelivery, AgentMuxContinuityOperation, AgentMuxContinuityInputRequest, AgentMuxContinuityLaunchInput } from './continuity-contract.js'
export type RecoveryPromptInput = { agentSessionId: string; expectedRun: import('../types.js').AgentMuxRunRef; afterSubmissionId: null; operationId: string; prompt: string; signal: AbortSignal; agentMuxNote?: string; inputEpoch?: string }
import type { AgentMuxStoredAgentSession, AgentPromptSubmissionRecord, AgentCatalogEntry, AgentMuxRunRef } from '../types.js'
import type { AgentProviderRegistry } from '../agent-provider.js'
import type { CtxmuxAdapterRun } from '../ctxmux-run-adapter.js'
import { normalizeMessageChannel } from '../message-origin.js'
import { normalizeOperationDevice } from '../operation-device.js'
import { renderAmuxProtocol } from '../amux-protocol.js'
import { composeAgentPrompt, composeAgentResumePrompt } from '../agent-outbound-message.js'
import { parseBrowserInputContext, type BrowserInputContextSource } from '../browser-input-context.js'
import { observePromptInput } from '../prompt-submission.js'

const digest = (text: string) => createHash('sha256').update(text).digest('base64url')
const terminal = (phase: AgentMuxContinuityInputDelivery['phase']) => ['accepted', 'not-applied', 'superseded'].includes(phase)
const noCandidates: readonly string[] = []

function recoveryReminder(operation: AgentMuxContinuityOperation): string {
  const text = operation.recoveryInputs?.reminder ?? ''
  if (!text.trim() || !operation.nativeTarget) return ''
  const previous = operation.previousInput ?? { scope: 'typed-prompt' as const, outcome: 'unknown' as const }
  return renderAmuxProtocol('agent-runtime', 'recovery', {
    session: operation.agentSessionId, run: operation.previousRun.runId, operation: operation.operationId,
    native: operation.nativeTarget.providerId + '/' + operation.nativeTarget.sessionId, evidence: operation.evidence.kind,
    previous: previous.outcome + (previous.key ? ' (' + JSON.stringify(previous.key) + ')' : ''), reminder: text
  })
}

export type ContinuityInputAuthor = Pick<AgentInputCallContext, 'assertCurrent' | 'requestSignal'> & {
  sourceDevice?: import('../types.js').AgentOperationDevice
}

export type ContinuityAttemptAuthor = ContinuityInputAuthor & {
  recheck?: { admittedAt: number; nextActionAt: number }
}

export function sameContinuityDevice(original: AgentMuxContinuityInputRequest['sourceDevice'], current: AgentMuxContinuityInputRequest['sourceDevice']): boolean {
  return original === current || !!original && !!current && original.hostId === current.hostId && original.deviceId === current.deviceId
}

export function preservesScheduledRecovery(current: AgentMuxContinuityOperation | undefined, next: AgentMuxContinuityOperation): boolean {
  return current?.nextActionAt !== undefined && current.operationId !== next.operationId &&
    next.kind === 'pending' && next.reason === 'input-before-start'
}

export function sameContinuityInput(original: AgentMuxContinuityInputRequest, current: AgentMuxContinuityInputRequest): boolean {
  const { sourceDevice: originalDevice, ...originalRequest } = original
  const { sourceDevice: currentDevice, ...currentRequest } = current
  return sameContinuityDevice(originalDevice, currentDevice) && isDeepStrictEqual(originalRequest, currentRequest)
}

export function missingContinuityInputAuthority(input: AgentMuxContinuityLaunchInput, author?: ContinuityInputAuthor): AgentMuxError | undefined {
  if (input.authorCheck === 'local' || input.authorCheck === 'current' && author?.assertCurrent) return
  const message = input.authorCheck === 'current'
    ? 'The original recovery input requires its current author. Rejoin the same request with the original authorization.'
    : 'The saved input has no verified authorization source. Inspect the original input and its receipt before explicitly submitting a new request.'
  return new AgentMuxError(message, 'AGENT_INPUT_AUTHORIZATION_REQUIRED')
}

export async function checkContinuityInputIntake(author?: ContinuityInputAuthor): Promise<void> {
  const signal = author?.requestSignal
  if (!signal) return author?.assertCurrent?.()
  await observePromptInput(signal, async () => { await author?.assertCurrent?.() })
  signal.throwIfAborted()
}

export async function assertContinuityInputAuthor(input: AgentMuxContinuityLaunchInput, author?: ContinuityInputAuthor): Promise<void> {
  const missing = missingContinuityInputAuthority(input, author)
  if (missing) throw missing
  await author?.assertCurrent?.()
}

/** Freeze the original text before starting. A not-yet-created Run is never named in its body. */
export function prepareContinuityLaunchInput(operation: AgentMuxContinuityOperation, catalog: AgentCatalogEntry,
  lifecycleOperationId: string, fresh?: AgentMuxContinuityInputRequest, inputContextSource: BrowserInputContextSource = 'caller-declared',
  captured?: import('../agent-input-context-capture-resolve.js').ResolvedAgentInputContextCapture,
  author?: ContinuityInputAuthor): AgentMuxContinuityLaunchInput | undefined {
  // A later attempt restores context only; omitting fresh input alone would synthesize the old automatic task again.
  if (operation.intentOperationId) return
  // Automatic continuation is admitted after the original resume commits, never as launch argv.
  const input = fresh
  if (!input) return
  if (input.inputContextCapture && !captured) throw new AgentMuxError('The original capture producer is unconfirmed. Retain its original input.', 'AGENT_INPUT_CONTEXT_CAPTURE_UNCONFIRMED')
  const inputContext = captured?.inputContext ?? (input.inputContext === undefined ? undefined : parseBrowserInputContext(input.inputContext))
  const composed = composeAgentResumePrompt(input.prompt, input.agentMuxNote, inputContext)
  if (!composed.text.trim()) return
  return { ...optionalInputEpoch(operation.inputEpoch), authorCheck: author?.assertCurrent ? 'current' : 'local',
    input: structuredClone(input), prompt: composed.text, digest: digest(composed.text),
    message: { ...(input.prompt.trim() ? { userContent: input.prompt } : {}), ...(composed.systemContext ? { systemContext: composed.systemContext } : {}),
      ...(inputContext ? { inputContext, inputContextSource, ...(captured ? { inputContextCaptureProof: captured.inputContextCaptureProof } : {}) } : {}),
      ...(input.authorHuman === true ? { authorHuman: true as const } : {}), sourceChannel: normalizeMessageChannel(input.sourceChannel ?? 'api'),
      ...(input.sourceDevice === undefined ? {} : { sourceDevice: normalizeOperationDevice(input.sourceDevice) }) },
    delivery: catalog.promptDelivery === 'post-launch-only' ? 'post-launch' : 'launch', lifecycleOperationId, state: 'prepared' }
}

/** The only successful launch receipt is this original lifecycle's authoritative Runtime Run. */
export function bindContinuityLaunchInput(operation: AgentMuxContinuityOperation, run: AgentMuxRunRef): void {
  const input = operation.launchInput
  if (!input) return
  input.key = { kind: 'prompt', agentSessionId: operation.agentSessionId, expectedRun: { ...run }, submissionId: input.input.submissionId }
  if (input.delivery === 'launch') {
    input.state = 'launch-carried'
    input.receipt = { kind: 'runtime-launch', operationId: input.lifecycleOperationId, run: { ...run }, observedAt: Date.now() }
  }
}

/** Called by the Run lifecycle commit, before another input can claim this Run. */
export function createContinuityInputDelivery(operation: AgentMuxContinuityOperation, initialInputByte?: number): AgentMuxContinuityInputDelivery | undefined {
  if ((operation.intentOperationId && operation.resumedInterruption?.rootOperationId !== operation.intentOperationId) ||
      operation.trigger === 'input' || !operation.interruptedWorking || !operation.newRun || !operation.nativeTarget) return
  const inputs = operation.recoveryInputs
  if (!inputs?.reminder.trim() && !inputs?.continuation.trim()) return
  const previousInput = operation.previousInput ?? { scope: 'typed-prompt' as const, outcome: 'unknown' as const }
  const reminder = operation.launchInput?.input.agentMuxNote ?? recoveryReminder(operation)
  const systemContext = composeAgentPrompt(inputs.continuation, reminder).systemContext
  const part = (text: string) => ({ selected: Boolean(text.trim()), status: text.trim() ? 'waiting' as const : 'not-selected' as const, text, digest: digest(text) })
  return {
    ...optionalInputEpoch(operation.inputEpoch),
    context: { agentSessionId: operation.agentSessionId, previousRun: { ...operation.previousRun }, newRun: { ...operation.newRun },
      nativeTarget: structuredClone(operation.nativeTarget), interruptedWorking: true, runEvidence: structuredClone(operation.evidence), previousInput: structuredClone(previousInput) },
    key: operation.launchInput?.key ?? { kind: 'prompt', agentSessionId: operation.agentSessionId, expectedRun: { ...operation.newRun },
      submissionId: 'continuity-' + digest(JSON.stringify([operation.agentSessionId, operation.operationId, operation.newRun])) },
    ...(initialInputByte === undefined ? {} : { initialInputByte }),
    phase: operation.launchInput?.state === 'launch-carried' ? 'accepted' : 'waiting', reason: operation.launchInput?.state === 'launch-carried' ? 'original-input-launch-carried' : 'original-input-admission-pending', observedAt: Date.now(),
    reminder: part(reminder), continuation: part(inputs.continuation), ...(systemContext ? { systemContext } : {}),
    ...(operation.launchInput?.state === 'launch-carried' && operation.launchInput.key ? {
      receipt: { key: structuredClone(operation.launchInput.key), status: 'launch-carried' as const, observedAt: Date.now() },
      reminder: { ...part(reminder), ...(reminder.trim() ? { status: 'accepted' as const, receiptRef: structuredClone(operation.launchInput.key) } : {}) },
      continuation: { ...part(inputs.continuation), ...(inputs.continuation.trim() ? { status: 'accepted' as const, receiptRef: structuredClone(operation.launchInput.key) } : {}) } } : {})
  }
}

/** Read the original packet, including an older packet's original recipe.
 * Neither dispatch nor reconciliation recomposes rules from today's guide. */
function recoverySystemContext(delivery: AgentMuxContinuityInputDelivery): string | undefined {
  return delivery.systemContext ?? (delivery.reminder.selected ? delivery.reminder.text : undefined)
}

type Dependencies = {
  providers: Pick<AgentProviderRegistry, 'get'>
  read(id: string): AgentMuxStoredAgentSession
  status(session: AgentMuxStoredAgentSession): Promise<CtxmuxAdapterRun>
  update(id: string, operationId: string, update: (delivery: AgentMuxContinuityInputDelivery) => void): Promise<void>
  updateOperation(id: string, operationId: string, update: (operation: AgentMuxContinuityOperation, current: AgentMuxStoredAgentSession) => void): Promise<void>
  inspect(key: AgentPromptInputKey): Promise<AgentPromptSubmissionRecord | null>
  submit(input: RecoveryPromptInput, context: AgentInputCallContext): Promise<unknown>
  failed(id: string, error: unknown): void
}

function setDeliveryPhase(value: AgentMuxContinuityInputDelivery, phase: AgentMuxContinuityInputDelivery['phase'], reason: string,
  receipt?: AgentMuxContinuityInputDelivery['receipt']): void {
  value.phase = phase; value.reason = reason; value.observedAt = Date.now()
  if (receipt) value.receipt = receipt
  for (const part of [value.reminder, value.continuation]) if (part.selected) {
    part.status = phase
    if (receipt) part.receiptRef = structuredClone(receipt.key)
  }
}

function observedInputFacts(session: AgentMuxStoredAgentSession) {
  const { run, nativeHandle, semanticStatus, recoveryActivity, nativeSourceObservation, promptCompletionAdmission,
    terminalPromptReadiness, terminalPromptSubmission, terminalHandshake, pendingInteraction } = session
  return { run, nativeHandle, semanticStatus, recoveryActivity, nativeSourceObservation, promptCompletionAdmission,
    terminalPromptReadiness, terminalPromptSubmission, terminalHandshake, pendingInteraction }
}

type RecoveryIdle = NonNullable<AgentInputCallContext['recoveryInput']>['initialIdle']

function assertOriginalTurn(previous: string | undefined, current: string | undefined): void {
  if (previous !== undefined && current !== undefined && current !== previous) {
    throw new AgentMuxError('The current native turn differs from the interrupted turn. The original recovery input is retained.', 'CONTINUITY_INPUT_SUPERSEDED')
  }
}

function assertRecoveryTurn(session: AgentMuxStoredAgentSession, originalTurnId: string | undefined, initialIdle: boolean): void {
  const status = session.semanticStatus && isAgentActivityStatusSource(session.semanticStatus.source) ? session.semanticStatus : undefined
  const activity = exactRecoveryActivity(session)
  const main = activity && (!status || activityEvidenceSupersedes(activity, status)) ? activity : undefined
  assertOriginalTurn(originalTurnId, main?.nativeTurnId ?? status?.nativeTurnId)
  const working = main ? (main.mainState ?? main.state) === 'active' :
    status?.state === 'working' && (!initialIdle || status.nativeTurnId !== undefined) && !agentTurnEndBoundary(session)
  if (working) throw new AgentMuxError('The current native turn is working. The original recovery input is retained.', 'CONTINUITY_INPUT_UNCONFIRMED')
}

/** The original Session owns both the plan and its receipt. This observer never retries Input. */
export class AgentSessionContinuityInputs {
  private readonly controller = new AbortController()
  private readonly owner = mintObjectId()
  private readonly saves = new Set<Promise<void>>()
  private readonly tracked = new Map<string, { operations: Set<string>; observed?: ReturnType<typeof observedInputFacts> }>()
  private readonly candidateCache = new WeakMap<NonNullable<AgentMuxStoredAgentSession['continuityOperations']>,
    { runId: string; ids: string[] }>()
  private readonly tails = new Map<string, { pending: Promise<void>; again: boolean }>()
  constructor(private readonly deps: Dependencies) {}

  restore(sessions: readonly AgentMuxStoredAgentSession[]): void {
    for (const session of sessions) this.track(session)
  }

  track(session: AgentMuxStoredAgentSession): void {
    for (const operation of Object.values(session.continuityOperations ?? {})) {
      if (!operation.recoveryDelivery || terminal(operation.recoveryDelivery.phase)) continue
      let tracked = this.tracked.get(session.agentSessionId)
      if (!tracked) {
        tracked = { operations: new Set() }
        this.tracked.set(session.agentSessionId, tracked)
      }
      tracked.operations.add(operation.operationId)
    }
    this.wake(session.agentSessionId)
  }

  /** Low-frequency, related Session facts only. Ordinary output and our own receipt saves do not wake it. */
  observe(session: AgentMuxStoredAgentSession): void {
    const tracked = this.tracked.get(session.agentSessionId)
    if (!tracked) return
    const previous = tracked.observed
    // The registry replaces committed records. Borrow those facts without serializing the frozen body.
    const observed = observedInputFacts(session)
    tracked.observed = observed
    if (!isDeepStrictEqual(previous, observed)) this.wake(session.agentSessionId)
  }

  private untrack(id: string, operationId: string): void {
    const tracked = this.tracked.get(id)
    if (!tracked) return
    tracked.operations.delete(operationId)
    if (!tracked.operations.size) this.tracked.delete(id)
  }

  /** A registry commit replaces the operation set. Discover the exact Run's
   * candidates once on demand, including before restoration and for late ACKs. */
  private candidates(id: string, runId: string): readonly string[] {
    const operations = this.deps.read(id).continuityOperations
    if (!operations) return noCandidates
    const cached = this.candidateCache.get(operations)
    if (cached?.runId === runId) return cached.ids
    const ids: string[] = []
    for (const op of Object.values(operations)) {
      if (op.recoveryDelivery?.phase === 'waiting' && op.recoveryDelivery.key.expectedRun.runId === runId) {
        ids.push(op.operationId)
      } else if (op.newRun?.runId === runId && !op.recoveryDelivery && op.resumedInputBoundary && !op.resumedInputBoundary.superseded) {
        ids.push(op.operationId)
      }
    }
    this.candidateCache.set(operations, { runId, ids })
    return ids
  }

  /** Explicit new terminal input supersedes only not-yet-dispatched automatic work. */
  async userInput(id: string, runId: string): Promise<void> {
    if (this.controller.signal.aborted) return
    for (const operationId of this.candidates(id, runId)) {
      // Another owner may have promoted the boundary or claimed delivery
      // while this update waited. Only the original Store's current phase wins.
      await this.save(() => this.deps.updateOperation(id, operationId, value => {
        const delivery = value.recoveryDelivery
        if (!delivery && value.newRun?.runId === runId && value.resumedInputBoundary) value.resumedInputBoundary.superseded = true
        if (delivery?.phase === 'waiting' && delivery.key.expectedRun.runId === runId) {
          setDeliveryPhase(delivery, 'superseded', 'new-user-input-has-priority')
        }
      }))
      if (this.deps.read(id).continuityOperations?.[operationId]?.recoveryDelivery?.phase === 'superseded') this.untrack(id, operationId)
    }
  }

  /** Credit only a real protocol ACK which immediately follows this plan's known boundary. */
  async protocolAccepted(id: string, runId: string, protocolOperationId: string, range: { startByte: number; endByte: number }): Promise<void> {
    if (this.controller.signal.aborted) return
    for (const operationId of this.candidates(id, runId)) {
      await this.save(() => this.deps.updateOperation(id, operationId, (value, current) => {
        // A concurrent owner may have promoted the boundary before this CAS.
        const delivery = value.recoveryDelivery
        if (delivery && (delivery.phase !== 'waiting' || delivery.key.expectedRun.runId !== runId)) return
        const boundary = delivery ?? value.resumedInputBoundary
        if (value.newRun?.runId !== runId || !boundary || value.resumedInputBoundary?.superseded) return
        if (range.startByte === this.inputByte(current, runId, boundary)) boundary.protocolInput = { operationId: protocolOperationId, ...range }
      }))
    }
    this.wake(id)
  }

  private inputByte(session: AgentMuxStoredAgentSession, runId: string,
    boundary: Pick<AgentMuxContinuityInputDelivery, 'protocolInput' | 'initialInputByte'>): number | undefined {
    const start = boundary.protocolInput?.endByte ?? boundary.initialInputByte, handshake = session.terminalHandshake
    return handshake?.acknowledged && handshake.run.runId === runId && handshake.inputByteRange.startByte === start
      ? handshake.inputByteRange.endByte : start
  }

  async dispose(): Promise<void> {
    this.controller.abort(); this.tracked.clear()
    // Only already-issued local persistence is joined. Native observations and turns are cancelled, never awaited.
    await Promise.allSettled([...this.saves])
  }

  private async save(write: () => Promise<void>): Promise<void> {
    if (this.controller.signal.aborted) return
    const saving = write()
    this.saves.add(saving)
    try { await saving } finally { this.saves.delete(saving) }
  }

  private wake(id: string): void {
    if (this.controller.signal.aborted || !this.tracked.has(id)) return
    const active = this.tails.get(id)
    if (active) { active.again = true; return }
    const work = { pending: Promise.resolve(), again: false }
    work.pending = Promise.resolve().then(async () => {
      do {
        work.again = false
        for (const operationId of this.tracked.get(id)?.operations ?? []) {
          if (this.controller.signal.aborted) return
          try { await this.advance(id, operationId) }
          catch (error) { if (!this.controller.signal.aborted) this.deps.failed(id, error) }
        }
      } while (work.again && !this.controller.signal.aborted)
    }).finally(() => { if (this.tails.get(id) === work) this.tails.delete(id) })
    this.tails.set(id, work)
  }

  private async phase(id: string, operationId: string, phase: AgentMuxContinuityInputDelivery['phase'], reason: string,
    receipt?: AgentMuxContinuityInputDelivery['receipt']): Promise<void> {
    const existing = this.deps.read(id).continuityOperations?.[operationId]?.recoveryDelivery
    if (phase !== 'dispatching' && existing?.phase === phase && existing.reason === reason && (!receipt || existing.receipt?.status === receipt.status)) return
    let changed = false
    await this.save(() => this.deps.update(id, operationId, value => {
      if (phase === 'dispatching') {
        if (value.phase !== 'waiting') throw new AgentMuxError('The original recovery input was already claimed. Inspect its exact key.', 'CONTINUITY_INPUT_ALREADY_DISPATCHED')
        value.dispatchOwner = this.owner
      }
      if (terminal(value.phase) && value.phase !== phase) return
      changed = value.phase !== phase || value.reason !== reason
      setDeliveryPhase(value, phase, reason, receipt)
    }))
    if (changed && ['waiting', 'unknown', 'not-applied'].includes(phase)) this.deps.failed(id, new AgentMuxError(reason, 'CONTINUITY_INPUT_UNCONFIRMED'))
    if (terminal(phase)) this.untrack(id, operationId)
  }

  private async receipt(id: string, operationId: string, delivery: AgentMuxContinuityInputDelivery): Promise<boolean> {
    const record = await this.deps.inspect(delivery.key)
    if (this.controller.signal.aborted) return true
    if (!record) return false
    const claim = record.admission
    const composed = composeAgentPrompt(delivery.continuation.text, recoverySystemContext(delivery))
    if (!claim?.intent || !isDeepStrictEqual(claim.inputKey, delivery.key) || record.run.runId !== delivery.key.expectedRun.runId ||
      claim.intent.prompt !== composed.text || claim.intent.message?.userContent !== (delivery.continuation.text.trim() ? delivery.continuation.text : undefined) ||
      claim.intent.message?.systemContext !== composed.systemContext) {
      await this.phase(id, operationId, 'unknown', 'The original input key has conflicting content. Keep this plan and inspect the original receipt.')
      return true
    }
    const accepted = claim?.acknowledged && (claim.transport !== 'native' || claim.native.outcome === 'admitted')
    const notApplied = claim && agentPromptNotApplied({ run: record.run, promptCompletionAdmission: claim,
      ...(record.terminalPromptSubmission ? { terminalPromptSubmission: record.terminalPromptSubmission } : {}) })
    const phase = accepted ? 'accepted' : notApplied ? 'not-applied' : 'unknown'
    await this.phase(id, operationId, phase, accepted ? 'original-input-delivery-confirmed' : notApplied ? 'original-input-not-applied' : 'original-input-delivery-unconfirmed', {
      key: structuredClone(delivery.key), status: accepted ? claim.transport === 'native' ? 'native-admitted' : 'terminal-confirmed' : notApplied ? 'not-applied' : 'unknown', observedAt: Date.now()
    })
    return true
  }

  private assertCurrent(session: AgentMuxStoredAgentSession, operationId: string, delivery: AgentMuxContinuityInputDelivery,
    claimed: boolean, initialIdle: boolean) {
    const operation = session.continuityOperations?.[operationId]
    if (!operation?.newRun || !operation.nativeTarget || operation.kind !== 'resumed' || !operation.interruptedWorking || operation.trigger === 'input' ||
      !isDeepStrictEqual(operation.recoveryDelivery?.key, delivery.key) || operation.recoveryDelivery?.phase === 'superseded' || session.run.runId !== delivery.key.expectedRun.runId ||
      !matchesProviderNativeSessionTarget(operation.nativeTarget, session.nativeHandle)) throw new AgentMuxError('The original recovery input target changed. Its text and key are kept.', 'CONTINUITY_INPUT_SUPERSEDED')
    assertAgentInputEpoch(session, delivery)
    assertAgentInputEpoch(operation, delivery)
    const observed = session.observedNativeHandle, source = session.nativeSourceObservation
    if (!hasSelectedNativeTarget(session) && (source?.run.runId === session.run.runId && source.state === 'changed' || observed &&
      (observed.kind !== 'provider' || observed.providerId !== operation.nativeTarget.providerId || observed.sessionId !== operation.nativeTarget.sessionId))) {
      throw new AgentMuxError('The confirmed current native conversation differs from the original recovery target. The original text and key are retained.', 'CONTINUITY_INPUT_SUPERSEDED')
    }
    if (!hasSelectedNativeTarget(session) && source?.run.runId === session.run.runId &&
        source.state === 'ambiguous' && (source.candidates?.length ?? 0) > 1) {
      throw new AgentMuxError('The current native conversation is ambiguous. The original recovery input is retained.', 'CONTINUITY_INPUT_UNCONFIRMED')
    }
    const originalTurnId = (operation.resumedInterruption ?? operation.interruption)?.nativeTurnId
    // A bare SessionStart may precede an exact Provider idle proof. A confirmed different turn cannot.
    assertRecoveryTurn(session, originalTurnId, initialIdle)
    const phase = operation.recoveryDelivery?.phase
    if (claimed ? !['dispatching', 'unknown'].includes(phase ?? '') || operation.recoveryDelivery?.dispatchOwner !== this.owner : phase !== 'waiting') {
      throw new AgentMuxError('The original recovery input is already owned. Only its exact receipt may be observed.', 'CONTINUITY_INPUT_ALREADY_DISPATCHED')
    }
    if (session.promptCompletionAdmission && (!claimed || session.promptCompletionAdmission.submissionId !== delivery.key.submissionId)) {
      throw new AgentMuxError('A newer input has priority over automatic recovery input.', 'CONTINUITY_INPUT_SUPERSEDED')
    }
    return { originalTurnId, nativeTarget: operation.nativeTarget }
  }

  private async qualify(id: string, operationId: string, delivery: AgentMuxContinuityInputDelivery,
    claimed = false, preparedIdle?: RecoveryIdle): Promise<RecoveryIdle> {
    this.controller.signal.throwIfAborted()
    const session = this.deps.read(id)
    const { originalTurnId, nativeTarget } = this.assertCurrent(session, operationId, delivery, claimed, true)
    const run = await this.deps.status(session)
    if (run.state.type !== 'running') throw new AgentMuxError('The recovered Run is not confirmed running. Keep the original recovery input.', 'CONTINUITY_INPUT_UNCONFIRMED')
    let initialIdle = preparedIdle
    if (session.promptCompletionAdmission === undefined) {
      const inputByte = this.inputByte(session, delivery.key.expectedRun.runId, delivery)
      if (inputByte === undefined || run.acceptedInputBytes === null) throw new AgentMuxError('The original input boundary is unknown.', 'CONTINUITY_INPUT_UNCONFIRMED')
      if (run.acceptedInputBytes !== inputByte) throw new AgentMuxError('The original input boundary changed; its source is unconfirmed.', 'CONTINUITY_INPUT_UNCONFIRMED')
      const provider = this.deps.providers.get(session.providerId)
      const context = { args: run.args, workspacePath: session.workspacePath, signal: this.controller.signal,
        ...(run.pid === null ? {} : { processId: run.pid }), nativeHandle: nativeTarget,
        ...(session.nativePromptPredecessor ? { nativePromptPredecessor: session.nativePromptPredecessor } : {}) }
      // These optional Provider proofs narrow its own transport. Their absence does not revoke
      // the public default first-prompt contract: the original input owner still owns admission,
      // the Provider plan, any rendering degradation and the actual terminal/native ACK.
      const evidence = provider.readPromptExecutionEvidence
        ? await observePromptInput(this.controller.signal, () => provider.readPromptExecutionEvidence!(context)) : undefined
      assertOriginalTurn(originalTurnId, evidence?.nativeTurnId)
      if (provider.readPromptExecutionEvidence && (!evidence || evidence.state === 'working') ||
        provider.verifyPromptExecutionTransport && !await observePromptInput(this.controller.signal,
          () => provider.verifyPromptExecutionTransport!({ ...context, ...(evidence ? { nativeSourceId: evidence.sourceId } : {}) }))) {
        throw new AgentMuxError('The Provider native input evidence is unconfirmed. The original input is retained.', 'CONTINUITY_INPUT_UNCONFIRMED')
      }
      initialIdle = evidence?.state === 'idle' ? { sourceId: evidence.sourceId, id: evidence.id } : undefined
      const current = await this.deps.status(this.deps.read(id))
      if (current.pid !== run.pid || current.acceptedInputBytes !== inputByte || current.state.type !== 'running') throw new AgentMuxError('Native input changed during recovery observation.', 'CONTINUITY_INPUT_UNCONFIRMED')
    }
    this.assertCurrent(this.deps.read(id), operationId, delivery, claimed, initialIdle !== undefined)
    return initialIdle
  }

  private async advance(id: string, operationId: string): Promise<void> {
    const operation = this.deps.read(id).continuityOperations?.[operationId], delivery = operation?.recoveryDelivery
    if (!delivery || terminal(delivery.phase)) { this.untrack(id, operationId); return }
    if (await this.receipt(id, operationId, delivery)) return
    // No receipt is not proof of non-application after a possibly executing call.
    if (delivery.phase !== 'waiting') {
      if (delivery.phase === 'dispatching') await this.phase(id, operationId, 'unknown', 'original-input-delivery-unconfirmed')
      return
    }
    try {
      const initialIdle = await this.qualify(id, operationId, delivery)
      await this.phase(id, operationId, 'dispatching', 'original-input-dispatching')
      await this.deps.submit({ agentSessionId: id, expectedRun: delivery.key.expectedRun, afterSubmissionId: null,
        ...optionalInputEpoch(delivery.inputEpoch),
        operationId: delivery.key.submissionId, prompt: delivery.continuation.text, signal: this.controller.signal,
        ...(recoverySystemContext(delivery) === undefined ? {} : { agentMuxNote: recoverySystemContext(delivery)! }) }, {
        requestSignal: this.controller.signal,
        recoveryInput: {
          ...(initialIdle ? { initialIdle } : {}),
          assertSession: current => { this.assertCurrent(current, operationId, delivery, true, initialIdle !== undefined) }
        },
        assertCurrent: async () => { await this.qualify(id, operationId, delivery, true, initialIdle) }
      })
      if (!await this.receipt(id, operationId, delivery)) await this.phase(id, operationId, 'unknown', 'original-input-receipt-unconfirmed')
    } catch (error) {
      if (this.controller.signal.aborted) return
      if (await this.receipt(id, operationId, delivery)) return
      const phase = error instanceof AgentMuxError && error.code === 'CONTINUITY_INPUT_SUPERSEDED' ? 'superseded'
        : this.deps.read(id).continuityOperations?.[operationId]?.recoveryDelivery?.phase === 'waiting' ? 'waiting' : 'unknown'
      await this.phase(id, operationId, phase, error instanceof Error ? error.message : String(error))
    }
  }
}
