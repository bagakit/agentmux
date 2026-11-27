import { AgentMuxError } from './errors.js'
import { sameNativeHandle } from './agent-session-identity.js'
import { matchesProviderNativeSessionTarget } from './agent-native-locator.js'
import { normalizeAgentInteractionResponse } from './agent-interaction.js'
import { agentInteractionRequestsMatch } from './agent-interaction-state.js'
import { mintObjectId } from './object-id.js'
import type {
  AgentMuxAcpEvent,
  AgentMuxEvidence,
  AgentMuxInteractionRequest,
  AgentMuxPermissionDecision,
  AgentMuxQuestionAnswer,
  AgentMuxInteractionResponse,
  AgentNativeSessionHandle,
  AgentMuxRunRef
} from './types.js'

const MAX_ACP_EVENT_BYTES = 128 * 1024

export type AgentMuxNativeQuestionDecision =
  | { outcome: 'answered'; answers: AgentMuxQuestionAnswer[] }
  | { outcome: 'cancelled' | 'declined' }

export type AgentMuxAcpBinding = {
  readonly adapterId: string
  readonly sessionId: string
  readonly nativeProtocolId?: string
  readonly nativeTranscriptPath?: string
  onEvent(listener: (event: AgentMuxAcpEvent, observedAt?: number) => void, onError?: (error: Error) => void): () => void
  respondPermission(
    requestId: string,
    decision: AgentMuxPermissionDecision,
    signal: AbortSignal
  ): Promise<void>
  respondQuestion?(requestId: string, decision: AgentMuxNativeQuestionDecision, signal: AbortSignal): Promise<void>
  close(): Promise<void>
}

export type AgentMuxAcpBridgeCallbacks = {
  /** Interaction IDs are Core-qualified; native IDs remain only on the original binding. */
  onEvent(agentSessionId: string, event: AgentMuxAcpEvent, evidence: AgentMuxEvidence, signal: AbortSignal): void | Promise<void>
  onPromptEnd?(agentSessionId: string, event: Extract<AgentMuxAcpEvent, { type: 'prompt-ended' }>, evidence: AgentMuxEvidence): void | Promise<void>
  onNativeHandle(agentSessionId: string, handle: AgentNativeSessionHandle, evidence: AgentMuxEvidence, signal: AbortSignal): void | Promise<void>
  onInteraction(request: AgentMuxInteractionRequest, signal: AbortSignal): void | Promise<void>
  onInteractionSettled(request: AgentMuxInteractionRequest): void | Promise<void>
  onRetainedInteractionSettled?(agentSessionId: string, requestId: string, evidence: AgentMuxEvidence): void | Promise<void>
  /** Report an exact failed observation or unknown delivery; never closes the binding. */
  onError(agentSessionId: string, error: unknown, evidence: AgentMuxEvidence): void | Promise<void>
}

type PendingAcpInteraction = {
  request: AgentMuxInteractionRequest
  event: Extract<AgentMuxAcpEvent, { type: 'permission' | 'question' }>
  completion: Promise<void>
  resolveCompletion: () => void
  rejectCompletion: (error: unknown) => void
  responded: boolean
  ready: boolean
  publicationFailed: boolean
  response?: AgentMuxInteractionResponse
  settlement?: Promise<void>
  delivery?: { controller: AbortController; finished: Promise<void> }
}

type BoundAcpSession = {
  id: string
  run?: AgentMuxRunRef
  lifetime: AbortController
  binding: AgentMuxAcpBinding
  unsubscribe: () => void
  nativeSessionId: string
  nativeTranscriptPath?: string
  nativeProviderId?: string
  pendingEvents: { event: AgentMuxAcpEvent; observedAt?: number }[] | null
  eventTail: Promise<void>
  pendingInteraction: PendingAcpInteraction | null
  interactionQueue: PendingAcpInteraction[]
}

