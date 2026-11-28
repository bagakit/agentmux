import { AgentMuxError } from './errors.js'
import type {
  AgentHookReceipt,
  AgentMuxAcpEvent,
  AgentMuxAgentSession,
  AgentMuxClientEvent,
  AgentMuxClientEventListener,
  AgentMuxClientEventListenerOptions,
  AgentMuxEvidence,
  AgentMuxInteractionRequest,
  AgentMuxObservationOrigin,
  AgentMuxRun,
  AgentMuxRunDataEvent,
  AgentMuxRunExitEvent,
  AgentMuxNativeService,
  AgentTimelineCommit,
  NormalizedHookEvent
} from './types.js'

function runRef(value: { runId: string }) {
  return { runId: value.runId }
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  )
}

function reportConsole(error: unknown): void {
  try { console.error(error) } catch { /* Diagnostic sinks cannot take over healthy publication. */ }
}

function conversationSourceSession(event: AgentMuxClientEvent): string | undefined {
  if (event.type === 'agent-input') return event.receipt.key.agentSessionId
  if (event.type === 'agent-timeline' || event.type === 'agent-error' && event.code === 'AGENT_INPUT_CONVERSATION_UNCONFIRMED') return event.agentSessionId
  if (event.type === 'process-state' && event.state === 'exited') return event.agentSessionId
  if (event.type === 'agent-session' && event.session.continuity?.supervision?.reason === 'frontend-backend-ended') return event.session.agentSessionId
  return undefined
}

export class AgentMuxClientEventPublisher {
  private readonly listeners = new Map<(event: AgentMuxClientEvent) => unknown, AgentMuxClientEventListenerOptions>()
  private readonly statusListeners = new Map<(event: AgentMuxClientEvent) => unknown, AgentMuxClientEventListenerOptions>()
  private readonly conversationSourceListeners = new Map<string, Map<(event: AgentMuxClientEvent) => unknown, AgentMuxClientEventListenerOptions>>()
  private readonly runListeners = new Map<string, Map<(event: AgentMuxClientEvent) => unknown, AgentMuxClientEventListenerOptions>>()
  private readonly sessionListeners = new Map<string, Map<(event: AgentMuxClientEvent) => unknown, AgentMuxClientEventListenerOptions>>()
  private publishingDiagnostic = false
  get hasEventListeners(): boolean { return this.listeners.size > 0 || this.runListeners.size > 0 }

  /** Low-frequency owner facts; these listeners never join ordered-byte dispatch. */
  onStatusEvent<Result>(listener: AgentMuxClientEventListener<Result>, options: AgentMuxClientEventListenerOptions = {}): () => void {
    this.statusListeners.set(listener, options)
    return () => { this.statusListeners.delete(listener) }
  }

  onEvent<Result>(listener: AgentMuxClientEventListener<Result>, options: AgentMuxClientEventListenerOptions = {}, initial?: () => AgentMuxClientEvent | undefined): () => void {
    const registration = { ...options }
    this.listeners.set(listener, registration)
    if (initial) queueMicrotask(() => {
      if (this.listeners.get(listener) !== registration) return
      const event = initial()
      if (event) this.deliver(event, [[listener, registration]])
    })
    return () => { this.listeners.delete(listener) }
  }

  /** Index exact Run consumers before dispatch; unrelated bytes never visit them. */
  onRunEvent<Result>(runId: string, listener: AgentMuxClientEventListener<Result>, options: AgentMuxClientEventListenerOptions = {}): () => void {
    const listeners = this.runListeners.get(runId) ?? new Map()
    listeners.set(listener, options); this.runListeners.set(runId, listeners)
    return () => { listeners.delete(listener); if (!listeners.size) this.runListeners.delete(runId) }
  }

  /** Exact Session metadata only; unrelated Sessions and ordered bytes never visit these readers. */
  onSessionEvent<Result>(agentSessionId: string, listener: AgentMuxClientEventListener<Result>): () => void {
    const listeners = this.sessionListeners.get(agentSessionId) ?? new Map()
    listeners.set(listener, {}); this.sessionListeners.set(agentSessionId, listeners)
    return () => { listeners.delete(listener); if (!listeners.size) this.sessionListeners.delete(agentSessionId) }
  }

  /** Original Conversation source notifications, indexed before dispatch to unrelated Consumers. */
  onConversationSourceEvent<Result>(agentSessionId: string, listener: AgentMuxClientEventListener<Result>): () => void {
    const listeners = this.conversationSourceListeners.get(agentSessionId) ?? new Map()
    listeners.set(listener, {}); this.conversationSourceListeners.set(agentSessionId, listeners)
    return () => { listeners.delete(listener); if (!listeners.size) this.conversationSourceListeners.delete(agentSessionId) }
  }

