import type { AgentMuxRunAttachmentRequest, AgentMuxRunReplayPage } from './types.js'
import { rawReplayPage } from './ctxmux-replay-gap.js'
import { HostedAttachmentOpening, type HostedAttachment } from './hosted-attachment-transfer.js'
import { parseCreationInspection } from './agent-creation-inspection.js'
import { parseCreationResolveInput } from './agent-creation-resolution.js'
import { parseTerminalCreationRetire, parseTerminalCreationInspect, parseTerminalCreationInspection } from './terminal-creation.js'
import { parseAgentSessionTierInput, parseAgentSessionTierResult, type AgentSessionTierInput, parseAgentSessionRecordInspection, parseAgentSessionRecordReceipt, parseAgentSessionRecordDeletionEvent, type AgentSessionRecordInput, type AgentSessionRecordDeleteInput } from './agent-session-record.js'
import { parseAgentSessionUsagePage, type AgentSessionUsageInput } from './agent-session-usage.js'
import { parseCreationContinueInput, parseCreationContinueReceipt } from './agent-creation-continue.js'
import { parseMessageFieldPage } from './agent-message-field.js'
import { parseAgentInputResourceRead, parseAgentInputResourceResult } from './agent-input-resource.js'
import { parseReadingDiagnosticSourceRead, parseReadingDiagnosticSourceFind, type ReadingDiagnosticExactTarget, type ReadingDiagnosticFindParams } from './reading-diagnostic-query.js'
import { parseStartupDiagnosticRead, type AgentStartupDiagnosticExactTarget, type AgentStartupDiagnosticRecentTarget } from './startup-diagnostic.js'
import { parseAgentInputChangesPage } from './agent-input-changes.js'
import { validateAgentPromptClaimQuery } from './agent-prompt-condition.js'
import { parseAgentInputMailboxPage } from './agent-input-mailbox-codec.js'
import { parseAgentContinuityControlInput, parseAgentContinuityControlResult } from './agent-session-recovery/control-contract.js'
import { parseTerminalRecoveryInput, parseTerminalRecoveryResult } from './terminal-recovery.js'
import { parseLifecycleDiagnosticEvent } from './lifecycle-diagnostic.js'
import { parseConversationViewReleaseResult, parseConversationCheckpointPage, parseConversationReadPage, parseConversationChangesPage, parseConversationWatchOpening, parseConversationObservation, type ConversationRef } from './conversation.js'
import { conversationPageRelease, opensConversationView, type ConversationTimelineReadInput, type ConversationChangesInput } from './conversation-changes.js'
import { parseConversationSnapshotResult, type ConversationSnapshotInput, type ConversationSnapshotReleaseInput } from './conversation-snapshot.js'
import { parseNativeConversationCheckpoint, parseNativeConversationChangesPage } from './session-history-changes.js'
import { sanitizeInputObservationArguments } from './performance-diagnostics.js'
import { dequal } from 'dequal'
import { parseControlEndpointState } from './control-endpoint-state.js'
import { randomClientRequestId } from './client-request-id.js'
import { AgentMuxError } from './errors.js'
import { hostedPromptOpening, interruptedOwnerRead, promptOpening, type PromptOpening } from './hosted-prompt-opening.js'
import { observeRead } from './observation-read.js'
import { AgentMuxClientEventPublisher } from './client-event-publisher.js'
import type { AgentMuxClientEvent, AgentMuxClientEventListener, AgentMuxClientEventListenerOptions, AgentMuxAgentSession, AgentMuxRunRef,
  AgentSessionHistoryObservation, AgentSessionHistoryObservationHandle, AgentSessionHistoryObservationOptions } from './types.js'
import { matchesHostedRun, AGENTMUX_HOSTED_METHODS, type AgentMuxRuntimeOwnerIdentity, type AgentMuxHostedClient, type AgentMuxHostedRpcPort,
  type AgentMuxHostedBootstrap, type AgentMuxHostedMethod, type AgentMuxHostedInvocation, type AgentMuxHostedRpcTraffic,
  type AgentMuxHostedSubscription, type AgentMuxRuntimeFence, type AgentMuxHostedForwardRpc, type AgentMuxHostedSubscribeRpc,
  type AgentMuxHostedAttachmentTarget, type AgentMuxHostedRelayRecheck, type AgentMuxHostedStreamValue } from './hosted-client-contract.js'
import { decodeHostedValue, encodeHostedValue, AgentMuxHostedTransferReader, parseHostedBootstrap, parseHostedMessageQueuePath, parseHostedAgentSessionRead, parseHostedRuntimeOwnerIdentity, parseHostedNativeConnection, parseHostedMessageEvent } from './hosted-value.js'
import { parseHostEnvironment, parseHostEnvironmentSelector, parseSelectedHostEnvironment, type AgentMuxHostEnvironmentSelector } from './host-environment.js'
import { parseRemoteTransportObservation } from './remote-transport-observation.js'
import { parseSessionHistoryResourceOptions, parseSessionHistoryResourceReadResult } from './session-history-resource.js'
import { parseOutputGapEvidence } from './output-gap-evidence.js'
import { createHostedOutputObservation } from './hosted-output-observer.js'
import { hostedAgentSessionSummary, hostedSessionIds, projectHostedSessionEvent, type AgentMuxHostedSessionProjection } from './hosted-session-summary.js'
import { parseAgentSessionHistoryReadPage, type AgentSessionHistoryReadInput } from './session-history-read-codec.js'

function isAbortSignal(value: unknown): value is AbortSignal {
  return typeof AbortSignal !== 'undefined' && value instanceof AbortSignal
}