function interactionCompletion(): Pick<PendingAcpInteraction, 'completion' | 'resolveCompletion' | 'rejectCompletion'> {
  let resolveCompletion!: () => void
  let rejectCompletion!: (error: unknown) => void
  const completion = new Promise<void>((resolve, reject) => {
    resolveCompletion = resolve
    rejectCompletion = reject
  })
  void completion.catch(() => {})
  return { completion, resolveCompletion, rejectCompletion }
}

function assertBoundedEvent(event: AgentMuxAcpEvent): void {
  if (Buffer.byteLength(JSON.stringify(event)) > MAX_ACP_EVENT_BYTES) {
    throw new AgentMuxError('ACP event exceeds the maximum size.', 'ACP_EVENT_TOO_LARGE')
  }
  if (event.type === 'activity' && Object.hasOwn(event, 'contentDelta')) {
    throw new AgentMuxError(
      'ACP activity updates require complete content.',
      'INVALID_AGENT_TIMELINE'
    )
  }
}

export class AgentMuxAcpBridge {
  private readonly bindings = new Map<string, BoundAcpSession>()

  constructor(
    private readonly callbacks: AgentMuxAcpBridgeCallbacks
  ) {}

  async bind(agentSessionId: string, binding: AgentMuxAcpBinding, run?: Readonly<AgentMuxRunRef>, managed?: { providerId: string; actorId: string }): Promise<void> {
    if (this.bindings.has(agentSessionId)) {
      throw new AgentMuxError('Agent Session already has an ACP binding.', 'ACP_ALREADY_BOUND')
    }
    const bound: BoundAcpSession = {
      id: managed?.actorId ?? mintObjectId(),
      ...(run ? { run: { ...run } } : {}),
      lifetime: new AbortController(),
      binding,
      unsubscribe: () => {},
      nativeSessionId: binding.sessionId,
      ...(binding.nativeTranscriptPath === undefined ? {} : { nativeTranscriptPath: binding.nativeTranscriptPath }),
      ...(managed ? { nativeProviderId: managed.providerId } : {}),
      pendingEvents: [],
      eventTail: Promise.resolve(),
      pendingInteraction: null,
      interactionQueue: []
    }
    this.bindings.set(agentSessionId, bound)
    try {
      const unsubscribe = binding.onEvent((event, originalObservedAt) => {
        const observedAt = managed ? originalObservedAt : undefined
        if (event.type === 'prompt-ended') {
          if (managed && this.bindings.get(agentSessionId) === bound) this.enqueueEvent(agentSessionId, bound, event, observedAt)
          return
        }
        if (bound.pendingEvents) {
          assertBoundedEvent(event)
          bound.pendingEvents.push({ event, ...(observedAt === undefined ? {} : { observedAt }) })
          return
        }
        this.enqueueEvent(agentSessionId, bound, event, observedAt)
      }, error => { void Promise.resolve().then(() => this.callbacks.onError(agentSessionId, error, this.evidence(bound))).catch(() => {}) })
      bound.unsubscribe = unsubscribe
      await this.callbacks.onNativeHandle(agentSessionId, this.nativeHandle(bound), this.evidence(bound), bound.lifetime.signal)
      const pendingEvents = bound.pendingEvents ?? []
      while (pendingEvents.length > 0) {
        const { event, observedAt } = pendingEvents.shift()!
        await this.accept(agentSessionId, bound, event, observedAt)
      }
      bound.pendingEvents = null
    } catch (error) {
      bound.lifetime.abort(error)
      if (this.bindings.get(agentSessionId) === bound) this.bindings.delete(agentSessionId)
      bound.pendingEvents = null
      bound.unsubscribe()
      await binding.close().catch(() => {})
      throw error
    }
  }

  hasBinding(agentSessionId: string, run: Readonly<AgentMuxRunRef>): boolean {
    return this.bindings.get(agentSessionId)?.run?.runId === run.runId
  }