  dispose(): void {
    this.listeners.clear()
    this.statusListeners.clear()
    this.conversationSourceListeners.clear()
    this.runListeners.clear()
    this.sessionListeners.clear()
  }

  publish(event: AgentMuxClientEvent): void {
    const listeners = event.type === 'agent-error' || event.type === 'connection-state' || event.type === 'connection-observation' || event.type === 'agent-session' || event.type === 'session-observation-state'
      ? [...this.listeners, ...this.statusListeners] : [...this.listeners]
    this.deliver(event, listeners)
    const runId = 'run' in event && event.run ? event.run.runId : undefined
    if (runId) this.deliver(event, [...(this.runListeners.get(runId) ?? [])])
    if (event.type === 'agent-session') this.deliver(event, [...(this.sessionListeners.get(event.session.agentSessionId) ?? [])])
    const sourceSession = conversationSourceSession(event)
    if (sourceSession) this.deliver(event, [...(this.conversationSourceListeners.get(sourceSession) ?? [])])
  }

  /** A registration-local observation failure does not invalidate other readers. */
  publishTo(listener: (event: AgentMuxClientEvent) => unknown, event: AgentMuxClientEvent): void {
    const options = this.listeners.get(listener)
    if (options) this.deliver(event, [[listener, options]])
  }

  private deliver(event: AgentMuxClientEvent, listeners: Array<[(event: AgentMuxClientEvent) => unknown, AgentMuxClientEventListenerOptions]>): void {
    const failures: AgentMuxError[] = []
    for (const [listener, options] of listeners) {
      let failure: AgentMuxError | undefined
      try {
        const result = listener(event)
        if (isPromiseLike(result)) {
          // Own no async queue and contain rejection from callers that bypass the type contract.
          void Promise.resolve(result).catch(() => {})
          failure = new AgentMuxError('This event Consumer returned a Promise and was detached. Agent and Runtime capabilities remain available. Move async work into a Consumer-owned bounded queue, then explicitly subscribe again.', 'CLIENT_EVENT_LISTENER_ASYNC')
        }
      } catch {
        // A synchronous Consumer failure is local to this event; retain its subscription.
        continue
      }
      if (!failure) continue
      this.listeners.delete(listener)
      this.statusListeners.delete(listener)
      const runId = 'run' in event && event.run ? event.run.runId : undefined
      if (runId) { const scoped = this.runListeners.get(runId); scoped?.delete(listener); if (!scoped?.size) this.runListeners.delete(runId) }
      if (event.type === 'agent-session') { const sid = event.session.agentSessionId, scoped = this.sessionListeners.get(sid); scoped?.delete(listener); if (!scoped?.size) this.sessionListeners.delete(sid) }
      const sourceSession = conversationSourceSession(event)
      if (sourceSession) { const scoped = this.conversationSourceListeners.get(sourceSession); scoped?.delete(listener); if (!scoped?.size) this.conversationSourceListeners.delete(sourceSession) }
      failures.push(failure)
      // Report directly to this Consumer even when it is the only subscriber. Reporting
      // itself cannot take over publication or create an unhandled rejected Promise.
      try {
        if (!options.onError) reportConsole(failure)
        else {
          const result = (options.onError as (error: AgentMuxError) => unknown)(failure)
          if (isPromiseLike(result)) void Promise.resolve(result).catch(error => { reportConsole(error) })
        }
      } catch (error) { reportConsole(error) }
    }
    if (this.publishingDiagnostic || !failures.length) return
    this.publishingDiagnostic = true
    try {
      for (const failure of failures) this.publish({ type: 'agent-error', code: failure.code,
        message: failure.message, evidence: { source: 'agentmux', observedAt: Date.now() } })
    } finally { this.publishingDiagnostic = false }
  }

  publishRunState(run: AgentMuxRun, agentSessionId?: string, observationOrigin?: AgentMuxObservationOrigin): void {
    this.publish({
      type: 'process-state',
      ...(observationOrigin ? { observationOrigin } : {}),
      ...(agentSessionId === undefined ? {} : { agentSessionId }),
      run: runRef(run),
      state: run.state,
      pid: run.pid,
      ...(run.exitCode === undefined ? {} : { exitCode: run.exitCode }),
      ...(run.exitSignal === undefined ? {} : { exitSignal: run.exitSignal }),
      evidence: {
        source: 'run-process',
        observedAt: run.observedAt,
        run: runRef(run)
      }
    })
    if (run.nativeService !== null) this.publishRunService(run, run.nativeService, run.observedAt, agentSessionId)
  }