/** A consumer connection to the Host. Disposing this object never owns the Core or a Run. */
export async function connectHostedAgentMux<P extends AgentMuxHostedSessionProjection = 'full'>(options: {
  rpc: AgentMuxHostedRpcPort; consumerId?: string;
  /** False opens the complete directory in the background; exact reads independently confirm their control owner. Default waits for the complete directory. */
  waitForReady?: boolean; expectedStorePath?: string;
  sessions?: P
  agentSessionIds?: readonly string[]
  /** Skip the initial whole-Host observation. Exact Run/control calls connect only their original scope; explicit connect() still opens the general observation. */
  connectOnDemand?: boolean
  expectedRuntimeId?: string; forwardRpc?: AgentMuxHostedForwardRpc; subscribeRpc?: AgentMuxHostedSubscribeRpc
  recheckRelayReader?: () => Promise<AgentMuxHostedRelayRecheck>
}): Promise<AgentMuxHostedClient<P>> {
  const consumerId = options.consumerId ?? randomClientRequestId(), rpc = options.rpc
  const sessionProjection = options.sessions ?? 'full', selectedSessionIds = hostedSessionIds(options.agentSessionIds)
  const publisher = new AgentMuxClientEventPublisher()
  // This consumer owns reply/observation readers, never an admitted durable operation.
  const observationLifetime = new AbortController()
  const observationSignal = (signal?: AbortSignal): AbortSignal => signal
    ? AbortSignal.any([observationLifetime.signal, signal]) : observationLifetime.signal
  const publicReaders = new Set<AgentMuxHostedSubscription>()
  const publicOpenings = new Set<AbortController>()
  let publicReaderEpoch = 0
  type Discovery = { request: { expectedRuntimeId?: string }; flight: Promise<void> }
  let controlOwner: AgentMuxRuntimeOwnerIdentity | undefined, controlConnecting: Discovery | undefined, controlEpoch = 0
  let controlDiscovery: AbortController | undefined
  let controlOwnerRejected = false
  let runtimePreparing: Promise<unknown> | undefined
  const matchesControlOwner = (owner: AgentMuxRuntimeFence) =>
    controlOwner?.runtimeId === owner.runtimeId && controlOwner.ownerInstanceId === owner.ownerInstanceId
  const acceptOwner = (owner: AgentMuxRuntimeOwnerIdentity): void => {
    if (controlOwner && !matchesControlOwner(owner)) controlEpoch++
    controlOwner = structuredClone(owner)
    controlOwnerRejected = false
  }
  let endpointState: Extract<AgentMuxClientEvent, { type: 'control-endpoint-state' }> | undefined
  let bootstrap: AgentMuxHostedBootstrap | undefined, stream: AgentMuxHostedSubscription | undefined
  // The retained directory owns the records and their order. Point reads use only positions.
  const sessionPositions = new Map<string, number>()
  const indexSessions = (sessions: readonly AgentMuxAgentSession[]): void => {
    sessionPositions.clear()
    sessions.forEach((session, index) => {
      if (!sessionPositions.has(session.agentSessionId)) sessionPositions.set(session.agentSessionId, index)
    })
  }
  let connecting: Promise<void> | undefined, disposed = false, retry: ReturnType<typeof setTimeout> | undefined
  let observationEnabled = true
  let directoryObservation: AbortController | undefined
  let reconnectDelay = 100
  let reconnectAttempts = 0
  let eventEpoch = 0
  type HistoryRead = {
    id: string; listener(value: AgentSessionHistoryObservation): void; options: AgentSessionHistoryObservationOptions
    source?: AgentSessionHistoryObservationHandle['source']; stream?: AgentMuxHostedSubscription
    epoch: number; disposed: boolean; retryDelay: number
    retry?: ReturnType<typeof setTimeout>; acquiring?: Promise<void>; abort?: () => void
  }
  const histories = new Set<HistoryRead>()
  const outputs = new Set<ReturnType<typeof createHostedOutputObservation>>()
  type Reading = { run: AgentMuxRunRef; afterByte: number; view: 'raw' | 'terminal'; target: AgentMuxHostedAttachmentTarget;
    stream: AgentMuxHostedSubscription; recovering?: Promise<void>; automaticRecoveryAttempted?: boolean; unavailable?: { code: string; message: string } }
  const attached = new Map<string, Reading>()
  let relayReadingsAwaitingEvents: Map<string, Reading> | undefined
  const fence = (): AgentMuxRuntimeFence => {
    if (!controlOwner) throw new AgentMuxError('Confirm the original semantic owner before another Runtime intent.', 'RUNTIME_UNAVAILABLE')
    return { runtimeId: controlOwner.runtimeId, ownerInstanceId: controlOwner.ownerInstanceId }
  }
  const discoverControlOwner = async (request: Discovery['request'], signal: AbortSignal, prompt?: PromptOpening): Promise<AgentMuxRuntimeOwnerIdentity> => {
    const previous = controlOwner
    try {
      // A prompt may bound its own handshake. A shared owner read itself
      // always ends after one attempt, independent of the initiating consumer.
      const discovery = await rpc.call('runtime.owner.identity', request, { signal, ...(prompt && { [promptOpening]: async () => false }) })
      return parseHostedRuntimeOwnerIdentity(discovery.owner)
    } catch (error) {
      // A failed control identity read differs from a failed observation lease.
      // Keep its exact fence; a late failure cannot revoke a newer confirmed owner.
      if (!disposed && !signal.aborted && previous && controlOwner === previous) controlOwner = { ...previous, availability: 'unverified' }
      throw error
    }
  }
  const observeDiscovery = async ({ request, flight }: Discovery, prompt?: PromptOpening): Promise<void> => {
    try { await flight }
    catch (error) {
      const retry = prompt?.[promptOpening]
      if (!retry || !interruptedOwnerRead(request) || !await retry(error) || !interruptedOwnerRead(request)) throw error
      await connectControl(false, prompt)
    }
  }
  const connectControl = async (refresh = false, prompt?: PromptOpening): Promise<void> => {
    if (disposed) throw new AgentMuxError('Hosted consumer is disposed.', 'CONTROL_CANCELLED')
    if (controlOwner && !refresh && !controlOwnerRejected) return
    if (controlConnecting) return observeDiscovery(controlConnecting, prompt)
    const epoch = controlEpoch, previous = controlOwner, controller = new AbortController()
    controlDiscovery = controller
    const expectedRuntimeId = options.expectedRuntimeId ?? previous?.runtimeId ?? bootstrap?.owner.runtimeId
    const request = expectedRuntimeId === undefined ? {} : { expectedRuntimeId }
    const flight: Promise<void> = (async () => {
      const discovered = await discoverControlOwner(request, observationSignal(controller.signal), prompt)
      // A concurrent request can reject the old instance while discovery of its
      // replacement is in flight. That refusal invalidates only the old fence.
      const replacesRejected = controlOwnerRejected && previous && matchesControlOwner(previous) &&
        discovered.runtimeId === previous.runtimeId && discovered.ownerInstanceId !== previous.ownerInstanceId
      if (disposed || controller.signal.aborted || (epoch !== controlEpoch && !replacesRejected))
        throw new AgentMuxError('The original control discovery was released.', 'CONTROL_CANCELLED')
      // A later accepted owner/native observation wins over this older reply.
      if (controlOwner === previous || replacesRejected) acceptOwner(discovered)
    })().finally(() => { if (controlConnecting?.flight === flight) { controlConnecting = undefined; controlDiscovery = undefined } })
    controlConnecting = { request, flight }
    return observeDiscovery(controlConnecting, prompt)
  }
  const rejectControlOwner = (error: unknown, original: AgentMuxRuntimeFence | undefined): void => {
    // Only the original authority's definite refusal invalidates its fence.
    // A directory transport failure cannot revoke a healthy exact control path.
    if (error instanceof AgentMuxError && error.code === 'RUNTIME_OWNER_CHANGED' && original && controlOwner && matchesControlOwner(original)) {
      controlOwner = { ...controlOwner, availability: 'unverified' }
      controlOwnerRejected = true
      controlEpoch++
    }
  }
  const emit = (event: AgentMuxClientEvent): void => {
    event = projectHostedSessionEvent(event, sessionProjection)
    if (event.type === 'agent-session-record-deleted') {
      try { parseAgentSessionRecordDeletionEvent(event) }
      catch {
        // A malformed terminal observation cannot revoke this Host or claim a Session/Run scope.
        publisher.publish({ type: 'agent-error', code: 'CONTROL_PROTOCOL_ERROR',
          message: 'The Host supplied invalid record deletion metadata. Its existing connection and input remain available.',
          evidence: { source: 'agentmux', observedAt: Date.now() } })
        return
      }
    }
    if (event.type === 'agent-message-changed' || event.type === 'agent-message-observation') {
      try { parseHostedMessageEvent(event) }
      catch (error) {
        publisher.publish({ type: 'agent-message-observation', state: 'unavailable', code: 'CONTROL_PROTOCOL_ERROR',
          message: error instanceof Error ? error.message : String(error) })
        return
      }
    }
    if (event.type === 'control-endpoint-state') {
      try {
        const { type: _type, evidence, ...state } = event
        parseControlEndpointState(state)
        if (!evidence || evidence.source !== 'agentmux' || !Number.isSafeInteger(evidence.observedAt) || evidence.observedAt < 0) throw new AgentMuxError('Invalid control publication evidence.', 'CONTROL_PROTOCOL_ERROR')
      } catch {
        publisher.publish({ type: 'agent-error', code: 'CONTROL_PROTOCOL_ERROR', message: 'The Host supplied invalid control endpoint publication evidence. Its existing connection and input remain available.', evidence: { source: 'agentmux', observedAt: Date.now() } })
        return
      }
      endpointState = structuredClone(event)
    }
    if (event.type === 'agent-error' && event.evidence?.outputGap !== undefined) {
      try { parseOutputGapEvidence(event.evidence) }
      catch (error) {
        // Reject this decoded observation without releasing a healthy Host lease.
        // Invalid evidence cannot establish its claimed Session or Run scope.
        publisher.publish({ type: 'agent-error', code: 'CONTROL_PROTOCOL_ERROR',
          message: 'The Host supplied invalid output Gap evidence. Its connection and input remain available; refresh the output observation.',
          evidence: { source: 'agentmux', observedAt: Date.now() } })
        return
      }
    }
    if (event.type === 'run-removed' && bootstrap) {
      // A low-level Run stop does not retire its retained Agent Session. Only the
      // Core's explicit Session retirement fact may remove that durable projection.
      if (event.agentSessionId) {
        bootstrap.sessions = bootstrap.sessions.filter(value => !(
          value.run.runId === event.run.runId && value.agentSessionId === event.agentSessionId))
        indexSessions(bootstrap.sessions)
      }
      attached.delete(event.run.runId)
    }
    if (event.type === 'agent-session' && bootstrap) {
      if (bootstrap.sessionScope) {
        bootstrap.sessionScope.missing = bootstrap.sessionScope.missing.filter(id => id !== event.session.agentSessionId)
        bootstrap.sessionScope.unavailable = bootstrap.sessionScope.unavailable.filter(issue => issue.agentSessionId !== event.session.agentSessionId)
      }
      const id = event.session.agentSessionId, index = sessionPositions.get(id) ?? bootstrap.sessions.length
      bootstrap.sessions[index] = structuredClone(event.session)
      sessionPositions.set(id, index)
    }
    if (event.type === 'terminal-output') {
      const reading = attached.get(event.run.runId)
      if (reading) reading.afterByte = Math.max(reading.afterByte, event.evidence.outputByteRange.endByte)
    }
    publisher.publish(event)
  }
  let sessionObservationState: import('./types.js').AgentMuxHostedSessionObservation['state'] = 'unconfirmed'
  let sessionObservationIssue: import('./types.js').AgentMuxHostedSessionObservation['diagnostic']
  const sessionObservation = (): import('./types.js').AgentMuxHostedSessionObservation => ({
    state: sessionObservationState, hasSnapshot: bootstrap !== undefined,
    ...(sessionObservationIssue ? { diagnostic: { ...sessionObservationIssue } } : {})
  })
  const observeSessions = (state: typeof sessionObservationState, error?: unknown): void => {
    const diagnostic = error === undefined ? undefined : { code: error instanceof AgentMuxError ? error.code : 'RUNTIME_UNAVAILABLE',
      message: `${error instanceof Error ? error.message : String(error)} The complete directory is unconfirmed; exact control and reads retain their original owner. Retry this observation with connect().` }
    if (sessionObservationState === state && dequal(sessionObservationIssue, diagnostic)) return
    sessionObservationState = state; sessionObservationIssue = diagnostic
    emit({ type: 'session-observation-state', observation: sessionObservation(), evidence: { source: 'agentmux', observedAt: Date.now() } })
  }
  const attachmentUnavailable = (reading: Reading, error: unknown, step: string): void => {
    reading.unavailable = { code: error instanceof AgentMuxError ? error.code : 'RUNTIME_ATTACHMENT_UNAVAILABLE',
      message: `${step}: ${error instanceof Error ? error.message : String(error)} This reader stopped after byte ${reading.afterByte}; the original Run is retained. Refresh this observation if independent reread does not recover it.` }
    emit({ type: 'attachment-state', state: 'unavailable', run: reading.run, afterByte: reading.afterByte,
      diagnostic: reading.unavailable,
      ...(reading.target.kind === 'agent-session' ? { agentSessionId: reading.target.agentSessionId } : {}),
      evidence: { source: 'agentmux', observedAt: Date.now(), run: reading.run } })
  }
  const requireBootstrap = (): AgentMuxHostedBootstrap => {
    if (!bootstrap) throw new AgentMuxError('The complete Session/catalog observation is not confirmed. Exact reads remain available; retry this directory with connect().', 'HOSTED_SESSION_OBSERVATION_UNCONFIRMED')
    return bootstrap
  }
  const session = (id: string): AgentMuxAgentSession => {
    if (!stream) throw new AgentMuxError('Session ownership is unverified while its endpoint is unavailable.', 'RUNTIME_UNAVAILABLE')
    const value = requireBootstrap().sessions[sessionPositions.get(id) ?? -1]
    if (!value) throw new AgentMuxError('Unknown Agent Session.', 'UNKNOWN_AGENT_SESSION')
    return structuredClone(value)
  }
  const invoke = async (method: AgentMuxHostedMethod, args: unknown[]): Promise<unknown> => {
    args = sanitizeInputObservationArguments(method, args)
    if (disposed) throw new AgentMuxError('Hosted consumer is disposed.', 'CONTROL_CANCELLED')
    let signal: AbortSignal | undefined, traffic: AgentMuxHostedRpcTraffic | undefined
    let prompt: PromptOpening | undefined, encodedPrompt: AgentMuxHostedInvocation | undefined
    if (method === 'writeAgent' || method === 'pasteAgent' || method === 'writeTerminal' || method === 'writeTerminalBytes') traffic = 'terminal-input'
    if (method === 'submitAgentPrompt' || method === 'replySessionQuestion') {
      const input = args[0] as Parameters<AgentMuxHostedClient[typeof method]>[0]
      // Only this SDK field carries cancellation. Nested data crosses unchanged.
      if (isAbortSignal(input.signal)) {
        const { signal: cancellation, ...value } = input
        signal = cancellation; args = [value, ...args.slice(1)]
      }
      // Enter binds the predecessor instead of using directed admission.
      // Both human paths can repair a failed opening, never a dispatched write.
      const direct = 'prompt' in input
        ? input.expectedCompletionId === undefined && input.expectedRestoredFromRunId === undefined &&
          input.expectedFutureIntent === undefined && input.expectedInputByte === undefined
        : input.externalAction === undefined
      if (direct && input.authorHuman === true) {
        signal?.throwIfAborted()
        traffic = 'prompt-input'
        // Capture the complete intent once, before any asynchronous owner lookup.
        encodedPrompt = encodeHostedValue({ method, args }) as AgentMuxHostedInvocation
        const epoch = controlEpoch
        prompt = hostedPromptOpening(observationSignal(signal), () => epoch === controlEpoch)
      }
    }
    if (method === 'tierAgentSessionRecord') {
      if (options.forwardRpc) throw new AgentMuxError('Change storage on the original local Host.', 'CONTROL_PERMISSION_DENIED')
      args = [parseAgentSessionTierInput(args[0]), ...args.slice(1)]
    }
    const inputProof = method === 'supersededScheduledInputWasUnclaimed' || method === 'promptRecoveryWasUnclaimed' || method === 'hasAgentPromptClaim'
    const scopedRead = method === 'readAgentSession' || method === 'readScheduledPromptHistory' || inputProof || method === 'confirmGoalWorkerBinding' || method === 'readGoalDispatchEvidence'
    const conversationRead = method === 'readAgentConversation' || method === 'readConversationChanges'
    const sourceSignal = scopedRead || conversationRead || method === 'tierAgentSessionRecord' || method === 'conversationCheckpoint' ? (args[1] as { signal?: AbortSignal } | undefined)?.signal
      : method === 'sessionHistorySources' || method === 'agentCreationAuthority' || method === 'runtimeDiagnostics' || method === 'runtimeResourceSnapshot' || method === 'agentSessionResourceSnapshot' || method === 'runningSavedAgentResourceSnapshot'
        ? (args[0] as { signal?: AbortSignal } | undefined)?.signal : undefined
    if (sourceSignal !== undefined && !isAbortSignal(sourceSignal)) throw new AgentMuxError('Source observation requires an AbortSignal.', 'INVALID_AGENT_SESSION_HISTORY_OPTIONS')
    sourceSignal?.throwIfAborted()
    if (method === 'sessionHistoryResource') {
      const request = parseSessionHistoryResourceOptions(args[1])
      args = [args[0], { ...request, source: { ...request.source },
        ...(request.args ? { args: [...request.args] } : {}), ...(request.env ? { env: { ...request.env } } : {}) }, ...args.slice(2)]
    }
    if (method === 'clientPerformanceDiagnostics') {
      if (!stream || !bootstrap) throw new AgentMuxError('Performance owner is not connected.', 'CONTROL_UNAVAILABLE')
    } else {
      // The original service checks every invocation's exact owner fence and
      // prepares Native itself. Live input reuses that fence, rather than adding
      // a second Host round trip before every key. Explicit preparation refreshes.
      await observeRead(connectControl(method === 'connectRuntime', prompt), prompt ? signal : sourceSignal)
    }
    if (method === 'runtimeProjection' && !bootstrap) {
      // Main needs the original Provider declarations to present these Subjects.
      // Their read-only bootstrap does not require the general event lease to open.
      const expected = fence(), epoch = controlEpoch
      const observed = parseHostedBootstrap(await rpc.call('runtime.bootstrap', { consumerId, fence: expected, ...(options.sessions ? { sessions: options.sessions } : {}), ...(selectedSessionIds === undefined ? {} : { agentSessionIds: selectedSessionIds }) }, { signal: observationSignal(sourceSignal) }), sessionProjection, selectedSessionIds)
      if (disposed || epoch !== controlEpoch || controlOwner?.runtimeId !== expected.runtimeId ||
          controlOwner.ownerInstanceId !== expected.ownerInstanceId) throw new AgentMuxError(
        'The original Host changed during its Runtime metadata observation.', 'CONTROL_CANCELLED')
      if (observed.owner.runtimeId !== expected.runtimeId || observed.owner.ownerInstanceId !== expected.ownerInstanceId) throw new AgentMuxError(
        'Runtime bootstrap belongs to another owner.', 'RUNTIME_OWNER_CHANGED')
      if (options.expectedStorePath !== undefined && observed.storePath !== options.expectedStorePath) throw new AgentMuxError(
        'This Host owns a different durable Session Store. The original workbench is retained.', 'CONTROL_OWNER_BUSY')
      // A concurrent event opening may already have newer Session facts. Never replace them.
      if (!bootstrap) {
        bootstrap = { ...structuredClone(observed), owner: structuredClone(controlOwner) }
        indexSessions(bootstrap.sessions)
      }
    }
    let wireArgs = args
    if (scopedRead) { signal = sourceSignal; wireArgs = args.slice(0, 1) }
    // Older owners reject unknown query fields. Never accept an admission-only miss for a waiting input.
    if (method === 'hasAgentPromptClaim') wireArgs = [{ ...validateAgentPromptClaimQuery(args[0]), includeWaiting: true }]
    let hostEnvironmentSelector: AgentMuxHostEnvironmentSelector | undefined
    if (method === 'hostEnvironment') {
      if (args.length > 1) throw new AgentMuxError('Host environment reads accept zero arguments or one exact Agent Session selector.', 'INVALID_CONTROL_REQUEST')
      if (args.length === 1) {
        hostEnvironmentSelector = parseHostEnvironmentSelector(args[0])
        wireArgs = [hostEnvironmentSelector]
      }
    }
    if (method === 'sessionHistorySources' && args[0]) {
      const { signal: cancellation, ...scope } = args[0] as NonNullable<Parameters<AgentMuxHostedClient['sessionHistorySources']>[0]>
      if (isAbortSignal(cancellation)) signal = cancellation
      wireArgs = [scope, ...args.slice(1)]
    }
    if (method === 'clientPerformanceDiagnostics' || method === 'agentCreationAuthority' || method === 'runtimeDiagnostics' || method === 'runtimeResourceSnapshot' || method === 'agentSessionResourceSnapshot' || method === 'runningSavedAgentResourceSnapshot') {
      const options = args[0] as { signal?: AbortSignal } | undefined
      if (isAbortSignal(options?.signal)) { signal = options.signal; wireArgs = [] }
    }
    if (method === 'sessionHistoryPage' || method === 'sessionHistoryResource' || method === 'readAgentSessionHistory' || method === 'readAgentSessionUsage' || method === 'inspectAgentSessionRecord' || method === 'tierAgentSessionRecord' || method === 'deleteAgentSessionRecord' || method === 'sessionHistoryCheckpoint' || method === 'readSessionHistoryChanges' || method === 'conversationCheckpoint' || conversationRead) {
      const input = args[1] as Parameters<AgentMuxHostedClient['sessionHistoryPage']>[1]
      if (input && isAbortSignal(input.signal)) {
        const { signal: cancellation, ...value } = input
        signal = cancellation; wireArgs = [args[0], value, ...args.slice(2)]
      }
    }
    const invocationOwner = controlOwner, ownerFence = fence()
    // Cancelling the transport would discard the only receipt for a newly opened
    // window. Borrowed reads have no such custody and remain interruptible.
    const read = conversationRead ? { ...wireArgs[0] as ConversationTimelineReadInput | ConversationChangesInput } : undefined
    const lifetime = observationSignal(signal)
    const opening = read && opensConversationView(read)
    if (opening) lifetime.throwIfAborted()
    const pending = rpc.call('runtime.invoke', { consumerId, fence: ownerFence,
      invocation: encodedPrompt ?? encodeHostedValue({ method, args: wireArgs }) as AgentMuxHostedInvocation }, {
      signal: opening ? observationLifetime.signal : lifetime, ...(traffic && { traffic }), ...prompt
    }).catch(error => {
      // A definite owner refusal only prepares discovery for a later independent
      // intent. Never replay this invocation, or let an old refusal revoke a newer
      // observed owner. Retain runtimeId to reject a different Runtime at this endpoint.
      rejectControlOwner(error, invocationOwner)
      throw error
    })
    if (read) {
      const result = pending.then(response => {
        const value = decodeHostedValue(response.value)
        return method === 'readAgentConversation' ? parseConversationReadPage(value, read)
          : parseConversationChangesPage(value, read as ConversationChangesInput)
      })
      if (!opening) return result

      // Only a caller that loses its opening to cancellation leaves a receipt
      // to collect. The carrier can retain that one return during replacement.
      try { return await observeRead(result, lifetime) }
      catch (error) {
        if (lifetime.aborted) {
          const returning = result.then(async page => {
            const returned = await rpc.call('runtime.invoke', { consumerId, fence: ownerFence,
              invocation: { method: 'releaseConversationView', args: [conversationPageRelease(page)] }
            }, { signal: observationLifetime.signal })
            const receipt = parseConversationViewReleaseResult(decodeHostedValue(returned.value), page)
            if (receipt.viewId !== page.window.id || receipt.sourceHostId !== page.sourceHostId)
              throw new AgentMuxError('The release receipt names another conversation window or source.', 'CONTROL_PROTOCOL_ERROR')
          })
          if (rpc.retainConversationReturn) rpc.retainConversationReturn(returning)
          else void returning.catch(cause => emit({ type: 'agent-error', code: cause instanceof AgentMuxError ? cause.code : 'CONTROL_UNAVAILABLE',
            message: 'The cancelled conversation window return is unconfirmed. The original Session remains available.',
            evidence: { source: 'agentmux', observedAt: Date.now() } }))
        }
        throw error
      }
    }
    const response = await pending
    if (method === 'connectRuntime') await connectControl(true)
    const decoded = decodeHostedValue(response.value)
    if (inputProof && typeof decoded !== 'boolean')
      throw new AgentMuxError('The original committed input observation is unconfirmed.', 'CONTROL_PROTOCOL_ERROR')
    if (method === 'hostEnvironment') return hostEnvironmentSelector
      ? parseSelectedHostEnvironment(decoded, hostEnvironmentSelector, invocationOwner!.runtimeId)
      : parseHostEnvironment(decoded)
    if (method === 'readAgentMessageQueuePath') return parseHostedMessageQueuePath(decoded)
    if (method === 'inspectAgentCreation') return parseCreationInspection(decoded, wireArgs[0] as string | { createOperationId: string; agentSessionId?: string })
    if (method === 'resolveAgentCreation') return parseCreationInspection(decoded, parseCreationResolveInput(wireArgs[0]))
    if (method === 'continueAgentCreation') return parseCreationContinueReceipt(decoded, parseCreationContinueInput(wireArgs[0]))
    if (method === 'retireTerminalCreation') return parseTerminalCreationInspection(decoded,parseTerminalCreationRetire(wireArgs[0]))
    if (method === 'inspectTerminalCreation') return parseTerminalCreationInspection(decoded, parseTerminalCreationInspect(wireArgs[0]))
    if (method === 'recoverTerminal') return parseTerminalRecoveryResult(decoded, parseTerminalRecoveryInput(wireArgs[0]))
    if (method === 'findAgentStartupDiagnostics') return parseStartupDiagnosticRead(decoded, wireArgs[0] as AgentStartupDiagnosticRecentTarget)
    if (method === 'readAgentStartupDiagnostic') {
      const input = wireArgs[0] as { target: AgentStartupDiagnosticExactTarget; includeRaw?: boolean }
      return parseStartupDiagnosticRead(decoded, input.target, input.includeRaw === true)
    }
    if (method === 'findReadingDiagnostics') return parseReadingDiagnosticSourceFind(decoded, wireArgs[0] as ReadingDiagnosticFindParams)
    if (method === 'readReadingDiagnostic') return parseReadingDiagnosticSourceRead(decoded, wireArgs[0] as ReadingDiagnosticExactTarget)
    if (method === 'readAgentSession' || method === 'readAgentSessionForInspection') return parseHostedAgentSessionRead(decoded, wireArgs[0] as string)
    if (method === 'controlAgentContinuity') return parseAgentContinuityControlResult(decoded, parseAgentContinuityControlInput(wireArgs[0]))
    if (method === 'sessionHistoryResource') {
      const request = parseSessionHistoryResourceOptions(wireArgs[1])
      if (typeof wireArgs[0] !== 'string' || !decoded || typeof decoded !== 'object' || Array.isArray(decoded))
        throw new AgentMuxError('Invalid recorded resource reply.', 'CONTROL_PROTOCOL_ERROR')
      return parseSessionHistoryResourceReadResult(decoded, wireArgs[0], request)
    }
    if (method === 'sessionHistoryCheckpoint') {
      const checkpoint = parseNativeConversationCheckpoint(decoded)
      if (checkpoint.agentSessionId !== wireArgs[0]) throw new AgentMuxError('Checkpoint belongs to another original Session.', 'CONTROL_PROTOCOL_ERROR')
      return checkpoint
    }
    if (method === 'readSessionHistoryChanges') {
      const request = wireArgs[1] as NonNullable<Parameters<AgentMuxHostedClient['readSessionHistoryChanges']>[1]>
      return parseNativeConversationChangesPage(decoded, { hostId: 'local', agentSessionId: wireArgs[0] as string, checkpoint: request.checkpoint,
        ...(request.limit === undefined ? {} : { limit: request.limit }) })
    }
    if (method === 'conversationCheckpoint') return parseConversationCheckpointPage(decoded, wireArgs[0] as ConversationRef)
    if (method === 'releaseConversationView') return parseConversationViewReleaseResult(decoded, wireArgs[0] as ConversationRef)
    if (method === 'listConversationSnapshots' || method === 'releaseConversationSnapshot') return parseConversationSnapshotResult(decoded, wireArgs[0] as ConversationSnapshotInput | ConversationSnapshotReleaseInput)
    if (method === 'readAgentInputResource') return parseAgentInputResourceResult(decoded, parseAgentInputResourceRead(wireArgs[0]))
    if (method === 'readAgentInputChanges') return parseAgentInputChangesPage(decoded, wireArgs[0] as import('./agent-input-changes.js').AgentInputChangesRead)
    if (method === 'readAgentInputMailbox') return parseAgentInputMailboxPage(decoded, wireArgs[0] as import('./agent-input-mailbox.js').AgentInputMailboxRead)
    if (method === 'readAgentSessionUsage') return parseAgentSessionUsagePage(decoded, wireArgs[0] as AgentSessionUsageInput)
    if (method === 'inspectAgentSessionRecord') return parseAgentSessionRecordInspection(decoded, wireArgs[0] as AgentSessionRecordInput)
    if (method === 'tierAgentSessionRecord') return parseAgentSessionTierResult(decoded, wireArgs[0] as AgentSessionTierInput)
    if (method === 'deleteAgentSessionRecord') return parseAgentSessionRecordReceipt(decoded, wireArgs[0] as AgentSessionRecordDeleteInput)
    if (method === 'readAgentSessionHistory') return parseAgentSessionHistoryReadPage(decoded, wireArgs[0] as AgentSessionHistoryReadInput)
    if (method === 'readMessage') {
      const input = wireArgs[0] as import('./agent-message-query.js').AgentMuxMessageReadRequest & { caller?: { agentSessionId: string } }
      if (input.field !== undefined && decoded !== null) return parseMessageFieldPage(decoded, { ...input, field: input.field }, input.caller?.agentSessionId)
    }
    return decoded
  }
  const notifyHistory = (read: HistoryRead, observation: AgentSessionHistoryObservation): void => {
    if (disposed || read.disposed) return
    try { read.listener(observation) } catch { /* A readonly consumer callback cannot control the Host. */ }
  }
  const releaseHistory = (read: HistoryRead): void => {
    if (read.disposed) return
    read.disposed = true; read.epoch++; histories.delete(read)
    if (read.retry) clearTimeout(read.retry)
    if (read.abort) read.options.signal?.removeEventListener('abort', read.abort)
    const watch = read.stream; delete read.stream
    void watch?.dispose().catch(error => { if (!disposed) emit({ type: 'agent-error', agentSessionId: read.id,
      code: 'AGENT_SESSION_HISTORY_RELEASE_UNCONFIRMED', message: `Releasing this original history reader is unconfirmed. Its Session and other readers are retained. ${error instanceof Error ? error.message : String(error)}`,
      evidence: { source: 'agentmux', observedAt: Date.now() } }) })
  }
  const retryHistory = (read: HistoryRead): void => {
    if (disposed || read.disposed || read.retry || read.acquiring) return
    read.retry = setTimeout(() => {
      delete read.retry
      read.retryDelay = Math.min(read.retryDelay * 2, 30_000)
      void openHistory(read).catch(error => {
        notifyHistory(read, { kind: 'unavailable', agentSessionId: read.id,
          ...(read.source ? { source: read.source } : {}), code: 'AGENT_SESSION_HISTORY_CONNECTION_UNCONFIRMED',
          message: `The original history watch is unconfirmed; its existing window is retained. ${error instanceof Error ? error.message : String(error)} Explicitly refresh this source if reconnection does not finish.` })
        retryHistory(read)
      })
    }, read.retryDelay)
    read.retry.unref?.()
  }
  const openHistory = async (read: HistoryRead): Promise<void> => {
    if (read.disposed || disposed) throw new AgentMuxError('History consumer was released.', 'AGENT_SESSION_HISTORY_CANCELLED')
    if (read.stream) return
    if (read.acquiring) return read.acquiring
    const epoch = ++read.epoch, hadSource = read.source !== undefined
    read.acquiring = (async () => {
      let ended = false
      const { signal: cancellation, ...historyOptions } = read.options
      const signal = isAbortSignal(cancellation) ? cancellation : undefined
      const transfer = new AgentMuxHostedTransferReader()
      const watch = await rpc.subscribe('runtime.history-watch', { consumerId, fence: fence(), agentSessionId: read.id,
        options: encodeHostedValue(signal ? historyOptions : read.options) as never }, {
        signal: observationSignal(signal),
        onInitial: value => {
          if (!value.source) throw new AgentMuxError('History watch omitted its exact native source.', 'CONTROL_PROTOCOL_ERROR')
          if (read.source && (read.source.providerId !== value.source.providerId || read.source.nativeSessionId !== value.source.nativeSessionId)) {
            notifyHistory(read, { kind: 'unavailable', agentSessionId: read.id, source: read.source,
              code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED', message: 'The original native history identity changed; the previous window is retained. Explicitly refresh its source.' })
            releaseHistory(read)
            throw new AgentMuxError('Original native history identity changed.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
          }
          read.source = value.source
        },
        onEvent: value => {
          if (read.epoch !== epoch || read.disposed) return
          if (value.type === 'error') throw new AgentMuxError(value.error.message, value.error.code)
          if (value.type === 'snapshot') {
            const received = transfer.accept(value.data) as AgentMuxHostedStreamValue | undefined
            if (received?.kind === 'history') {
              notifyHistory(read, received.observation)
              // A busy/read failure is an observation fact. The Provider still owns the
              // same source watch and may recover on its next exact native event.
              if (received.observation.kind === 'unavailable' && received.observation.code === 'AGENT_SESSION_HISTORY_SOURCE_CHANGED') releaseHistory(read)
            }
          }
        },
        onEnd: error => {
          ended = true
          if (read.epoch !== epoch || read.disposed || disposed) return
          delete read.stream
          notifyHistory(read, { kind: 'unavailable', agentSessionId: read.id,
            ...(read.source ? { source: read.source } : {}), code: 'AGENT_SESSION_HISTORY_CONNECTION_UNCONFIRMED',
            message: `The original native history watch lost its connection. The previous window is retained; reconnection observes the same source. ${error?.message ?? ''}` })
          retryHistory(read)
        }
      })
      if (ended || read.epoch !== epoch || read.disposed || disposed) {
        await watch.dispose()
        throw new AgentMuxError('History consumer closed during watch admission.', 'AGENT_SESSION_HISTORY_CANCELLED')
      }
      read.stream = watch; read.retryDelay = 100
      if (read.retry) { clearTimeout(read.retry); delete read.retry }
      if (hadSource && read.source) notifyHistory(read, { kind: 'invalidated', agentSessionId: read.id, source: read.source })
    })().finally(() => { delete read.acquiring })
    return read.acquiring
  }
  const reconnect = (): void => {
    if (disposed || !observationEnabled || retry || stream) return
    // Retry observation until this consumer is disposed; never replay an invocation.
    retry = setTimeout(() => {
      retry = undefined
      reconnectAttempts++
      void connect().catch(error => { if (error instanceof AgentMuxError && error.code === 'AGENT_CAPABILITY_INVALID') return; reconnectDelay = Math.min(reconnectDelay * 2, 30000); reconnect() })
    }, reconnectDelay)
    retry.unref?.()
  }
  const connect = async (): Promise<void> => {
    if (disposed) throw new AgentMuxError('Hosted consumer is disposed.', 'CONTROL_CANCELLED')
    observationEnabled = true
    if (stream) return
    if (connecting) return connecting
    const opening: Promise<void> = (async () => {
      const previous = bootstrap
      const epoch = ++eventEpoch
      const controller = new AbortController()
      directoryObservation = controller
      let admittedControlEpoch: number | undefined
      let ended = false
      const requireObservation = () => {
        if (disposed) throw new AgentMuxError('Hosted consumer was released during connection admission.', 'CONTROL_CANCELLED')
        if (controller.signal.aborted || ended || epoch !== eventEpoch || admittedControlEpoch !== undefined && admittedControlEpoch !== controlEpoch) throw new AgentMuxError('The original Host observation ended during connection admission. Retained Session metadata is unchanged; reconnect its original Host.', 'CONTROL_UNAVAILABLE')
      }
      try { await connectControl(rpc.needsOwnerRefresh?.()); requireObservation() }
      catch (error) { if (!disposed && epoch === eventEpoch) observeSessions('unavailable', error); throw error }
      const owner = controlOwner!
      admittedControlEpoch = controlEpoch
      const expected = { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId }
      const transfer = new AgentMuxHostedTransferReader()
      let initialSeen = false, transferId = ''
      let resolveInitial!: () => void, rejectInitial!: (error: unknown) => void
      const initialReady = new Promise<void>((yes, no) => { resolveInitial = yes; rejectInitial = no })
      void initialReady.catch(() => {})
      const timer = setTimeout(() => rejectInitial(new AgentMuxError('Runtime initial observation did not complete; the saved workbench is retained.', 'CONTROL_TIMEOUT')), 60_000)
      let acquired: AgentMuxHostedSubscription | undefined
      let releasing: Promise<void> | undefined
      const releaseAcquired = (): Promise<void> => {
        controller.abort()
        if (!acquired) return Promise.resolve()
        // Cache before invoking the transport: dispose may synchronously call onEnd.
        return releasing ??= Promise.resolve().then(() => acquired!.dispose())
      }
      const endObservation = (error: unknown): void => {
        if (ended) return
        ended = true; rejectInitial(error)
        if (epoch !== eventEpoch || disposed) return
        stream = undefined
        observeSessions('unavailable', error)
        // Only this failed observation is released. Retained Sessions and healthy Runs survive.
        void releaseAcquired().catch(error => { if (!disposed && epoch === eventEpoch) observeSessions('unavailable', error) }).finally(reconnect)
      }
      try {
        acquired = await rpc.subscribe('runtime.events', { consumerId, fence: expected, ...(options.sessions ? { sessions: options.sessions } : {}), ...(selectedSessionIds === undefined ? {} : { agentSessionIds: selectedSessionIds }) }, {
          signal: observationSignal(controller.signal),
          onInitial: value => {
            requireObservation()
            if (value.owner.runtimeId !== expected.runtimeId || value.owner.ownerInstanceId !== expected.ownerInstanceId) throw new AgentMuxError('Runtime opening belongs to another owner.', 'CONTROL_PROTOCOL_ERROR')
            transferId = value.transferId
          },
          onEvent: value => {
            if (ended || epoch !== eventEpoch || disposed) return
            try {
              requireObservation()
              if (value.type === 'error') throw new AgentMuxError(value.error.message, value.error.code)
              if (value.type !== 'snapshot') return
              if (!initialSeen && value.data.transferId !== transferId) throw new AgentMuxError('Runtime initial transfer belongs to another observation.', 'CONTROL_PROTOCOL_ERROR')
              const received = transfer.accept(value.data) as AgentMuxHostedStreamValue | undefined
              if (!received) {
                if (!initialSeen && value.data.dataBase64.length > 0) acquired?.noteInitialProgress?.()
                return
              }
              if (received.kind === 'initial') {
                if (initialSeen) throw new AgentMuxError('Runtime repeated its initial observation.', 'CONTROL_PROTOCOL_ERROR')
                const observed = parseHostedBootstrap(received.value, sessionProjection, selectedSessionIds)
                if (observed.owner.runtimeId !== expected.runtimeId || observed.owner.ownerInstanceId !== expected.ownerInstanceId) throw new AgentMuxError('Runtime bootstrap belongs to another owner.', 'CONTROL_PROTOCOL_ERROR')
                if (options.expectedStorePath !== undefined && observed.storePath !== options.expectedStorePath) throw new AgentMuxError('This Host owns a different durable Session Store. The original workbench is retained.', 'CONTROL_OWNER_BUSY')
                bootstrap = structuredClone(observed)
                indexSessions(bootstrap.sessions)
                initialSeen = true
                if (controlOwner === owner) acceptOwner(observed.owner)
                else bootstrap.owner = structuredClone(controlOwner!)
                // The complete validated snapshot already owns this cache. Publish
                // its original order without feeding each entry back into that array.
                for (const retained of bootstrap.sessions) publisher.publish({ type: 'agent-session', session: structuredClone(retained) })
                if (bootstrap.connection) emit(structuredClone(bootstrap.connection))
                resolveInitial()
              } else if (received.kind === 'event') {
                if (!initialSeen) throw new AgentMuxError('Runtime mutation preceded its initial observation.', 'CONTROL_PROTOCOL_ERROR')
                try { parseLifecycleDiagnosticEvent(received.event) }
                catch (error) {
                  // An auxiliary diagnostic cannot revoke this confirmed Host or its healthy readers.
                  emit({ type: 'agent-error', code: 'CONTROL_PROTOCOL_ERROR', message: error instanceof Error ? error.message : String(error),
                    evidence: { source: 'agentmux', observedAt: Date.now() } })
                  return
                }
                if (received.event.type === 'connection-state' || received.event.type === 'connection-observation') {
                  try {
                    if (received.event.type === 'connection-observation' && received.event.state !== 'restored') throw new AgentMuxError('Invalid Runtime recovery progress.', 'CONTROL_PROTOCOL_ERROR')
                    parseHostedNativeConnection({ ...received.event, type: 'connection-state' })
                  }
                  catch (error) {
                    // A damaged observation cannot revoke a confirmed Native or its reader.
                    emit({ type: 'agent-error', code: 'CONTROL_PROTOCOL_ERROR', message: error instanceof Error ? error.message : String(error),
                      evidence: { source: 'agentmux', observedAt: Date.now() } })
                    return
                  }
                }
                if (received.event.type === 'connection-state' && received.event.state !== 'restored') {
                  acceptOwner({ ...controlOwner!, ctxmux: null })
                  bootstrap!.owner = structuredClone(controlOwner!)
                }
                if (received.event.type === 'connection-observation' || received.event.type === 'connection-state' && received.event.state === 'restored') {
                  const restored = parseHostedRuntimeOwnerIdentity(received.owner)
                  if (restored.runtimeId !== expected.runtimeId || restored.ownerInstanceId !== expected.ownerInstanceId) throw new AgentMuxError('Runtime restored facts belong to another semantic owner.', 'RUNTIME_OWNER_CHANGED')
                  // Native may restart while this semantic Host and event lease stay
                  // alive. Publish restored only after its current input fence is visible.
                  acceptOwner(restored)
                  bootstrap!.owner = structuredClone(restored)
                }
                emit(received.event)
              }
            } catch (error) { rejectInitial(error); if (initialSeen) endObservation(error) }
          },
          onEnd: error => endObservation(error ?? new AgentMuxError('Host observation ended.', 'RUNTIME_UNAVAILABLE'))
        })
        await initialReady
        requireObservation()
        if (acquired.confirmInitialObservation) {
          await acquired.confirmInitialObservation()
          requireObservation()
        }
      } catch (error) {
        ended = true
        if (!disposed && epoch === eventEpoch) { rejectControlOwner(error, owner); observeSessions('unavailable', error) }
        await releaseAcquired(); throw error
      }
      finally { clearTimeout(timer) }
      stream = { dispose: releaseAcquired }
      observeSessions('ready')
      reconnectDelay = 100
      reconnectAttempts = 0
      const relayReadings = relayReadingsAwaitingEvents
      relayReadingsAwaitingEvents = undefined
      if (relayReadings) {
        emit({ type: 'connection-state', state: 'restored', observationOrigin: { kind: 'runtime-connection', boundary: 'consumer-core' },
          evidence: { source: 'agentmux', observedAt: Date.now() } })
        // The directory admits the handover. Each output subscription then has its own lifetime.
        void renewRelayAttachments(relayReadings, () => !disposed && admittedControlEpoch === controlEpoch)
      }
      // Metadata and this event lease are ready. Native projection and reattachment are
      // separate cancellable observations; they cannot hold the durable opening hostage.
      const observeProjection = async (): Promise<void> => {
        try {
          // Summary consumers need process facts here, not another all-Session
          // payload through RuntimeProjection after the body-free bootstrap.
          if (selectedSessionIds !== undefined) {
            const available = new Set(bootstrap!.sessions.map(session => session.agentSessionId))
            for (const agentSessionId of selectedSessionIds) {
              if (!available.has(agentSessionId)) continue
              try {
                const response = await rpc.call('runtime.invoke', { consumerId, fence: fence(), invocation: { method: 'runtimeSubject', args: [{ kind: 'agent-session', agentSessionId }] } }, { signal: observationSignal(controller.signal) })
                requireObservation()
                const subject = decodeHostedValue(response.value) as import('./runtime.js').AgentMuxRuntimeSubject
                if (subject.kind !== 'agent' || subject.agentSession.agentSessionId !== agentSessionId || subject.agentSession.run.runId !== subject.run.runId) throw new AgentMuxError('The scoped process observation belongs to another original Session or Run.', 'CONTROL_PROTOCOL_ERROR')
                publisher.publishRunState(subject.run, agentSessionId)
              } catch (error) {
                requireObservation()
                emit({ type: 'agent-error', agentSessionId, code: error instanceof AgentMuxError ? error.code : 'CONTROL_UNAVAILABLE',
                  message: `This original Session metadata is retained; its process observation is unconfirmed. ${error instanceof Error ? error.message : String(error)}`,
                  evidence: { source: 'agentmux', observedAt: Date.now() } })
              }
            }
            return
          }
          const retainedTerminalRunIds = [...attached.values()].flatMap(reading =>
            reading.target.kind === 'agent-session' ? [] : [reading.run.runId])
          const projectionResponse = await rpc.call('runtime.invoke', { consumerId, fence: fence(),
            invocation: { method: sessionProjection === 'summary' ? 'listRuns' : 'runtimeProjection',
              args: [{ retainedTerminalRunIds }] } }, { signal: observationSignal(controller.signal) })
          requireObservation()
          if (sessionProjection === 'summary') {
            const runs = decodeHostedValue(projectionResponse.value) as Awaited<ReturnType<AgentMuxHostedClient['listRuns']>>
            for (const run of runs) publisher.publishRunState(run, run.agentSessionId ?? undefined)
          } else {
            const projection = decodeHostedValue(projectionResponse.value) as Awaited<ReturnType<AgentMuxHostedClient['runtimeProjection']>>
            for (const subject of projection.subjects) publisher.publishRunState(subject.run,
              subject.kind === 'agent' ? subject.agentSession.agentSessionId : undefined)
          }
        } catch (error) {
          requireObservation()
          // Host/Store identity and process observation are separate facts. An unsuccessful read
          // cannot discard the confirmed event lease or withhold writes which the original Core
          // can still validate against the exact Session and Run. Never invent a process-state.
          emit({ type: 'agent-error', code: error instanceof AgentMuxError ? error.code : 'CONTROL_UNAVAILABLE',
            message: `The original Host and Session Store are confirmed; the current process projection is unconfirmed. Session metadata and the saved workbench remain retained. Actual operations are checked by the original Core. Refresh the original Session to confirm process facts. ${error instanceof Error ? error.message : String(error)}`,
            evidence: { source: 'agentmux', observedAt: Date.now() } })
        }
        requireObservation()
        if (previous) {
          // Restore observation only. Never retry an input, Prompt or interaction write after lost ACK.
          for (const reading of [...attached.values()]) {
            requireObservation()
            await reading.recovering
            if (attached.get(reading.run.runId) !== reading || !reading.unavailable) continue
            try {
              const value = await watchAttachment(reading.target, reading.afterByte, reading.view, true, undefined, reading.run.runId)
              if (!attached.has(reading.run.runId)) continue
              requireObservation()
              const observation = 'attachment' in value ? value.attachment : value
              emit({ type: 'terminal-snapshot', ...observation, afterByte: reading.afterByte,
                ...('session' in value ? { agentSessionId: value.session.agentSessionId } : {}) })
            } catch (error) {
              requireObservation()
              if (attached.get(reading.run.runId) !== reading) continue
              attachmentUnavailable(reading, error, 'Restoring the original Run observation did not complete')
            }
          }
          for (const read of histories) {
            requireObservation()
            try { await openHistory(read) }
            catch (error) {
              requireObservation()
              notifyHistory(read, { kind: 'unavailable', agentSessionId: read.id,
                ...(read.source ? { source: read.source } : {}), code: 'AGENT_SESSION_HISTORY_CONNECTION_UNCONFIRMED',
                message: `The original native history watch could not be restored; the previous window remains. ${error instanceof Error ? error.message : String(error)} Explicitly refresh this source.` })
              retryHistory(read)
            }
          }
          requireObservation()
        }
      }
      void observeProjection().catch(error => {
        if (disposed || epoch !== eventEpoch || ended) return
        if (admittedControlEpoch !== controlEpoch) { endObservation(error); return }
        emit({ type: 'agent-error', code: error instanceof AgentMuxError ? error.code : 'CONTROL_UNAVAILABLE',
          message: `An auxiliary Runtime observation failed; the accepted directory and exact controls remain available. ${error instanceof Error ? error.message : String(error)}`,
          evidence: { source: 'agentmux', observedAt: Date.now() } })
      })
    })().finally(() => { if (connecting === opening) connecting = undefined })
    connecting = opening
    return opening
  }
  const openingReaders = new Map<string, object>()
  type PageTarget = { kind: 'run'; runId: string; throughByte: number }
  async function watchAttachment(target: PageTarget, afterByte: number, view: 'raw'): Promise<AgentMuxRunReplayPage>
  async function watchAttachment(target: AgentMuxHostedAttachmentTarget, afterByte: number, view: AgentMuxRunAttachmentRequest,
    refresh?: boolean, operationId?: string, readerKey?: string, mode?: 'replay' | 'relay-renewal'): Promise<HostedAttachment>
  async function watchAttachment(target: AgentMuxHostedAttachmentTarget | PageTarget, afterByte: number, view: AgentMuxRunAttachmentRequest,
    refresh = false, operationId?: string, readerKey?: string, mode?: 'replay' | 'relay-renewal'): Promise<HostedAttachment | AgentMuxRunReplayPage> {
    // Relay renewal has just checked its admitted control epoch. Register this
    // opening before a queued release can overtake it and revive the old reader.
    if (mode !== 'relay-renewal') await connectControl()
    const replayOnly = mode === 'replay' || 'throughByte' in target
    let runId = target.runId
    if (!runId && target.kind !== 'agent-session') throw new AgentMuxError('Attachment requires an exact Run or Session.', 'INVALID_CONTROL_REQUEST')
    let key = readerKey ?? runId ?? `session:${target.kind === 'agent-session' ? target.agentSessionId : ''}`
    const previous = attached.get(key), admission = {}, epoch = controlEpoch, expected = fence()
    const nativeAtAdmission = controlOwner?.ctxmux?.instanceId
    if (!replayOnly) openingReaders.set(key, admission)
    const transfer = new AgentMuxHostedTransferReader()
    let transferId = '', cursor = afterByte, failure: unknown, subscription: AgentMuxHostedSubscription | undefined
    let observedOwner: AgentMuxRuntimeOwnerIdentity | undefined
    // Live callbacks must not retain the settled Promise and its entire replay.
    type PendingAttachment = { resolve(value: HostedAttachment | AgentMuxRunReplayPage): void; reject(error: unknown): void; opening?: HostedAttachmentOpening }
    let initial: PendingAttachment | 'failed' | undefined
    const ready = new Promise<HostedAttachment | AgentMuxRunReplayPage>((resolve, reject) => { initial = { resolve, reject } })
    void ready.catch(() => {})
    const failed = (error: unknown) => {
      if (failure !== undefined || initial === 'failed') return
      failure = error
      if (initial) { initial.reject(error); initial = 'failed'; return }
      const reading = attached.get(key)
      if (replayOnly || !reading || reading.stream !== subscription || disposed || epoch !== controlEpoch) return
      attachmentUnavailable(reading, error, 'Attachment observation failed')
      if (reading.automaticRecoveryAttempted) return
      reading.automaticRecoveryAttempted = true
      reading.recovering = (async () => {
        await reading.stream.dispose()
        if (attached.get(key) !== reading || disposed || epoch !== controlEpoch) return
        const recovered = await watchAttachment(reading.target, reading.afterByte, reading.view, true, undefined, key)
        const restored = 'attachment' in recovered ? recovered.attachment : recovered
        emit({ type: 'terminal-snapshot', ...restored, afterByte: reading.afterByte,
          ...('session' in recovered ? { agentSessionId: recovered.session.agentSessionId } : {}) })
      })().catch(error => { if (attached.get(key) === reading && !disposed && epoch === controlEpoch)
        attachmentUnavailable(reading, error, 'The independent reread did not complete') }).finally(() => { delete reading.recovering })
    }
    let transferProgressAt = performance.now()
    const acceptAttachment = (pending: PendingAttachment, result: HostedAttachment | AgentMuxRunReplayPage) => {
      if ('throughByte' in target) {
        // Older replay readers return their original raw Attachment on the same authorized watch.
        const page = rawReplayPage(result, target.runId, afterByte, target.throughByte)
        initial = undefined
        pending.resolve(page)
        return
      }
      if ('source' in result) throw new AgentMuxError('An output page cannot replace an Attachment.', 'CONTROL_PROTOCOL_ERROR')
      const attachment = 'attachment' in result ? result.attachment : result
      const matchingSession = target.kind === 'agent-session'
        ? 'session' in result && result.session.agentSessionId === target.agentSessionId && result.session.run.runId === attachment.run.runId
        : !('session' in result)
      if (!matchingSession || !matchesHostedRun(target, attachment.run) || runId !== undefined && attachment.run.runId !== runId) {
        throw new AgentMuxError('Attachment belongs to another Session or Run.', 'STALE_AGENT_SESSION_BINDING')
      }
      if ('session' in result) emit({ type: 'agent-session', session: result.session })
      runId = attachment.run.runId
      cursor = attachment.run.latestOutputBytes
      if (initial === pending) { initial = undefined; pending.resolve(result) }
    }
    const checkProgress = () => {
      const remaining = 60_000 - (performance.now() - transferProgressAt)
      if (remaining > 0) timer = setTimeout(checkProgress, remaining)
      else failed(new AgentMuxError('Attachment transfer made no progress; its Run remains live.', 'CONTROL_TIMEOUT'))
    }
    let timer = setTimeout(checkProgress, 60_000)
    try {
      const params = { consumerId, fence: expected, target: { ...target, ...(runId ? { runId } : {}) }, afterByte, view }
      subscription = await rpc.subscribe(replayOnly ? 'runtime.replay-watch' : 'runtime.attachment-watch',
        { ...params, ...(!replayOnly && refresh ? { refresh: true, ...(operationId === undefined ? {} : { operationId }) } : {}) }, {
          signal: observationSignal(),
          onInitial: value => {
            if (value.owner.runtimeId !== expected.runtimeId || value.owner.ownerInstanceId !== expected.ownerInstanceId) throw new AgentMuxError('Attachment belongs to another owner.', 'RUNTIME_OWNER_CHANGED')
            observedOwner = parseHostedRuntimeOwnerIdentity(value.owner)
            transferId = value.transferId
          },
          onEvent: value => {
            if (disposed || epoch !== controlEpoch || initial === 'failed') return
            try {
              if (value.type === 'error') throw new AgentMuxError(value.error.message, value.error.code)
              if (value.type !== 'snapshot') return
              if (initial && !initial.opening && value.data.transferId !== transferId) throw new AgentMuxError('Attachment initial transfer changed identity.', 'CONTROL_PROTOCOL_ERROR')
              const received = transfer.accept(value.data) as AgentMuxHostedStreamValue | undefined
              if (!received) {
                // Only validated, ordered bytes of this initial transfer count as
                // progress. Unrelated events and empty frames cannot extend its wait.
                if (initial && value.data.dataBase64.length > 0) transferProgressAt = performance.now()
                return
              }
              if (received.kind === 'initial') {
                if (!initial || initial.opening) throw new AgentMuxError('Attachment repeated its initial observation.', 'CONTROL_PROTOCOL_ERROR')
                acceptAttachment(initial, received.value as HostedAttachment | AgentMuxRunReplayPage)
              } else if (received.kind === 'attachment-opening') {
                if (!initial || initial.opening) throw new AgentMuxError('Attachment repeated its initial observation.', 'CONTROL_PROTOCOL_ERROR')
                initial.opening = new HostedAttachmentOpening(received)
                transferProgressAt = performance.now()
              } else if (received.kind === 'attachment-restore' || received.kind === 'attachment-replay' || received.kind === 'attachment-complete') {
                if (!initial?.opening) throw new AgentMuxError('Attachment part has no original opening.', 'CONTROL_PROTOCOL_ERROR')
                const result = initial.opening.accept(received)
                transferProgressAt = performance.now()
                if (result) acceptAttachment(initial, result)
              } else if (received.kind === 'event') {
                if (initial) throw new AgentMuxError('Attachment mutation preceded its initial observation.', 'CONTROL_PROTOCOL_ERROR')
                let event = received.event
                if (event.type === 'terminal-output') {
                  const range = event.evidence.outputByteRange
                  if (event.run.runId !== runId) throw new AgentMuxError('Output belongs to another Run.', 'STALE_AGENT_SESSION_BINDING')
                  if (range.endByte <= cursor) return
                  if (range.startByte > cursor || range.endByte - range.startByte !== event.dataBytes.length) throw new AgentMuxError('Live output has an unreported byte Gap.', 'CONTROL_PROTOCOL_ERROR')
                  if (range.startByte < cursor) {
                    const dataBytes = event.dataBytes.subarray(cursor - range.startByte)
                    event = { ...event, dataBytes, data: new TextDecoder().decode(dataBytes),
                      ...(event.terminalReplies?.queryEndBytes ? { terminalReplies: {
                        ...event.terminalReplies, queryEndBytes: event.terminalReplies.queryEndBytes.filter(end => end > cursor),
                        ...(event.terminalReplies.cancelBytes ? { cancelBytes: event.terminalReplies.cancelBytes.filter(pos => pos >= cursor) } : {})
                      } } : {}),
                      evidence: { ...event.evidence, outputByteRange: { startByte: cursor, endByte: range.endByte } } }
                  }
                  cursor = range.endByte
                  const reading = attached.get(key); if (reading && reading.stream === subscription) reading.afterByte = cursor
                }
                emit(event)
              }
            } catch (error) { failed(error) }
          }, onEnd: error => { if (!replayOnly || initial) failed(error ?? new AgentMuxError('Attachment observation ended.', 'RUNTIME_ATTACHMENT_UNAVAILABLE')) }
        })
      const result = await ready
      if (failure !== undefined) throw failure
      if (disposed || epoch !== controlEpoch || !replayOnly && openingReaders.get(key) !== admission) throw new AgentMuxError('Attachment was cancelled or superseded; its Run remains retained.', 'CONTROL_CANCELLED')
      if (replayOnly) { await subscription.dispose(); return result }
      if ('source' in result) throw new AgentMuxError('A page cannot start live observation.', 'CONTROL_PROTOCOL_ERROR')
      // Consume the same validated initial cut's existing owner receipt. Reconfirming
      // a dispatch endpoint alone never changes this consumer's current Native fence.
      if (observedOwner && controlOwner?.ctxmux?.instanceId === nativeAtAdmission) {
        acceptOwner(observedOwner)
        if (bootstrap) bootstrap.owner = structuredClone(observedOwner)
      }
      if (!readerKey && key !== runId) {
        openingReaders.delete(key); key = runId!; openingReaders.set(key, admission)
      }
      const replaced = attached.get(key)
      attached.set(key, { run: { runId: runId! }, afterByte: cursor, view: typeof view === 'string' ? view : 'terminal', target: { ...target, runId: runId! }, stream: subscription,
        ...(previous?.automaticRecoveryAttempted ? { automaticRecoveryAttempted: true } : {}) })
      await replaced?.stream.dispose()
      // A valid initial cut cannot confirm a lease which ended while its predecessor released.
      if (failure !== undefined) throw failure
      if (replaced?.unavailable && attached.get(key)?.stream === subscription && !disposed && epoch === controlEpoch) {
        emit({ type: 'attachment-state', state: 'restored', run: { runId: runId! }, afterByte: cursor,
          ...(target.kind === 'agent-session' ? { agentSessionId: target.agentSessionId } : {}),
          evidence: { source: 'agentmux', observedAt: Date.now(), run: { runId: runId! } } })
      }
      if (mode === 'relay-renewal' && attached.get(key)?.stream === subscription && !disposed && epoch === controlEpoch) {
        const observation = 'attachment' in result ? result.attachment : result
        emit({ type: 'terminal-snapshot', ...observation, afterByte,
          ...('session' in result ? { agentSessionId: result.session.agentSessionId } : {}) })
      }
      return result
    } catch (error) {
      if (initial) initial = 'failed'
      await subscription?.dispose(); throw error
    }
    finally { clearTimeout(timer); if (openingReaders.get(key) === admission) openingReaders.delete(key) }
  }
  const renewRelayAttachments = async (readings: ReadonlyMap<string, Reading>, current: () => boolean): Promise<void> => {
    for (const [key, reading] of readings) {
      if (!current()) return
      if (attached.get(key) !== reading || reading.recovering || openingReaders.has(key)) continue
      try {
        await watchAttachment(reading.target, reading.afterByte, reading.view, false, undefined, key, 'relay-renewal')
      } catch (error) {
        if (!current() || attached.get(key) !== reading) continue
        emit({ type: 'agent-error', code: 'RUNTIME_ATTACHMENT_UNAVAILABLE', ...(reading.target.kind === 'agent-session' ? { agentSessionId: reading.target.agentSessionId } : {}),
          message: `Renewing the original output reader is unconfirmed. Its Run and retained output are available for retry. ${error instanceof Error ? error.message : String(error)}`,
          evidence: { source: 'agentmux', observedAt: Date.now() } })
      }
    }
  }
  const client: Record<string, unknown> = {
    connect,
    ...(options.recheckRelayReader ? { recheckRelayReader: async () => {
      const epoch = controlEpoch
      const result = await options.recheckRelayReader!()
      if (result !== 'moved' || disposed || epoch !== controlEpoch) return result
      // The previous server-side event lease may still be releasing. Keep the exact
      // output readers until the same consumer's first successful replacement.
      relayReadingsAwaitingEvents = new Map(attached)
      await connect()
      return result
    } } : {}),
    sessionObservation,
    sessionObservationScope: () => bootstrap?.sessionScope ? structuredClone(bootstrap.sessionScope) : null,
    captureControlConnection: (): ReturnType<AgentMuxHostedClient['captureControlConnection']> => {
      const epoch = controlEpoch
      return check => !disposed && !controlOwnerRejected && epoch === controlEpoch &&
        (check === 'not-revoked' || !!controlOwner)
    },
    runtimeOwnerIdentity: () => controlOwner ? structuredClone(controlOwner) : null,
    readRuntimeOwnerIdentity: async (options?: { signal?: AbortSignal }) => {
      options?.signal?.throwIfAborted()
      await observeRead(connectControl(), options?.signal)
      options?.signal?.throwIfAborted()
      if (!controlOwner) throw new AgentMuxError('The original control owner is unavailable.', 'RUNTIME_OWNER_UNCONFIRMED')
      return structuredClone(controlOwner)
    },
    remoteTransportObservation: () => {
      const observation = rpc.remoteTransportObservation?.()
      return observation == null ? null : parseRemoteTransportObservation(observation)
    },
    disconnect: () => {
      observationEnabled = false
      relayReadingsAwaitingEvents = undefined
      if (retry) { clearTimeout(retry); retry = undefined }
      runtimePreparing = undefined; publicReaderEpoch++
      for (const controller of publicOpenings) controller.abort()
      publicOpenings.clear()
      for (const reading of publicReaders) void reading.dispose().catch(() => {})
      publicReaders.clear(); eventEpoch++; controlEpoch++
      directoryObservation?.abort(); directoryObservation = undefined
      controlDiscovery?.abort(); controlDiscovery = undefined
      controlConnecting = undefined; connecting = undefined; controlOwner = undefined; openingReaders.clear()
      const previous = stream; stream = undefined; observeSessions('unconfirmed'); void previous?.dispose()
      for (const reading of attached.values()) void reading.stream.dispose(); attached.clear();
      for (const read of [...histories]) releaseHistory(read) },
    ...(options.forwardRpc ? { forwardRpc: async (method: Parameters<AgentMuxHostedForwardRpc>[0], params: Parameters<AgentMuxHostedForwardRpc>[1], context: Parameters<AgentMuxHostedForwardRpc>[2] = {}, expectedOwner?: AgentMuxRuntimeFence) => {
      await connectControl()
      const runtimeFence = expectedOwner ?? fence()
      try { return await options.forwardRpc!(method, params, { ...context, signal: observationSignal(context.signal), runtimeFence }) }
      catch (error) {
        rejectControlOwner(error, runtimeFence)
        throw error
      }
    } } : {}),
    ...(options.subscribeRpc ? { subscribeRpc: async (...[method, params, handlers]: Parameters<AgentMuxHostedSubscribeRpc>) => {
      if (disposed) throw new AgentMuxError('Hosted consumer is disposed.', 'CONTROL_CANCELLED')
      const epoch = publicReaderEpoch, controller = new AbortController()
      let acquired: AgentMuxHostedSubscription | undefined, ended = false
      const active = () => !disposed && epoch === publicReaderEpoch && !controller.signal.aborted
      const abort = () => controller.abort()
      const release = () => { publicOpenings.delete(controller); handlers.signal?.removeEventListener('abort', abort); controller.abort() }
      handlers.signal?.addEventListener('abort', abort, { once: true })
      if (handlers.signal?.aborted) controller.abort()
      publicOpenings.add(controller)
      try {
        const subscription = await options.subscribeRpc!(method, params, { ...handlers, signal: observationSignal(controller.signal),
          onInitial: value => { if (active()) handlers.onInitial(value) },
          onEvent: value => { if (active()) handlers.onEvent(value) },
          onFrame: value => { if (active()) handlers.onFrame?.(value) },
          onEnd: error => {
            const report = active(); ended = true
            if (acquired) publicReaders.delete(acquired)
            release(); if (report) handlers.onEnd?.(error)
          }
        })
        publicOpenings.delete(controller)
        if (disposed || epoch !== publicReaderEpoch || handlers.signal?.aborted || !ended && controller.signal.aborted) {
          release(); await subscription.dispose()
          throw new AgentMuxError('Hosted reader was cancelled or disconnected.', 'CONTROL_CANCELLED')
        }
        acquired = { ...subscription, dispose: async () => { publicReaders.delete(acquired!); release(); await subscription.dispose() } }
        if (ended) { release(); return acquired }
        publicReaders.add(acquired)
        return acquired
      } catch (error) { release(); throw error }
    } } : {}),
    providers: { catalog: () => structuredClone(requireBootstrap().catalog), get: (id: string) => {
      const catalog = requireBootstrap().catalog.find(value => value.id === id)
      if (!catalog) throw new AgentMuxError(`Unknown Agent Provider: ${id}`, 'UNKNOWN_PROVIDER')
      return { catalog: structuredClone(catalog) }
    } },
    catalog: () => structuredClone(requireBootstrap().catalog),
    runtimeIdentity: () => {
      const native = controlOwner?.ctxmux
      if (!native) throw new AgentMuxError('The original Native Runtime identity is unconfirmed. Durable Session metadata remains available.', 'CTXMUX_DISCONNECTED')
      return structuredClone(native)
    },
    agentSessions: () => structuredClone(requireBootstrap().sessions), agentSession: session,
    resolveAgentSession: (lookup: Parameters<AgentMuxHostedClient['resolveAgentSession']>[0]) => {
      if (!stream) throw new AgentMuxError('Session lookup is unverified while its endpoint is unavailable.', 'RUNTIME_UNAVAILABLE')
      if (lookup.kind === 'agent-session') return session(lookup.agentSessionId)
      const found = requireBootstrap().sessions.find(value => lookup.kind === 'run' ? value.run.runId === lookup.run.runId
        : lookup.kind === 'provider-native' ? value.nativeHandle?.kind === 'provider' && value.nativeHandle.providerId === lookup.providerId && value.nativeHandle.sessionId === lookup.sessionId
        : value.nativeHandle?.kind === 'acp' && value.nativeHandle.adapterId === lookup.adapterId && value.nativeHandle.sessionId === lookup.sessionId)
      if (found) return structuredClone(found)
      if (lookup.kind === 'run' && requireBootstrap().sessions.some(value => value.retiredRuns.some(run => run.runId === lookup.run.runId))) {
        throw new AgentMuxError('Run binding is retired.', 'STALE_AGENT_SESSION_BINDING')
      }
      throw new AgentMuxError('Agent Session lookup did not match a current binding.', 'UNKNOWN_AGENT_SESSION_BINDING')
    },
    agentMessageQueuePath: () => requireBootstrap().messageQueuePath,
    observeAgentOutput: async (...args: Parameters<AgentMuxHostedClient['observeAgentOutput']>) => {
      await connectControl()
      if (disposed) throw new AgentMuxError('Hosted consumer is disposed.', 'CONTROL_CANCELLED')
      const output = createHostedOutputObservation({ subscribe: (method, params, handlers) => rpc.subscribe(method, params, { ...handlers, signal: observationSignal(handlers.signal), runtimeFence: fence() }) }, ...args)
      outputs.add(output)
      try {
        const { initial, replay } = await output.ready
        if (disposed) throw new AgentMuxError('Hosted consumer is disposed.', 'CONTROL_CANCELLED')
        return { session: initial.session, attachment: { run: initial.run, replay, gap: initial.gap,
          terminal: initial.terminal, resizeRevision: initial.resizeRevision },
          close: async () => { outputs.delete(output); await output.close() } }
      } catch (error) { outputs.delete(output); await output.close().catch(() => {}); throw error }
    },
    observeConversation: async (input: import('./conversation-changes.js').ConversationWatchInput, listener: (value: import('./conversation-changes.js').ConversationObservation) => void,
      readOptions: import('./conversation-changes.js').ConversationReadOptions = {}) => {
      await connectControl(); readOptions.signal?.throwIfAborted()
      const expected = input, closed = new AbortController()
      const cancellation = observationSignal(readOptions.signal), transfer = new AgentMuxHostedTransferReader()
      let watch: AgentMuxHostedSubscription | undefined, opening: import('./conversation-changes.js').ConversationWatchOpening | undefined, stopped = false
      const dispose = () => {
        if (stopped) return; stopped = true; cancellation?.removeEventListener('abort', dispose)
        if (watch) { publicReaders.delete(watch); void watch.dispose().catch(() => {}) }
        closed.abort(new AgentMuxError('This conversation reader was released.', 'AGENT_SESSION_HISTORY_CANCELLED'))
      }
      const notify = (value: import('./conversation-changes.js').ConversationObservation) => { try { listener(value) } catch { /* Read callbacks cannot control the Host. */ } }
      cancellation?.addEventListener('abort', dispose, { once: true })
      try {
        const { signal: _signal, ...plainOptions } = readOptions
        watch = await rpc.subscribe('runtime.conversation-watch', { consumerId, fence: fence(), reference: input, options: plainOptions }, {
          signal: cancellation,
          onInitial: value => { opening = parseConversationWatchOpening(value.opening, expected) },
          onEvent: value => {
            if (stopped || !opening) return
            if (value.type === 'error') throw new AgentMuxError(value.error.message, value.error.code)
            if (value.type === 'snapshot') {
              const received = transfer.accept(value.data) as AgentMuxHostedStreamValue | undefined
              if (received?.kind === 'conversation') notify(parseConversationObservation(received.observation, opening))
            }
          },
          onEnd: error => {
            if (opening && !stopped) for (const source of opening.scope.sources) notify({ hostId: expected.hostId, agentSessionId: expected.agentSessionId, sourceHostId: opening.sourceHostId, source, kind: 'unavailable', code: 'AGENT_CONVERSATION_OBSERVATION_UNAVAILABLE', message: error instanceof Error ? error.message : 'This observation ended; retain its frontier and resume authoritative changes.' })
            dispose()
          }
        })
        if (stopped || disposed || !opening) { await watch.dispose(); throw new AgentMuxError('Conversation opening was released.', 'CONTROL_CANCELLED') }
        publicReaders.add(watch)
        return { ...opening, closed: closed.signal, dispose }
      } catch (error) { dispose(); throw error }
    },
    observeSessionHistory: async (agentSessionId: string, listener: (value: AgentSessionHistoryObservation) => void,
      historyOptions: AgentSessionHistoryObservationOptions = {}) => {
      await connectControl()
      historyOptions.signal?.throwIfAborted()
      const read: HistoryRead = { id: agentSessionId, listener, options: historyOptions,
        epoch: 0, disposed: false, retryDelay: 100 }
      read.abort = () => releaseHistory(read)
      historyOptions.signal?.addEventListener('abort', read.abort, { once: true })
      histories.add(read)
      try { await openHistory(read) }
      catch (error) { releaseHistory(read); throw error }
      return { source: read.source, dispose: () => releaseHistory(read) }
    },
    dispose: async () => {
      if (disposed) return
      relayReadingsAwaitingEvents = undefined
      disposed = true; runtimePreparing = undefined; publicReaderEpoch++; for (const controller of publicOpenings) controller.abort(); publicOpenings.clear(); eventEpoch++; controlEpoch++; openingReaders.clear()
      observationLifetime.abort()
      if (retry) clearTimeout(retry)
      const resources = [...publicReaders, stream, ...[...attached.values()].map(value => value.stream)].filter((value): value is AgentMuxHostedSubscription => Boolean(value))
      publicReaders.clear()
      for (const read of [...histories]) releaseHistory(read)
      const ownedOutputs = [...outputs]; outputs.clear()
      stream = undefined; publisher.dispose()
      await Promise.allSettled([...resources.map(value => value.dispose()), ...ownedOutputs.map(value => value.close())])
      // Each exact watch owns its server-side lease, including cancelled openings.
      // A second sweep would make GUI exit wait on unrelated Native cleanup receipts.
      attached.clear()
    },
    onStatusEvent: <Result>(listener: AgentMuxClientEventListener<Result>, options?: AgentMuxClientEventListenerOptions) => publisher.onStatusEvent(listener, options),
    onRunEvent: <Result>(runId: string, listener: AgentMuxClientEventListener<Result>, options?: AgentMuxClientEventListenerOptions) => publisher.onRunEvent(runId, listener, options),
    onEvent: <Result>(listener: AgentMuxClientEventListener<Result>, options?: AgentMuxClientEventListenerOptions) => publisher.onEvent(event => {
      if (options?.observeMessages === false && (event.type === 'agent-message-changed' || event.type === 'agent-message-observation')) return
      return listener(event)
    }, options, () => endpointState ? structuredClone(endpointState) : undefined)
  }
  for (const method of AGENTMUX_HOSTED_METHODS) client[method] = async (...args: unknown[]) => {
    if (method === 'connectRuntime') {
      // Share unfinished preparation only. Later calls refresh the original owner;
      // input operations and observation readers remain independent.
      const preparing = runtimePreparing ??= invoke(method, args)
      try { return await preparing }
      finally { if (runtimePreparing === preparing) runtimePreparing = undefined }
    }
    if (method === 'releaseRunAttachment') {
      const runId = (args[0] as AgentMuxRunRef).runId, reading = attached.get(runId)
      attached.delete(runId); openingReaders.delete(runId); await reading?.stream.dispose(); return
    }
    // Match the local Core's explicit reattach: refresh the original reader and
    // preserve the agent-session target in the existing wrapped attachment receipt.
    if (method === 'reattachAgent') return await watchAttachment({ kind: 'agent-session', agentSessionId: args[0] as string }, (args[1] as number | undefined) ?? 0, (args[2] as AgentMuxRunAttachmentRequest | undefined) ?? 'raw', true)
    if (method === 'attachTerminal') return await watchAttachment({ kind: 'terminal-run', runId: args[0] as string }, (args[1] as number | undefined) ?? 0, (args[2] as AgentMuxRunAttachmentRequest | undefined) ?? 'raw')
    if (method === 'refreshRunAttachment') {
      const value = await watchAttachment({ kind: 'run', runId: (args[0] as AgentMuxRunRef).runId }, (args[1] as number | undefined) ?? 0,
        (args[2] as AgentMuxRunAttachmentRequest | undefined) ?? 'raw', true, args[3] as string | undefined)
      return 'attachment' in value ? value.attachment : value
    }
    if (method === 'readRunReplay' && args[3] !== undefined) {
      if (args[2] !== 'raw' || !Number.isSafeInteger(args[1]) || Number(args[1]) < 0 ||
        !Number.isSafeInteger(args[3]) || Number(args[3]) < Number(args[1])) throw new AgentMuxError(
        'An output interval requires ordered original byte positions and a raw view.', 'INVALID_CONTROL_REQUEST')
      return await watchAttachment({ kind: 'run', runId: (args[0] as AgentMuxRunRef).runId, throughByte: args[3] as number }, args[1] as number, 'raw')
    }
    if (method === 'readRunReplay') return await watchAttachment({ kind: 'run', runId: (args[0] as AgentMuxRunRef).runId },
      (args[1] as number | undefined) ?? 0, (args[2] as AgentMuxRunAttachmentRequest | undefined) ?? 'raw', false, undefined, `replay:${randomClientRequestId()}`, 'replay')
    const value = await invoke(method, args)
    // An exact durable read observes its owner without updating the Hosted cache.
    if (method === 'readAgentSession' || method === 'readAgentSessionForInspection') return value
    if (bootstrap && value && typeof value === 'object') {
      const result = value as { agentSessionId?: string; session?: AgentMuxAgentSession }
      const updated = result.agentSessionId ? value as AgentMuxAgentSession : result.session
      // A read receipt is not another mutation. Re-publishing the same Session
      // lets an observer's status read trigger its own next read indefinitely.
      // Before a directory snapshot there is no cache to update or compare.
      const previous = updated?.kind === 'agent' ? bootstrap.sessions[sessionPositions.get(updated.agentSessionId) ?? -1] : undefined
      const projected = updated?.kind === 'agent' && sessionProjection === 'summary' ? hostedAgentSessionSummary(updated) : updated
      if (projected?.kind === 'agent' && !dequal(previous, projected)) emit({ type: 'agent-session', session: projected })
    }
    return value
  }
  if (options.connectOnDemand) return client as AgentMuxHostedClient<P>
  if (options.waitForReady === false) {
    void connect().catch(error => { if (!(error instanceof AgentMuxError && error.code === 'AGENT_CAPABILITY_INVALID')) reconnect() })
  } else {
    try { await connect() }
    catch (error) { await (client.dispose as () => Promise<void>)(); throw error }
  }
  return client as AgentMuxHostedClient<P>
}