  async unbind(agentSessionId: string): Promise<void> {
    const bound = this.bindings.get(agentSessionId)
    if (!bound) return
    if (bound.nativeProviderId !== undefined) { await this.detachManaged(agentSessionId, bound); return }
    this.bindings.delete(agentSessionId)
    bound.lifetime.abort(new AgentMuxError('The original ACP binding was explicitly closed.', 'CONTROL_CANCELLED'))
    bound.unsubscribe()
    let eventError: unknown
    try {
      await bound.eventTail
    } catch (error) {
      eventError = error
    }
    const interactions = [bound.pendingInteraction, ...bound.interactionQueue].filter((pending): pending is PendingAcpInteraction => pending !== null)
    for (const pending of interactions) {
      // Closing this exact binding is a cancellation, never a permission choice.
      if (!pending.responded) {
        pending.responded = true
        const { id: requestId, kind } = pending.request
        pending.response = kind === 'permission'
          ? { kind, requestId, decision: { outcome: 'cancelled' } }
          : { kind, requestId, outcome: 'cancelled' }
      }
      pending.ready = true
      this.dispatchInteraction(agentSessionId, bound, pending)
      pending.delivery?.controller.abort(new AgentMuxError('The original ACP binding was explicitly closed.', 'CONTROL_CANCELLED'))
    }
    try {
      await bound.binding.close()
    } catch (error) {
      if (eventError === undefined) eventError = error
      else eventError = new AggregateError([eventError, error], 'ACP event drain and binding close both failed.')
    }
    await Promise.all(interactions.map(pending => pending.delivery?.finished))
    bound.pendingInteraction = null
    bound.interactionQueue = []
    if (eventError !== undefined) throw eventError
  }

  private async detachManaged(agentSessionId: string, bound: BoundAcpSession): Promise<void> {
    this.bindings.delete(agentSessionId)
    const detached = new AgentMuxError('The ACP observer detached from its original Run.', 'CONTROL_CANCELLED')
    bound.lifetime.abort(detached)
    bound.unsubscribe()
    const interactions = [bound.pendingInteraction, ...bound.interactionQueue]
    for (const pending of interactions) {
      pending?.delivery?.controller.abort(detached)
      pending?.rejectCompletion(detached)
    }
    try { await bound.eventTail }
    finally { await bound.binding.close() }
  }

  private interactionTarget(request: AgentMuxInteractionRequest) {
    const bound = this.bindings.get(request.agentSessionId)
    const pending = bound?.pendingInteraction
    if (bound && pending && !bound.lifetime.signal.aborted &&
        bound.nativeSessionId === (pending.request.evidence.nativeSessionId ?? pending.request.evidence.acpSessionId) &&
        agentInteractionRequestsMatch(pending.request, request)) return { bound, pending }
  }

  /** Capture the original callback before Core awaits durable dispatch admission. */
  prepareInteractionResponse(request: AgentMuxInteractionRequest, response: AgentMuxInteractionResponse, currentHandle?: AgentNativeSessionHandle): () => Promise<void> {
    const target = this.interactionTarget(request)
    const original = target && this.nativeHandle(target.bound)
    if (!target || (currentHandle && !sameNativeHandle(original, currentHandle) && !matchesProviderNativeSessionTarget(original, currentHandle))) {
      throw new AgentMuxError('The original ACP interaction callback is unavailable.', 'AGENT_INTERACTION_UNCONFIRMED')
    }
    const { agentSessionId } = request
    const { bound, pending } = target
    const explicit = normalizeAgentInteractionResponse(pending.request, response)
    if (pending.event.type === 'question' && 'questions' in pending.event && !bound.binding.respondQuestion)
      throw new AgentMuxError('The original native question callback is unavailable.', 'AGENT_INTERACTION_UNCONFIRMED')
    return () => {
      const current = this.interactionTarget(request)
      if (current?.bound !== bound || current.pending !== pending)
        throw new AgentMuxError('The original ACP interaction callback is unavailable.', 'AGENT_INTERACTION_UNCONFIRMED')
      if (pending.responded) {
        throw new AgentMuxError('ACP interaction was already answered.', 'UNKNOWN_AGENT_INTERACTION')
      }
      pending.responded = true
      pending.response = explicit
      if (pending.publicationFailed) {
        // Only a new explicit response retries publication of this unsent request.
        // Unknown adapter delivery remains under its original custody below.
        return this.publishInteraction(agentSessionId, bound, pending).then(() => pending.completion, async error => {
          await this.callbacks.onError(agentSessionId, error, pending.request.evidence)
          throw error
        })
      }
      this.dispatchInteraction(agentSessionId, bound, pending)
      return pending.completion
    }
  }