  publishRunService(run: { runId: string }, nativeService: AgentMuxNativeService, observedAt: number, agentSessionId?: string): void {
    const evidence: AgentMuxEvidence = { source: 'run-process', observedAt, run: runRef(run) }
    const scope = agentSessionId === undefined ? {} : { agentSessionId }
    this.publish({ type: 'run-service', ...scope, run: runRef(run), nativeService, evidence })
    const unavailable = nativeService.owner.type === 'stopped' && nativeService.owner.reason !== 'historical' ||
      nativeService.output.type === 'unavailable' && nativeService.output.reason !== 'historical' ||
      nativeService.input.phase.type === 'unavailable' && nativeService.input.phase.reason !== 'historical'
    if (unavailable) this.publish({
      type: 'agent-error', ...scope, code: 'CTXMUX_NATIVE_SERVICE_UNAVAILABLE',
      message: `Run ${run.runId} native service cannot fully serve: owner=${nativeService.owner.type}, output=${nativeService.output.type}, input=${nativeService.input.phase.type}. These facts do not confirm child exit or input delivery. Keep this Run and restore the unavailable lane; inspect the original input result before sending more bytes and do not replay unconfirmed input.`,
      evidence
    })
    if (nativeService.terminalFault) this.publish({
      type: 'agent-error', ...scope, code: 'CTXMUX_TERMINAL_DERIVED_FAULT',
      message: `Run ${run.runId} terminal view failed during ${nativeService.terminalFault.stage} at output byte ${nativeService.terminalFault.throughByte}. Original output and child lifecycle remain independent. Keep this Run and read original output; reattach the terminal view after its derived service is restored.`,
      evidence: { ...evidence, source: 'terminal-output' }
    })
  }

  publishRunEvent(
    event: AgentMuxRunDataEvent | AgentMuxRunExitEvent,
    agentSession?: Pick<AgentMuxAgentSession, 'agentSessionId'>
  ): void {
    if (event.type === 'data') {
      const evidence: Extract<AgentMuxClientEvent, { type: 'terminal-output' }>['evidence'] = {
        source: 'terminal-output',
        observedAt: Date.now(),
        run: runRef(event),
        outputByteRange: { startByte: event.startByte, endByte: event.endByte }
      }
      this.publish({
        type: 'terminal-output',
        ...(agentSession ? { agentSessionId: agentSession.agentSessionId } : {}),
        run: runRef(event),
        ...(event.terminalReplies ? { terminalReplies: event.terminalReplies } : {}),
        dataBytes: event.dataBytes,
        data: event.data,
        evidence
      })
      return
    }
    this.publish({
      type: 'process-state',
      ...(agentSession ? { agentSessionId: agentSession.agentSessionId } : {}),
      run: runRef(event),
      state: 'exited',
      pid: event.pid,
      exitCode: event.exitCode,
      ...(event.exitSignal === undefined ? {} : { exitSignal: event.exitSignal }),
      evidence: {
        source: 'run-process',
        observedAt: event.observedAt,
        run: runRef(event)
      }
    })
  }

  publishHook(
    session: AgentMuxAgentSession,
    normalized: NormalizedHookEvent,
    receipt: AgentHookReceipt
  ): void {
    const evidence: AgentMuxEvidence = {
      source: 'native-hook',
      observedAt: normalized.status.observedAt,
      run: { ...session.run },
      hookReceiptId: receipt.id
    }
    this.publish({
      type: 'agent-status',
      agentSessionId: session.agentSessionId,
      state: normalized.semanticState,
      detail: normalized.eventName,
      evidence
    })
  }

  publishTimeline(commit: AgentTimelineCommit, evidence: AgentMuxEvidence, sourceHostId: string): void {
    if (!commit.changed) return
    this.publish({
      type: 'agent-timeline',
      agentSessionId: commit.agentSessionId,
      revision: commit.revision,
      mutation: commit.mutation,
      sourceHostId,
      stream: structuredClone(commit.stream),
      position: { ...commit.position },
      evidence
    })
  }

  publishAcp(
    agentSessionId: string,
    event: AgentMuxAcpEvent,
    evidence: AgentMuxEvidence
  ): void {
    if (event.type === 'status') {
      this.publish({
        type: 'agent-status',
        agentSessionId,
        state: event.state,
        ...(event.detail === undefined ? {} : { detail: event.detail }),
        evidence
      })
      return
    }
  }

  publishInteraction(request: AgentMuxInteractionRequest): void {
    this.publish({ type: 'interaction', request: structuredClone(request) })
  }
}