  hasPendingInteraction(request: AgentMuxInteractionRequest): boolean {
    return this.interactionTarget(request) !== undefined
  }

  /** Retry only publication of this original unanswered request when refreshing its original Session. */
  async refreshPendingInteraction(agentSessionId: string, run: Readonly<AgentMuxRunRef>): Promise<boolean> {
    const bound = this.bindings.get(agentSessionId)
    if (!bound || bound.run?.runId !== run.runId) return false
    const pending = bound.pendingInteraction
    if (!pending?.publicationFailed || pending.responded || pending.delivery) return false
    const recovered = bound.eventTail.catch(() => {}).then(async () => {
      if (this.bindings.get(agentSessionId) !== bound || bound.lifetime.signal.aborted ||
          bound.pendingInteraction !== pending || !pending.publicationFailed || pending.responded || pending.delivery) return false
      try {
        await this.publishInteraction(agentSessionId, bound, pending)
        return true
      } catch (error) {
        await this.callbacks.onError(agentSessionId, error, pending.request.evidence)
        return false
      }
    })
    bound.eventTail = recovered.then(() => {})
    void bound.eventTail.catch(() => {})
    return await recovered
  }

  async dispose(): Promise<void> {
    const ids = [...this.bindings.keys()]
    const results = await Promise.allSettled(ids.map(id => this.unbind(id)))
    const errors = results.flatMap((result) => result.status === 'rejected' ? [result.reason] : [])
    if (errors.length > 0) throw new AggregateError(errors, 'Failed to close ACP bindings.')
  }

  private enqueueEvent(
    agentSessionId: string,
    bound: BoundAcpSession,
    event: AgentMuxAcpEvent,
    observedAt?: number
  ): void {
    const tail = bound.eventTail.catch(() => {})
    let accepted: Promise<void>
    if (event.type === 'prompt-ended') {
      // Receipt evidence already arrived on this binding. Detaching only ends live observation.
      const evidence = this.evidence(bound, observedAt)
      accepted = tail.then(async () => {
        assertBoundedEvent(event)
        await this.callbacks.onPromptEnd?.(agentSessionId, event, evidence)
      })
    } else accepted = tail.then(() => this.accept(agentSessionId, bound, event, observedAt))
    bound.eventTail = accepted.catch(error => this.callbacks.onError(agentSessionId, error, this.evidence(bound)))
    // The required error callback owns diagnostics; a failed callback is retained
    // on eventTail for explicit unbind, without poisoning later observations.
    void bound.eventTail.catch(() => {})
  }

  private nativeHandle(bound: BoundAcpSession): AgentNativeSessionHandle {
    const { nativeTranscriptPath: transcriptPath } = bound
    return bound.nativeProviderId === undefined ? { kind: 'acp', adapterId: bound.binding.adapterId, sessionId: bound.nativeSessionId }
      : { kind: 'provider', providerId: bound.nativeProviderId, sessionId: bound.nativeSessionId,
          ...(transcriptPath === undefined ? {} : { transcriptPath }) }
  }

  private evidence(bound: BoundAcpSession, observedAt = Date.now()): AgentMuxEvidence {
    const base = { observedAt, ...(bound.run ? { run: { ...bound.run } } : {}) }
    return bound.binding.nativeProtocolId
      ? { ...base, source: 'native-rpc', nativeProtocolId: bound.binding.nativeProtocolId, nativeSessionId: bound.nativeSessionId, nativeActorId: bound.id }
      : { ...base, source: 'acp', acpAdapterId: bound.binding.adapterId, acpSessionId: bound.nativeSessionId, acpBindingId: bound.id }
  }

  private async accept(
    agentSessionId: string,
    bound: BoundAcpSession,
    event: AgentMuxAcpEvent,
    observedAt?: number
  ): Promise<void> {
    if (this.bindings.get(agentSessionId) !== bound) return
    assertBoundedEvent(event)
    const previousNativeSessionId = bound.nativeSessionId
    const previousTranscript = bound.nativeTranscriptPath
    if (event.type === 'native-session') {
      if (previousNativeSessionId !== event.sessionId) delete bound.nativeTranscriptPath
      bound.nativeSessionId = event.sessionId
      if (bound.nativeTranscriptPath === undefined && event.transcriptPath !== undefined) bound.nativeTranscriptPath = event.transcriptPath
    }
    const evidence = this.evidence(bound, observedAt)
    if (event.type === 'observation-gap') {
      if (bound.nativeProviderId !== undefined) await this.callbacks.onError(agentSessionId,
        new AgentMuxError('The ACP Activity observation exceeded its retained window.', 'AGENT_ACP_OBSERVATION_GAP'), evidence)
      return
    }
    if (event.type === 'permission-settled' || event.type === 'question-settled') {
      if (bound.nativeProviderId === undefined) return
      const pending = bound.pendingInteraction
      if (pending?.request.id === event.requestId) {
        await this.settleInteraction(agentSessionId, bound, pending)
        // ACP actors publish this only after writing the reply. RPC actors can also
        // settle a question natively (for example, on timeout) without writing a reply.
        if (evidence.source === 'acp') pending.resolveCompletion()
      } else {
        const queued = bound.interactionQueue.findIndex(item => item.request.id === event.requestId)
        if (queued !== -1) bound.interactionQueue.splice(queued, 1)
        else await this.callbacks.onRetainedInteractionSettled?.(agentSessionId, event.requestId, evidence)
      }
      return
    }
    if (event.type !== 'permission' && event.type !== 'question') {
      await this.callbacks.onEvent(agentSessionId, event, evidence, bound.lifetime.signal)
      if (event.type === 'native-session' && (event.sessionId !== previousNativeSessionId || bound.nativeTranscriptPath !== previousTranscript)) {
        await this.callbacks.onNativeHandle(agentSessionId, this.nativeHandle(bound), evidence, bound.lifetime.signal)
      }
      return
    }

    const managedId = bound.nativeProviderId === undefined ? undefined : event.requestId
    if (managedId && (bound.pendingInteraction?.request.id === managedId || bound.interactionQueue.some(pending => pending.request.id === managedId))) return
    const identity = { id: managedId ?? mintObjectId(), agentSessionId, evidence }
    const request: AgentMuxInteractionRequest = event.type === 'question' ? {
      ...identity, kind: 'question',
      ...(event.nativeToolCallId === undefined ? {} : { nativeToolCallId: event.nativeToolCallId }),
      ...('canDecline' in event && event.canDecline ? { canDecline: event.canDecline } : {}),
      questions: 'questions' in event ? structuredClone(event.questions)
        : [{ id: event.nativeToolCallId, prompt: event.title, options: event.options.map(option => ({ ...option })) }]
    } : {
      ...identity, kind: 'permission', title: event.title, options: event.options.map(option => ({ ...option })),
      ...(event.nativeToolCallId === undefined ? {} : { nativeToolCallId: event.nativeToolCallId }),
      ...(event.toolName !== undefined ? { toolName: event.toolName } : {}),
      ...(event.toolInput !== undefined ? { toolInput: event.toolInput } : {})
    }
    const pending = this.queueInteraction(bound, request, event)
    if (bound.pendingInteraction === pending) await this.publishInteraction(agentSessionId, bound, pending)
  }

  private async publishInteraction(agentSessionId: string, bound: BoundAcpSession, pending: PendingAcpInteraction): Promise<void> {
    pending.publicationFailed = false
    try {
      if (pending.event.type === 'permission') await this.callbacks.onEvent(agentSessionId,
        { ...pending.event, requestId: pending.request.id }, pending.request.evidence, bound.lifetime.signal)
      await this.callbacks.onInteraction(pending.request, bound.lifetime.signal)
      if (this.interactionTarget(pending.request)?.pending !== pending)
        throw new AgentMuxError('The original ACP interaction callback is unavailable.', 'AGENT_INTERACTION_UNCONFIRMED')
      pending.ready = true
      this.dispatchInteraction(agentSessionId, bound, pending)
    } catch (error) {
      pending.publicationFailed = true
      if (pending.responded && !pending.delivery) {
        pending.responded = false
        delete pending.response
        pending.rejectCompletion(error)
        Object.assign(pending, interactionCompletion())
      }
      throw error
    }
  }

  private dispatchInteraction(agentSessionId: string, bound: BoundAcpSession, pending: PendingAcpInteraction): void {
    const response = pending.response
    if (!pending.ready || !response || pending.delivery) return
    const controller = new AbortController()
    // Install custody before invoking the adapter, which may synchronously emit.
    const custody = { controller, finished: Promise.resolve() }
    pending.delivery = custody
    custody.finished = (async () => {
      let abort!: () => void
      const cancelled = new Promise<never>((_resolve, reject) => {
        abort = () => reject(controller.signal.reason)
        controller.signal.addEventListener('abort', abort, { once: true })
      })
      try {
        const { requestId } = pending.event
        let delivery: Promise<void>
        if (response.kind === 'permission') delivery = bound.binding.respondPermission(requestId, response.decision, controller.signal)
        else if (pending.event.type === 'question' && 'questions' in pending.event) {
          const reply: AgentMuxNativeQuestionDecision = response.outcome === 'answered'
            ? { outcome: 'answered', answers: response.answers } : { outcome: response.outcome }
          delivery = bound.binding.respondQuestion!(requestId, reply, controller.signal)
        } else {
          const optionId = response.outcome === 'answered' ? response.answers[0]?.optionId : undefined
          delivery = bound.binding.respondPermission(requestId, optionId === undefined ? { outcome: 'cancelled' }
            : { outcome: 'selected', optionId }, controller.signal)
        }
        await Promise.race([delivery, cancelled])
        await this.settleInteraction(agentSessionId, bound, pending)
        pending.resolveCompletion()
      } catch (error) {
        // The original decision may have applied. Keep its request and unknown
        // completion; neither an observer failure nor another event retries it.
        pending.rejectCompletion(error)
        if (bound.nativeProviderId !== undefined && bound.lifetime.signal.aborted) return
        await this.callbacks.onError(agentSessionId, error, { ...pending.request.evidence, observedAt: Date.now() })
      } finally {
        controller.signal.removeEventListener('abort', abort)
      }
    })()
    void custody.finished.catch(() => {})
  }

  private async settleInteraction(agentSessionId: string, bound: BoundAcpSession, pending: PendingAcpInteraction): Promise<void> {
    pending.settlement ??= (async () => {
      await this.callbacks.onInteractionSettled(pending.request)
      if (bound.pendingInteraction !== pending) return
      const next = bound.interactionQueue.shift()
      bound.pendingInteraction = next ?? null
      if (next && this.bindings.get(agentSessionId) === bound) {
        const published = bound.eventTail.catch(() => {}).then(() => this.publishInteraction(agentSessionId, bound, next))
        bound.eventTail = published.catch(error => this.callbacks.onError(agentSessionId, error, next.request.evidence))
        void bound.eventTail.catch(() => {})
      }
    })()
    await pending.settlement
  }

  private queueInteraction(
    bound: BoundAcpSession,
    request: AgentMuxInteractionRequest,
    event: Extract<AgentMuxAcpEvent, { type: 'permission' | 'question' }>
  ): PendingAcpInteraction {
    const state: PendingAcpInteraction = {
      request,
      event: structuredClone(event),
      ...interactionCompletion(),
      responded: false,
      ready: false,
      publicationFailed: false
    }
    if (bound.pendingInteraction) bound.interactionQueue.push(state)
    else bound.pendingInteraction = state
    return state
  }
}
