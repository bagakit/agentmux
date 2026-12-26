import { parseTerminalAttachmentRequest } from './terminal-continuation.js'
import { parseAgentCreationCancellation } from './agent-creation-cancellation.js'
import { parseCreationResolveInput } from './agent-creation-resolution.js'
import { parseCreationInspection } from './agent-creation-inspection.js'
import { parseTerminalCreationRetire, parseTerminalCreationInspect } from './terminal-creation.js'
import { HostedSessionReaders } from './hosted-session-readers.js'
import { parseCreationContinueInput, parseCreationContinueReceipt } from './agent-creation-continue.js'
import { parseAgentInputResourceRead } from './agent-input-resource.js'
import { mintObjectId } from './object-id.js'
import { parseTerminalRecoveryInput } from './terminal-recovery.js'
import { parseAgentInputChangesRead } from './agent-input-changes.js'
import { parseAgentInputMailboxRead } from './agent-input-mailbox.js'
import { conversationPageRelease, opensConversationView, parseConversationCheckpointInput, type AgentConversationReadPage } from './conversation-changes.js'
import { isOriginalLocalUser, type RpcAuthority } from './rpc-local-user.js'
import { deletedAgentSessionRecord } from './agent-session-record.js'
import { sanitizeHostedInputInvocation } from './performance-diagnostics.js'
import type { AgentMuxControlEndpointState } from './control-endpoint-state.js'
import type { AgentMuxClient } from './client.js'
import type { AgentMuxClientEvent, AgentMuxRunAttachment, AgentMuxRunAttachmentRequest, AgentMuxRunRef } from './types.js'
import { AgentMuxError } from './errors.js'
import { captureRuntimeV8Profile } from './runtime-v8-profiler.js'
import { parseRuntimeV8ProfileInput } from './runtime-v8-profile.js'
import { readNetworkInterfaces } from './runtime-network.js'
import { observeRead as observe } from './observation-read.js'
import { parseMessageTrustInput } from './agent-message-federation.js'
import { parseAgentMuxCreationTrustInput } from './agent-creation-admission.js'
import { rpcString } from './rpc-business-codec.js'
import { hostedAgentSessionSummary, hostedSessionProjection, hostedSessionIds, projectHostedSessionEvent, type AgentMuxHostedSessionScope, type AgentMuxHostedSessionProjection } from './hosted-session-summary.js'
import { parseAgentExternalMessageAuthor, parseAgentExternalInteractionAuthor, type AgentExternalInputAuthorityPort } from './external-author.js'
import { matchesHostedRun, AGENTMUX_HOSTED_METHODS, AGENTMUX_HOSTED_PREPARATION, AGENTMUX_HOSTED_RPC_FIELDS, type AgentMuxHostedRuntimeMethod, type AgentMuxHostedBootstrap, type AgentMuxHostedInvocation,
  type AgentMuxHostedStreamEvent, type AgentMuxHostedTransferChunk,
  type AgentMuxRuntimeOwnerIdentity, type AgentMuxRuntimeFence, type AgentMuxHostedAttachmentTarget } from './hosted-client-contract.js'
import { decodeHostedValue, encodeHostedValue, hostedTransfer, parseHostedMessageQueuePath, parseHostedAgentSessionRead, AGENTMUX_HOSTED_TRANSFER_MAX_BYTES } from './hosted-value.js'
import { canInlineHostedAttachment, splitHostedAttachment, type HostedAttachment, type HostedAttachmentFrame } from './hosted-attachment-transfer.js'
import { parseHostEnvironmentSelector } from './host-environment.js'

type Emit = (event: AgentMuxHostedStreamEvent) => void | Promise<void>
type Context = RpcAuthority & { sourceDevice?: undefined | import('./types.js').AgentOperationDevice;
  assertCurrent?(): void | Promise<void>;
  retainAcceptedInputAuthority?: import('./agent-input-wait.js').AgentInputCallContext['retainAcceptedInputAuthority'];
  recordDeviceOperation?: (source: import('./types.js').AgentOperationDevice, method: string, args: unknown[], result: 'confirmed' | 'failed' | 'unknown', operationId: string) => Promise<void>; signal?: AbortSignal; afterResponse?: Array<() => void | Promise<void>> }
type Reader = { enqueue(chunks: AgentMuxHostedTransferChunk[], metadata?: AgentMuxClientEvent): void; fail(error: unknown): void;
  start(): Promise<void>; close(): void;
  readonly initialId: string; readonly closed: boolean; readonly eventDestination?: Reader; readonly sessions: AgentMuxHostedSessionProjection }
type InitialReader = Reader & { metadataIds(): readonly string[]; coverMetadata(id: string, retain: (queued: readonly AgentMuxClientEvent[]) => AgentMuxClientEvent | null): void;
  write(chunks: AgentMuxHostedTransferChunk[]): Promise<void>;
  begin(initial: unknown, parts?: Iterable<HostedAttachmentFrame>): void; readonly opening: boolean }
function reader(emit: Emit, initial: unknown, onFailure: () => void, opening = false, sessions: AgentMuxHostedSessionProjection = 'full'): InitialReader {
  const initialId = mintObjectId()
  let closed = false, started = false, pumping = false, queuedBytes = 0, initialReady = false
  const queue: Array<{ chunks: AgentMuxHostedTransferChunk[]; parts?: Iterable<HostedAttachmentFrame>; metadata?: AgentMuxClientEvent | undefined; done?: () => void }> = []
  const metadataId = (event?: AgentMuxClientEvent) => event?.type === 'agent-session' ? event.session.agentSessionId
    : event?.type === 'run-removed' ? event.agentSessionId : undefined
  const size = (chunks: AgentMuxHostedTransferChunk[]) => chunks.reduce((sum, chunk) => sum + chunk.dataBase64.length, 0)
  const pump = async () => {
    if (closed || !started || !initialReady || pumping) return
    pumping = true
    try {
      while (!closed && queue.length) {
        const { chunks, parts, done } = queue.shift()!
        queuedBytes -= size(chunks)
        try {
          for (const data of chunks) { if (closed) break; await emit({ type: 'snapshot', data }) }
          // Pull one bounded value at a time under the same physical write
          // backpressure. Queued live output cannot pass the opening cut.
          if (parts && !closed) for (const part of parts) {
            for (const data of hostedTransfer(part, mintObjectId())) { if (closed) break; await emit({ type: 'snapshot', data }) }
            if (closed) break
          }
        }
        finally { done?.() }
      }
    } catch (error) { output.fail(error) }
    finally { pumping = false }
  }
  const enqueue = (chunks: AgentMuxHostedTransferChunk[], metadata?: AgentMuxClientEvent, done?: () => void) => {
    if (closed) { done?.(); return }
    queuedBytes += size(chunks)
    queue.push({ chunks, metadata, ...(done ? { done } : {}) })
    if (queuedBytes > AGENTMUX_HOSTED_TRANSFER_MAX_BYTES * 2) {
      output.fail(new AgentMuxError('This reader fell behind; reattach from its last observed cursor. The Run remains live.', 'RUNTIME_READER_BUDGET_EXCEEDED'))
    } else void pump()
  }
  const output: InitialReader = {
    initialId, sessions, get closed() { return closed }, get opening() { return !initialReady },
    metadataIds() { return [...new Set(queue.flatMap(entry => metadataId(entry.metadata) ? [metadataId(entry.metadata)!] : []))] },
    coverMetadata(id, retain) {
      if (closed) return
      if (initialReady) throw new AgentMuxError('Metadata coverage belongs to the opening reader only.', 'CONTROL_PROTOCOL_ERROR')
      const matching = queue.filter(entry => metadataId(entry.metadata) === id)
      const observation = retain(matching.map(entry => entry.metadata!))
      let insertion = queue.length
      for (let index = queue.length - 1; index >= 0; index--) if (metadataId(queue[index]!.metadata) === id) {
        queuedBytes -= size(queue[index]!.chunks); queue.splice(index, 1)
        insertion = index
      }
      if (observation) {
        const chunks = hostedTransfer({ kind: 'event', event: projectHostedSessionEvent(observation, sessions) }, mintObjectId())
        queuedBytes += size(chunks); queue.splice(insertion, 0, { chunks, metadata: observation })
      }
    },
    begin(value, parts) {
      if (closed) return
      if (initialReady) throw new AgentMuxError('This reader already owns its initial cut.', 'CONTROL_PROTOCOL_ERROR')
      const chunks = hostedTransfer(parts ? value : { kind: 'initial', value }, initialId)
      queuedBytes += size(chunks); queue.unshift({ chunks, ...(parts ? { parts } : {}) }); initialReady = true
      if (queuedBytes > AGENTMUX_HOSTED_TRANSFER_MAX_BYTES * 2) {
        output.fail(new AgentMuxError('This reader fell behind while opening; the original owner and Run remain live.', 'RUNTIME_READER_BUDGET_EXCEEDED'))
      } else void pump()
    },
    enqueue(chunks, metadata) {
      enqueue(chunks, metadata)
    },
    // Membership rows await this physical write rather than queuing a complete
    // large Space. Ordinary synchronous Runtime events retain the bounded queue.
    write: chunks => new Promise<void>(done => enqueue(chunks, undefined, done)),
    fail(error) {
      if (closed) return
      closed = true; for (const entry of queue) entry.done?.(); queue.length = 0; queuedBytes = 0
      const failure = { code: error instanceof AgentMuxError ? error.code : 'RUNTIME_ATTACHMENT_UNAVAILABLE',
        message: error instanceof Error ? error.message : String(error) }
      void Promise.resolve().then(() => emit({ type: 'error', error: failure }))
        .then(() => emit({ type: 'end', data: { reason: 'reader-failed' } })).catch(() => {})
      onFailure()
    },
    async start() { started = true; await pump() },
    close() { closed = true; for (const entry of queue) entry.done?.(); queue.length = 0; queuedBytes = 0 }
  }
  if (!opening) output.begin(initial)
  return output
}
/** One original Hosted wire queue, also used by scoped Space reader composition. */
export { reader as createHostedTransferQueue }
function attachmentReader(emit: Emit, value: HostedAttachment, onFailure: () => void): Reader {
  const output = reader(emit, undefined, onFailure, true)
  if (canInlineHostedAttachment(value)) output.begin(value)
  else {
    const { opening, parts } = splitHostedAttachment(value)
    output.begin(opening, parts)
  }
  return output
}
function record(value: unknown, fields?: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new AgentMuxError('Invalid hosted RPC input.', 'INVALID_CONTROL_REQUEST')
  if (fields && Object.keys(value).some(key => !fields.includes(key))) throw new AgentMuxError('Unknown hosted RPC field.', 'INVALID_CONTROL_REQUEST')
  return value as Record<string, unknown>
}
function identifier(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{8,160}$/u.test(value)) throw new AgentMuxError('Invalid Host consumer identity.', 'INVALID_CONTROL_REQUEST')
  return value
}
function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new AgentMuxError('Invalid byte cursor.', 'INVALID_CONTROL_REQUEST')
  return value
}
type Consumer = { events?: InitialReader; stopMessages?: () => void; histories: Set<() => void>; readers: Set<() => Promise<void>>; runs: Map<string, () => Promise<void>>; pending: number }
type RunReaders = { readers: Set<Reader>; open: Promise<void>; closing?: Promise<void> }

/** One semantic owner and one matching-Run dispatch index. Readers never own a Run's lifecycle. */
export class AgentMuxHostedRuntimeService {
  private readonly consumers = new Map<string, Consumer>()
  private readonly eventReaders = new HostedSessionReaders<InitialReader>()
  private readonly runs = new Map<string, RunReaders>()
  private readonly unsubscribe: () => void
  private disposed = false
  private endpointState?: Extract<AgentMuxClientEvent, { type: 'control-endpoint-state' }>
  private connection: Extract<AgentMuxClientEvent, { type: 'connection-state' }> | null = null
  constructor(readonly client: AgentMuxClient, private readonly storePath: string | null,
    private readonly identity: () => AgentMuxRuntimeOwnerIdentity, private readonly shutdown?: () => void | Promise<void>,
    private readonly externalInputAuthority?: AgentExternalInputAuthorityPort,
    private readonly inputContextCaptureReader?: import('./agent-input-context-capture.js').AgentInputContextCaptureReader) {
    this.unsubscribe = client.onEvent(event => {
      if ((event.type === 'connection-state' || event.type === 'connection-observation') && event.observationOrigin?.boundary === 'core-ctxmux') {
        this.connection = { ...structuredClone(event), type: 'connection-state' }
      }
      this.publish(event)
    }, { observeMessages: false })
  }
  publishControlEndpointState(state: AgentMuxControlEndpointState): void {
    this.endpointState = { ...state, type: 'control-endpoint-state', evidence: { source: 'agentmux', observedAt: Date.now() } }
    this.publish(this.endpointState)
  }
  /** Trusted in-process input context. This callback is never part of a wire invocation. */
  async externalAuthor(invocation: AgentMuxHostedInvocation): Promise<import('./agent-input-wait.js').AgentInputCallContext['externalAuthor']> {
    if (!this.externalInputAuthority) return undefined
    let author: import('./agent-global-message-queue.js').AgentMuxMessageEnvelope['sender'] | undefined
    if (invocation.method === 'submitAgentMessage') author = invocation.args[0]?.envelope?.sender
    else if (invocation.method === 'rejoinAgentInputWaiting' && invocation.args[0]?.ref?.key?.kind === 'message' ||
        invocation.method === 'ensureAgentContinuity' && invocation.args[0]?.messageInputRef?.key?.kind === 'message') {
      // The original Core journal supplies retained attribution. Local input does not borrow connector authority.
      const ref = invocation.method === 'ensureAgentContinuity' ? invocation.args[0].messageInputRef! : invocation.args[0].ref
      const receipt = await this.client.inspectAgentInput({ key: ref.key })
      if (receipt?.originalControlOperationId) author = (await this.client.readMessage({ operationId: receipt.originalControlOperationId }))?.envelope.sender
    }
    if (author?.kind !== 'external') return undefined
    const identity = parseAgentExternalMessageAuthor(author), port = this.externalInputAuthority
    return { identity, assertCurrent: intent => port.assertCurrent(structuredClone(identity), structuredClone(intent)) }
  }
  private owner(expectedRuntimeId?: unknown): AgentMuxRuntimeOwnerIdentity {
    if (this.disposed) throw new AgentMuxError('The original semantic owner is unavailable.', 'RUNTIME_UNAVAILABLE')
    const owner = this.identity()
    if (expectedRuntimeId !== undefined && (typeof expectedRuntimeId !== 'string' || expectedRuntimeId !== owner.runtimeId)) {
      throw new AgentMuxError('This endpoint belongs to another semantic Runtime; existing Sessions were retained.', 'RUNTIME_OWNER_MISMATCH')
    }
    return owner
  }
  assertFence(value: unknown): void {
    const p = record(value), owner = this.owner(p.runtimeId)
    if (Object.keys(p).length !== 2 || typeof p.runtimeId !== 'string' || typeof p.ownerInstanceId !== 'string') throw new AgentMuxError('Invalid Runtime owner fence.', 'INVALID_CONTROL_REQUEST')
    if (p.ownerInstanceId !== owner.ownerInstanceId) throw new AgentMuxError('The semantic owner process changed; reconnect before issuing another intent.', 'RUNTIME_OWNER_CHANGED')
  }
  private observationConsumer(id: string): Consumer {
    let consumer = this.consumers.get(id)
    if (!consumer) { consumer = { histories: new Set(), readers: new Set(), runs: new Map(), pending: 0 }; this.consumers.set(id, consumer) }
    return consumer
  }
  private pruneConsumer(id: string, value: Consumer): void {
    if (!value.pending && !value.events && !value.histories.size && !value.readers.size && !value.runs.size && this.consumers.get(id) === value) this.consumers.delete(id)
  }
  private releaseUnconfirmed(error: unknown): void {
    this.publish({ type: 'agent-error', code: 'HOST_OBSERVATION_RELEASE_UNCONFIRMED',
      message: `This reader was removed, but releasing its observation is unconfirmed. The original Run is retained. ${error instanceof Error ? error.message : String(error)}`,
      evidence: { source: 'agentmux', observedAt: Date.now() } })
  }
  private publish(event: AgentMuxClientEvent): void {
    const terminal = event.type === 'terminal-output' || event.type === 'terminal-snapshot' || event.type === 'terminal-resized' || event.type === 'attachment-state'
    const runId = 'run' in event ? event.run.runId : 'evidence' in event ? event.evidence.run?.runId : undefined
    const matching = runId ? this.runs.get(runId)?.readers : undefined
    if ((!matching || !matching.size) && (terminal || !this.consumers.size)) return
    const recipients = new Set<Reader>(matching ? [...matching].map(reader => reader.eventDestination ?? reader) : [])
    if (!terminal) for (const reader of this.eventReaders.recipients(event)) if (!reader.closed) recipients.add(reader)
    if (!recipients.size) return
    // Encode once per requested projection, without serializing unused full prompt bodies.
    const projections = new Map<AgentMuxHostedSessionProjection, AgentMuxHostedTransferChunk[]>()
    for (const reader of recipients) {
      // The initial snapshot takes the current connection cut synchronously with begin().
      // Replaying an earlier retrying/lost afterward could revoke a now-confirmed Native.
      if ('opening' in reader && reader.opening && (event.type === 'connection-state' || event.type === 'connection-observation')) continue
      try {
        const projection = event.type === 'agent-session' ? reader.sessions : 'full'
        let chunks = projections.get(projection)
        if (!chunks) {
          chunks = hostedTransfer({ kind: 'event', event: projectHostedSessionEvent(event, projection),
            ...((event.type === 'connection-observation' || event.type === 'connection-state' && event.state === 'restored') ? { owner: this.owner() } : {}) }, mintObjectId())
          projections.set(projection, chunks)
        }
        reader.enqueue(chunks, event.type === 'agent-session' || event.type === 'run-removed' || event.type === 'attachment-state' ? event : undefined)
      } catch (error) { reader.fail(error) }
    }
  }
  private async scopedSessions(ids: readonly string[], signal?: AbortSignal, events?: InitialReader) {
    const sessions = new Map<string, import('./types.js').AgentMuxAgentSession>(), missing = new Set<string>()
    const unavailable = new Map<string, { agentSessionId: string; code: string; message: string }>()
    for (const id of ids) {
      signal?.throwIfAborted()
      try {
        // Cover earlier events inside the same SID queue as the durable read.
        // Later publications already update the dispatch index themselves.
        const session = await observe(events ? this.client.metadata.readScoped(id, current => {
          if (current) this.eventReaders.observe(events, current)
          events.coverMetadata(id, queued => this.client.metadata.retainObservation(current, queued))
        }, signal) : this.client.readAgentSession(id), signal)
        if (session) sessions.set(id, session)
        else missing.add(id)
      } catch (error) {
        signal?.throwIfAborted()
        // Only an authoritative deletion supersedes even the metadata
        // published between the queue cut and the final record check.
        if (error instanceof AgentMuxError && error.code === 'AGENT_SESSION_RECORD_DELETED') events?.coverMetadata(id, () => null)
        unavailable.set(id, { agentSessionId: id, code: error instanceof AgentMuxError ? error.code : 'AGENT_SESSION_STORE_READ_UNCONFIRMED', message: error instanceof Error ? error.message : String(error) })
      }
    }
    return { sessions, missing, unavailable }
  }
  async bootstrap(projection: AgentMuxHostedSessionProjection = 'full', ids?: readonly string[], signal?: AbortSignal): Promise<AgentMuxHostedBootstrap> {
    if (ids === undefined) return this.bootstrapSnapshot(await this.client.readAgentSessions(), projection)
    const observed = await this.scopedSessions(ids, signal)
    return this.bootstrapSnapshot([...observed.sessions.values()], projection, { agentSessionIds: ids, missing: [...observed.missing], unavailable: [...observed.unavailable.values()] })
  }
  private bootstrapSnapshot(sessions: AgentMuxHostedBootstrap['sessions'], projection: AgentMuxHostedSessionProjection = 'full', sessionScope?: AgentMuxHostedSessionScope): AgentMuxHostedBootstrap {
    return { owner: this.owner(), connection: structuredClone(this.connection), storePath: this.storePath,
      hostProcessId: process.pid, catalog: this.client.catalog(), sessions: projection === 'summary' ? sessions.map(hostedAgentSessionSummary) : sessions,
      messageQueuePath: this.client.agentMessageQueuePath(), ...(sessionScope ? { sessionScope } : {}) }
  }
  async call(method: 'runtime.owner.identity', params: unknown, context?: Context): Promise<{ owner: AgentMuxRuntimeOwnerIdentity }>
  async call(method: string, params: unknown, context?: Context): Promise<unknown>
  async call(method: string, params: unknown, context: Context = {}): Promise<unknown> {
    if (!Object.hasOwn(AGENTMUX_HOSTED_RPC_FIELDS, method)) throw new AgentMuxError('Unknown hosted public method.', 'RPC_METHOD_NOT_FOUND')
    const p = record(params, AGENTMUX_HOSTED_RPC_FIELDS[method as AgentMuxHostedRuntimeMethod])
    if (method === 'runtime.owner.identity') return { owner: this.owner(p.expectedRuntimeId) }
    this.assertFence(p.fence)
    if (method === 'runtime.profile.capture') return await captureRuntimeV8Profile(
      parseRuntimeV8ProfileInput(p), () => this.owner(), context.signal)
    if (method === 'runtime.network.inspect') {
      context.signal?.throwIfAborted()
      return { owner: this.owner(), observedAt: Date.now(), interfaces: readNetworkInterfaces() }
    }
    if (method === 'runtime.owner.shutdown') {
      if (!this.shutdown || !context.afterResponse) throw new AgentMuxError('This service has no shutdown owner.', 'RUNTIME_SHUTDOWN_UNAVAILABLE')
      context.afterResponse.push(() => this.shutdown!())
      return { owner: this.owner(), accepted: true }
    }
    const id = identifier(p.consumerId)
    if (method === 'runtime.bootstrap') return await observe(this.bootstrap(hostedSessionProjection(p.sessions), hostedSessionIds(p.agentSessionIds), context.signal), context.signal)
    if (method === 'runtime.release-consumer') return { released: await this.releaseConsumer(id) }
    if (method !== 'runtime.invoke') throw new AgentMuxError('Unknown hosted public method.', 'RPC_METHOD_NOT_FOUND')
    const input = record(decodeHostedValue(sanitizeHostedInputInvocation(p.invocation)), ['method', 'args'])
    if (typeof input.method !== 'string' || !(AGENTMUX_HOSTED_METHODS as readonly string[]).includes(input.method) || !Array.isArray(input.args) || input.args.length > 12) {
      throw new AgentMuxError('The method is outside the finite SDK surface.', 'INVALID_CONTROL_REQUEST')
    }
    if (input.method === 'trustCreationSource' || input.method === 'trustMessageSource') {
      if (input.args.length !== 1 || context.caller !== undefined || context.principal?.kind !== 'user') {
        throw new AgentMuxError('Creation-source trust requires one input and a transport-approved user.', 'CONTROL_PERMISSION_DENIED')
      }
      const trust = input.method === 'trustMessageSource' ? parseMessageTrustInput(input.args[0]) : parseAgentMuxCreationTrustInput(input.args[0])
      context.signal?.throwIfAborted()
      return { value: encodeHostedValue(await this.client[input.method](trust,
        { kind: 'user', id: rpcString(context.principal.id, 'Transport principal') })) }
    }
    const invocation = input as unknown as AgentMuxHostedInvocation
    const historyRead = context.transport === 'relay' && context.principal?.kind === 'device' &&
      (invocation.method === 'sessionHistorySources' || invocation.method === 'sessionHistoryPage' || invocation.method === 'sessionTimeline')
    if (historyRead) {
      await context.assertCurrent?.()
      context.signal?.throwIfAborted(); this.assertFence(p.fence)
    }
    if (invocation.method === 'maintainHostExecutorHooks' || invocation.method === 'maintainHostProviderHooks') {
      const [target, update] = invocation.args
      if (invocation.args.length < 1 || invocation.args.length > 2 || (update !== undefined && typeof update !== 'boolean')) {
        throw new AgentMuxError('Hook maintenance requires one exact target and an optional update flag.', 'INVALID_CONTROL_REQUEST')
      }
      if (update && (context.caller !== undefined || context.principal?.kind !== 'user')) {
        throw new AgentMuxError('Updating a managed Hook requires a transport-approved user.', 'CONTROL_PERMISSION_DENIED')
      }
      const { parseExecutorHookTarget, parseProviderHookTarget } = await import('./public-rpc-host-settings.js')
      if (invocation.method === 'maintainHostExecutorHooks') {
        invocation.args[0] = parseExecutorHookTarget(record(target, ['runtimeId', 'executorId', 'configRevision', 'workspacePath']))
      } else invocation.args[0] = parseProviderHookTarget(target)
      if (update) { await context.assertCurrent?.(); this.assertFence(p.fence) }
      context.signal?.throwIfAborted()
    }
    if (invocation.method === 'listHostProviderHooks') {
      if (invocation.args.length !== 1) throw new AgentMuxError('Provider Hook discovery accepts one scope selector.', 'INVALID_CONTROL_REQUEST')
      const { parseProviderHookListInput } = await import('./public-rpc-host-settings.js')
      invocation.args[0] = parseProviderHookListInput(invocation.args[0])
      context.signal?.throwIfAborted()
    }
    if ((invocation.method === 'prepareFederatedRead' || invocation.method === 'readFederatedOutbox') && !invocation.args[0]?.caller && (context.caller || !context.principal || !['user', 'device'].includes(context.principal.kind))) throw new AgentMuxError('Host thread reading requires its trusted original Host reader. Managed Agents retain their own participant authority.', 'CONTROL_PERMISSION_DENIED')
    if (invocation.method === 'hostEnvironment') {
      if (invocation.args.length > 1) throw new AgentMuxError('Host environment reads accept zero arguments or one exact Agent Session selector.', 'INVALID_CONTROL_REQUEST')
      if (invocation.args.length === 1) invocation.args[0] = parseHostEnvironmentSelector(invocation.args[0])
    }
    if (invocation.method === 'cancelAgentCreation' || invocation.method === 'inspectAgentCreationCancellation') {
      if (context.caller || !context.principal || !['user', 'device'].includes(context.principal.kind)) throw new AgentMuxError('Creation cancellation requires the original transport-approved person/device.', 'CONTROL_PERMISSION_DENIED')
      if (invocation.args.length !== 1) throw new AgentMuxError('Control one exact original creation.', 'INVALID_CONTROL_REQUEST')
      invocation.args[0] = parseAgentCreationCancellation(invocation.args[0])
    }
    if (invocation.method === 'resolveAgentCreation') {
      if (context.caller || !context.principal || !['user', 'device'].includes(context.principal.kind)) throw new AgentMuxError('Explicit creation resolution requires its original transport-approved person/device.', 'CONTROL_PERMISSION_DENIED')
      if (invocation.args.length !== 1) throw new AgentMuxError('Resolve one exact original creation.', 'INVALID_CONTROL_REQUEST')
      invocation.args[0] = parseCreationResolveInput(invocation.args[0])
    }
    if (invocation.method === 'continueAgentCreation') {
      if (invocation.args.length !== 1) throw new AgentMuxError('Creation continuation accepts one original target.', 'INVALID_CONTROL_REQUEST')
      invocation.args[0] = parseCreationContinueInput(invocation.args[0])
    }
    if (invocation.method === 'observeAgentRun') {
      if (invocation.args.length !== 1) throw new AgentMuxError('Observe one original Agent Session.', 'INVALID_CONTROL_REQUEST')
      rpcString(invocation.args[0], 'Original Agent Session')
    }
    if (invocation.method === 'readAgentMessageQueuePath' && invocation.args.length !== 0)
      throw new AgentMuxError('Message namespace reading accepts no arguments.', 'INVALID_CONTROL_REQUEST')
    if (invocation.method === 'inspectTerminalCreation' || invocation.method === 'retireTerminalCreation') {
      if (context.caller || !context.principal || !['user', 'device'].includes(context.principal.kind)) throw new AgentMuxError('Raw Terminal creation reads require their original transport-approved person/device.', 'CONTROL_PERMISSION_DENIED')
      if (invocation.args.length !== 1) throw new AgentMuxError('Read one exact original Terminal creation.', 'INVALID_CONTROL_REQUEST')
      invocation.args[0] = invocation.method==='retireTerminalCreation'?parseTerminalCreationRetire(invocation.args[0]):parseTerminalCreationInspect(invocation.args[0])
    }
    if (invocation.method === 'recoverTerminal') {
      if (invocation.args.length !== 1) throw new AgentMuxError('Terminal recovery accepts one exact original intent.', 'INVALID_CONTROL_REQUEST')
      parseTerminalRecoveryInput(invocation.args[0])
    }
    if ((invocation.method === 'readAgentStartupDiagnostic' || invocation.method === 'findAgentStartupDiagnostics') && invocation.args.length !== 1)
      throw new AgentMuxError('Startup evidence reads accept one original scoped request.', 'INVALID_CONTROL_REQUEST')
    if (invocation.method === 'readAgentSession' || invocation.method === 'readAgentSessionForInspection') {
      const [id] = invocation.args
      if (invocation.args.length !== 1 || typeof id !== 'string' || !/^[A-Za-z0-9_-]+$/u.test(id))
        throw new AgentMuxError('Session metadata reading accepts one complete original Session ID.', 'INVALID_CONTROL_REQUEST')
    }
    if (invocation.method === 'readAgentInputResource') {
      if (invocation.args.length !== 1) throw new AgentMuxError('Input resource reading accepts one original request; the Host supplies caller authority.', 'INVALID_CONTROL_REQUEST')
      invocation.args[0] = parseAgentInputResourceRead(invocation.args[0])
    }
    if (invocation.method === 'readAgentInputChanges') {
      if (invocation.args.length !== 1) throw new AgentMuxError('Input changes accepts one exact read; the original Host supplies authority.', 'INVALID_CONTROL_REQUEST')
      invocation.args[0] = parseAgentInputChangesRead(invocation.args[0])
    }
    if (invocation.method === 'readAgentInputMailbox') {
      if (invocation.args.length !== 1) throw new AgentMuxError('Mailbox reading accepts one exact read; author authority is supplied by the original Host.', 'INVALID_CONTROL_REQUEST')
      invocation.args[0] = parseAgentInputMailboxRead(invocation.args[0])
    }
    if (invocation.method === 'readScheduledPromptHistory') {
      if (context.caller || !context.principal || !['user', 'device'].includes(context.principal.kind))
        throw new AgentMuxError('Scheduled input history requires a transport-approved user or device.', 'CONTROL_PERMISSION_DENIED')
      if (invocation.args.length !== 1) throw new AgentMuxError('Read one original scheduled input history window.', 'INVALID_CONTROL_REQUEST')
      invocation.args[1] = context.signal ? { signal: context.signal } : {}
    }
    if (invocation.method === 'recordExternalConversationMessage' && invocation.args.length !== 1) throw new AgentMuxError('The record owner is supplied by the semantic Host, never wire arguments.', 'INVALID_CONTROL_REQUEST')
    const continuityControl = invocation.method === 'controlAgentContinuity'
    if ((invocation.method === 'ensureAgentContinuity' || invocation.method === 'resumeAgent') && invocation.args.length !== 1)
      throw new AgentMuxError('The original Host supplies recovery input authority.', 'INVALID_CONTROL_REQUEST')
    if (continuityControl && invocation.args.length !== 1) throw new AgentMuxError('Recovery control accepts one exact packet; authority is supplied by the original Host.', 'INVALID_CONTROL_REQUEST')
    if (invocation.method === 'readMessageReminderCoverage' || invocation.method === 'submitFutureMessageReminder' || invocation.method === 'settleAutomaticMessageReference') {
      if (context.caller || !context.principal || !['user', 'device'].includes(context.principal.kind))
        throw new AgentMuxError('The original Host control connection is required for this Inbox operation.', 'CONTROL_PERMISSION_DENIED')
      if (invocation.args.length !== 1) throw new AgentMuxError('Select one original Inbox reply.', 'INVALID_CONTROL_REQUEST')
    }
    if (invocation.method === 'settleAutomaticMessageReference') {
      const target = record(invocation.args[0], ['expectedRuntimeId', 'messageId', 'recipientSessionId', 'sourceMessageId', 'operationId'])
      const expectedRuntimeId = rpcString(target.expectedRuntimeId, 'Original Inbox Runtime ID')
      invocation.args[0] = { expectedRuntimeId, messageId: rpcString(target.messageId, 'Original report message ID'),
        recipientSessionId: rpcString(target.recipientSessionId, 'Original recipient Session ID'),
        sourceMessageId: rpcString(target.sourceMessageId, 'Original source message ID'), operationId: rpcString(target.operationId, 'Original collection operation ID') }
      await context.assertCurrent?.()
      context.signal?.throwIfAborted(); this.assertFence(p.fence)
    }
    if ((invocation.method === 'notifyMessages' || invocation.method === 'inspectMessageNotification') && (context.caller || !context.principal || !['user', 'device'].includes(context.principal.kind))) throw new AgentMuxError(
      'Notification operations require a trusted user/device.', 'CONTROL_PERMISSION_DENIED')
    if (invocation.method === 'confirmGoalWorkerBinding' || invocation.method === 'readGoalDispatchEvidence' || invocation.method === 'hasAgentPromptClaim') {
      if (context.caller || !context.principal || !['user', 'device'].includes(context.principal.kind))
        throw new AgentMuxError('Execution observation requires the original trusted Host or device.', 'CONTROL_PERMISSION_DENIED')
      if (invocation.args.length !== 1) throw new AgentMuxError('Check exactly one original binding.', 'INVALID_CONTROL_REQUEST')
      if (invocation.method === 'hasAgentPromptClaim') {
        const query = invocation.args[0]
        if (query && typeof query === 'object' && 'includeWaiting' in query) {
          const { includeWaiting, ...original } = query
          if (includeWaiting !== true) throw new AgentMuxError('Original input history includes waiting inputs.', 'INVALID_CONTROL_REQUEST')
          invocation.args[0] = original
        }
      }
      invocation.args[1] = context.signal ? { signal: context.signal } : {}
    }
    if (invocation.method === 'supersededScheduledInputWasUnclaimed' || invocation.method === 'promptRecoveryWasUnclaimed') {
      if (context.caller || !context.principal || !['user', 'device'].includes(context.principal.kind))
        throw new AgentMuxError('Original recovery requires its trusted Host or connected device.', 'CONTROL_PERMISSION_DENIED')
      if (invocation.args.length !== 1) throw new AgentMuxError('Read exactly one original input.', 'INVALID_CONTROL_REQUEST')
      invocation.args[1] = context.signal ? { signal: context.signal } : {}
    }
    let messageIntake = false
    if (invocation.method === 'submitAgentMessage' && invocation.args[0]?.envelope?.sender?.kind === 'agent-session' &&
        (invocation.args[0].execution ?? 'default') === 'default' && invocation.args[0].admissionIntent === undefined) {
      const retained = await this.client.readMessage({ messageId: invocation.args[0].envelope.messageId })
      messageIntake = retained === null || retained.deliveryMode === 'reference'
    }
    if (invocation.method === 'tierAgentSessionRecord') {
      if (!isOriginalLocalUser(context)) throw new AgentMuxError(
        'Changing Session storage requires the original local Unix user without an Agent or delegated route.', 'CONTROL_PERMISSION_DENIED')
      await context.assertCurrent?.()
      context.signal?.throwIfAborted(); this.assertFence(p.fence)
    }
    if (invocation.method === 'deleteAgentSessionRecord') {
      if (context.caller || !context.principal || !['user', 'device'].includes(context.principal.kind))
        throw new AgentMuxError('Deleting an AgentMux record requires a transport-approved user or device.', 'CONTROL_PERMISSION_DENIED')
      rpcString(context.principal.id, 'Transport principal')
      await context.assertCurrent?.()
      context.signal?.throwIfAborted(); this.assertFence(p.fence)
    }
    const controlledInput = invocation.method === 'submitFutureMessageReminder' || invocation.method === 'submitAgentPrompt' || invocation.method === 'submitAgentMessage' || invocation.method === 'broadcastMessages' || invocation.method === 'notifyMessages' || invocation.method === 'rejoinAgentInputWaiting' || invocation.method === 'respondAgentInteraction' || invocation.method === 'replySessionQuestion'
    const postureInput = invocation.method === 'setAgentPosture' || invocation.method === 'controlTerminal'
    if (postureInput && (invocation.args.length !== 1 || context.caller || !context.principal || !['user', 'device'].includes(context.principal.kind)))
      throw new AgentMuxError('Native intent requires one request and its original transport-approved person/device.', 'CONTROL_PERMISSION_DENIED')
    const rawAgentInput = invocation.method === 'writeAgent' || invocation.method === 'pasteAgent'
    const rawTerminalInput = invocation.method === 'writeTerminal' || invocation.method === 'writeTerminalBytes'
    if ((controlledInput || rawAgentInput) && invocation.args.length !== 1 || rawTerminalInput && (invocation.args.length < 2 || invocation.args.length > 3)) throw new AgentMuxError('Input call context is supplied only by the original Host, never by wire arguments.', 'INVALID_CONTROL_REQUEST')
    const attachment = invocation.method === 'reattachAgent' || invocation.method === 'attachTerminal' || invocation.method === 'refreshRunAttachment'
    // Direct attachment invocations borrow an existing exact event destination;
    // an unattached invocation must not manufacture a consumer with no owner.
    const original = this.consumers.get(id)
    context.signal?.throwIfAborted()
    if (invocation.method === 'reopenAgent' || invocation.method === 'reconcileAgentReopen') {
      const agentSessionId = rpcString(invocation.args[0]?.agentSessionId, 'Original Agent Session')
      const sources = await observe(this.client.sessionHistorySources({ agentSessionId, ...(context.signal ? { signal: context.signal } : {}) }), context.signal)
      if (sources.some(source => source.agentSessionId === agentSessionId && source.state === 'deleted')) deletedAgentSessionRecord(agentSessionId)
    }
    const preparation = AGENTMUX_HOSTED_PREPARATION[invocation.method]
    let runtimePreparationMs: number | undefined
    switch (preparation) {
      case 'owner': break
      case 'runtime': {
        const start = rawAgentInput || rawTerminalInput ? performance.now() : undefined
        await observe(this.client.connectRuntime(), context.signal)
        if (start !== undefined) runtimePreparationMs = performance.now() - start
        break
      }
      case 'session-observation': await observe(this.client.connect(), context.signal); break
      case 'input-admission':
        if (!messageIntake && !['manual-actor', 'session-conversation', 'native-conversation'].includes(
          (invocation.args[0] as { admissionIntent?: { kind?: string } } | undefined)?.admissionIntent?.kind ?? '')) {
          await observe(this.client.connect(), context.signal)
        }
        break
      default: preparation satisfies never
    }
    context.signal?.throwIfAborted(); this.assertFence(p.fence)
    if (attachment && this.consumers.get(id) !== original) throw new AgentMuxError('Attachment observation changed while reconnecting its original Core.', 'CONTROL_CANCELLED')
    if (invocation.method === 'submitAgentPrompt') {
      const { signal: _wireSignal, ...prompt } = invocation.args[0]
      invocation.args[0] = { ...prompt, ...(!prompt.admissionIntent && context.signal ? { signal: context.signal } : {}) }
    }
    if (invocation.method === 'readAgentConversation' || invocation.method === 'conversationCheckpoint' || invocation.method === 'readConversationChanges') {
      if (invocation.args.length > 2) throw new AgentMuxError('Conversation reading accepts one original request and cancellation options.', 'INVALID_CONTROL_REQUEST')
      record(invocation.args[1] ?? {}, []) // A wire caller cannot supply a source Host alias.
      if (invocation.method === 'conversationCheckpoint') invocation.args[0] = parseConversationCheckpointInput(invocation.args[0])
    }
    if (context.signal && invocation.method === 'replySessionQuestion') invocation.args[0] = { ...invocation.args[0], signal: context.signal }
    if (context.signal && (invocation.method === 'sessionHistoryPage' || invocation.method === 'sessionHistoryResource' || invocation.method === 'sessionHistoryCheckpoint' || invocation.method === 'readSessionHistoryChanges' || invocation.method === 'conversationCheckpoint' || invocation.method === 'readConversationChanges' || invocation.method === 'readAgentConversation')) invocation.args[1] = { ...invocation.args[1], signal: context.signal }
    if (['readAgentSessionUsage', 'inspectAgentSessionRecord', 'tierAgentSessionRecord', 'deleteAgentSessionRecord'].includes(invocation.method)) {
      if (invocation.args.length > 2) throw new AgentMuxError('Record access accepts one exact request and cancellation options.', 'INVALID_CONTROL_REQUEST')
      record(invocation.args[1] ?? {}, [])
    }
    if (context.signal && (invocation.method === 'readAgentSessionHistory' || invocation.method === 'readAgentSessionUsage' ||
      invocation.method === 'inspectAgentSessionRecord' || invocation.method === 'tierAgentSessionRecord' || invocation.method === 'deleteAgentSessionRecord')) invocation.args[1] = { signal: context.signal }
    if (context.signal && (invocation.method === 'readNativeAgentHistory' || invocation.method === 'readHostNativeAgentHistory' ||
      invocation.method === 'readNativeAgentHistoryResource' || invocation.method === 'readHostNativeAgentHistoryResource')) invocation.args[0] = { ...invocation.args[0], signal: context.signal }
    if (context.signal && (invocation.method === 'clientPerformanceDiagnostics' || invocation.method === 'runtimeDiagnostics' || invocation.method === 'runtimeResourceSnapshot' || invocation.method === 'agentSessionResourceSnapshot' || invocation.method === 'runningSavedAgentResourceSnapshot')) invocation.args[0] = { signal: context.signal }
    if (invocation.method === 'sessionHistorySources') {
      if (invocation.args.length > 1) throw new AgentMuxError('Source observation accepts one exact optional scope.', 'INVALID_CONTROL_REQUEST')
      const scope = record(invocation.args[0] === undefined ? {} : invocation.args[0], ['agentSessionId', 'limit', 'afterAgentSessionId', 'checkOriginalSession'])
      invocation.args = [{ ...scope, ...(context.signal ? { signal: context.signal } : {}) }]
    }
    const source = context.sourceDevice
    const recoveryInput = invocation.method === 'resumeAgent' || invocation.method === 'ensureAgentContinuity' && !!invocation.args[0]?.input
    if (recoveryInput && context.principal?.kind === 'device' && (!source || !context.assertCurrent))
      throw new AgentMuxError('The recovery input needs its original device authorization.', 'CONTROL_UNAVAILABLE')
    if (invocation.method === 'ensureAgentContinuity' && invocation.args[0]?.input) {
      const request = invocation.args[0]
      if (Object.hasOwn(request.input!, 'sourceDevice')) throw new AgentMuxError(
        'Recovery input attribution comes from the original Host.', 'INVALID_CONTROL_REQUEST')
      if (source) invocation.args[0] = { ...request, input: { ...request.input!, sourceDevice: source } }
    }
    // Wire arguments cannot assert authenticated provenance. The original Host supplies it.
    for (const arg of invocation.args) if (arg && typeof arg === 'object' && 'sourceDevice' in arg)
      throw new AgentMuxError('Device origin is supplied by the authenticated Host.', 'INVALID_CONTROL_REQUEST')
    const modifying = recoveryInput || invocation.method === 'tierAgentSessionRecord' || invocation.method === 'deleteAgentSessionRecord' || invocation.method === 'resolveAgentCreation' || invocation.method === 'continueAgentCreation' || continuityControl || invocation.method === 'broadcastMessages' || /^(submit|reply|respond|write|paste|resize|signal|stop|remove|create|resume|reopen|respawn|setAgent|saveAgent|answer|cancel)/.test(invocation.method)
    const first = invocation.args[0] as unknown
    // Match the public human question-reply owner. Only transport-approved
    // user/device intent supplies human authorship; a wire claim cannot name an Agent.
    // A permission decision is the same kind of human answer to an exact pending request.
    if ((invocation.method === 'replySessionQuestion' || invocation.method === 'respondAgentInteraction') &&
        invocation.args[0].externalAction === undefined && context.caller === undefined && context.principal &&
        ['user', 'device'].includes(context.principal.kind)) {
      if (invocation.args.length !== 1 || !first || typeof first !== 'object' || 'authorAgentSessionId' in first || 'caller' in first) {
        throw new AgentMuxError('A human answer cannot assert an Agent author or caller.', 'INVALID_CONTROL_REQUEST')
      }
      rpcString(context.principal.id, 'Transport principal')
      invocation.args[0] = { ...invocation.args[0], authorHuman: true }
    }
    if (source && (invocation.method === 'submitAgentPrompt' || invocation.method === 'submitAgentMessage' || invocation.method === 'broadcastMessages' || invocation.method === 'replySessionQuestion')) invocation.args[0] = { ...invocation.args[0], sourceDevice: source }
    if (source && invocation.method === 'saveAgentFuturePromptIntent') invocation.args[0] = { ...invocation.args[0], sourceDevice: source }
    const operationId = first && typeof first === 'object' && 'operationId' in first ? String(first.operationId) : mintObjectId()
    const recordActivity = async (result: 'confirmed' | 'failed' | 'unknown') => {
      if (!source || !modifying) return
      try { await context.recordDeviceOperation?.(source, invocation.method, invocation.args, result, operationId) } catch { /* Recording failure cannot disable the original input capability. */ }
    }
    await recordActivity('unknown')
    let value: unknown
    try {
    if (invocation.method === 'releaseRunAttachment') {
      const release = original?.runs.get(invocation.args[0].runId)
      original?.runs.delete(invocation.args[0].runId); await release?.()
      if (original) this.pruneConsumer(id, original)
    } else if (invocation.method === 'reattachAgent' || invocation.method === 'attachTerminal' || invocation.method === 'refreshRunAttachment') {
      const target: AgentMuxHostedAttachmentTarget = invocation.method === 'reattachAgent'
        ? { kind: 'agent-session', agentSessionId: invocation.args[0] }
        : { kind: invocation.method === 'attachTerminal' ? 'terminal-run' : 'run', runId: invocation.method === 'attachTerminal' ? invocation.args[0] : invocation.args[0].runId }
      const runId = target.kind === 'agent-session' ? (await observe(this.client.metadata.resolveRaw(target.agentSessionId), context.signal)).run.runId : target.runId
      const events = original?.events
      if (!events || events.closed) throw new AgentMuxError('This invocation needs an output destination. Open the exact Attachment reader; general Session observation is optional.', 'CONTROL_UNAVAILABLE')
      const previous = original!.runs.get(runId)
      const destination: Reader = { initialId: '', sessions: events.sessions, eventDestination: events, get closed() { return events.closed },
        enqueue: chunks => events.enqueue(chunks), fail: error => events.fail(error),
        start: async () => {}, close: () => {} }
      const attached = await this.acquire(target, invocation.args[1] ?? 0, parseTerminalAttachmentRequest(invocation.args[2] ?? 'raw'),
        invocation.method === 'refreshRunAttachment', invocation.method === 'refreshRunAttachment' ? invocation.args[3] : undefined,
        destination, p.fence as AgentMuxRuntimeFence, context.signal)
      if (this.consumers.get(id) !== original || events.closed) { await attached.dispose(); throw new AgentMuxError('The original observation closed during admission.', 'CONTROL_CANCELLED') }
      original!.runs.set(runId, attached.dispose); await previous?.()
      value = attached.value
    } else {
      const operation = this.client[invocation.method] as (...args: unknown[]) => unknown
      const externalAuthor = controlledInput || invocation.method === 'ensureAgentContinuity' ? await this.externalAuthor(invocation) : undefined
      const action = invocation.method === 'respondAgentInteraction' ? invocation.args[0].externalAction : undefined
      const externalAction = action === undefined ? undefined : (() => {
        const identity = parseAgentExternalInteractionAuthor(action), port = this.externalInputAuthority
        if (!port?.assertInteractionCurrent) throw new AgentMuxError('The original external interaction authority is unavailable. Retain its original operation; local responses remain available.', 'EXTERNAL_INTERACTION_AUTHORITY_UNCONFIRMED')
        return { identity, assertCurrent: (intent: import("./client-contract.js").AgentMuxAgentInteractionInput) => port.assertInteractionCurrent!(structuredClone(identity), structuredClone(intent)) }
      })()
      const question = invocation.method === 'replySessionQuestion' ? invocation.args[0].externalAction : undefined
      const externalQuestion = question === undefined ? undefined : (() => {
        const identity = parseAgentExternalInteractionAuthor(question), port = this.externalInputAuthority
        if (!port?.assertQuestionCurrent) throw new AgentMuxError('The original external question authority is unavailable. Retain its original operation; local answers remain available.', 'EXTERNAL_INTERACTION_AUTHORITY_UNCONFIRMED')
        return { identity, assertCurrent: (intent: import("./client-contract.js").AgentMuxSessionQuestionReplyInput) => port.assertQuestionCurrent!(structuredClone(identity), structuredClone(intent)) }
      })()

      const rawContext: import('./agent-input-wait.js').AgentRawInputCallContext = {
        ...(runtimePreparationMs !== undefined ? { runtimePreparationMs } : {}),
        ...(context.signal ? { requestSignal: context.signal } : {}),
        ...(context.assertCurrent ? { assertCurrent: context.assertCurrent } : {})
      }
      if (invocation.method === 'continueAgentCreation' || invocation.method === 'resolveAgentCreation' || invocation.method === 'cancelAgentCreation') {
        await context.assertCurrent?.()
        context.signal?.throwIfAborted(); this.assertFence(p.fence)
      }
      const pending = operation.apply(this.client, postureInput ? [invocation.args[0], { actor: context.principal!, ...(context.signal ? { requestSignal: context.signal } : {}), ...(context.assertCurrent ? { assertCurrent: context.assertCurrent } : {}) } satisfies import('./run-control-context.js').RunControlContext] : rawAgentInput ? [invocation.args[0], rawContext]
        : invocation.method === 'resumeAgent' ? [invocation.args[0], { ...rawContext, ...(source ? { sourceDevice: source } : {}) }]
        : invocation.method === 'resolveAgentCreation' ? [invocation.args[0], rawContext]
        : rawTerminalInput ? [invocation.args[0], invocation.args[1], invocation.args[2], rawContext]
        : (invocation.method === 'readAgentInputMailbox' || invocation.method === 'readAgentInputChanges' || invocation.method === 'readAgentInputResource') ? [invocation.args[0], ...(context.caller ? [context.caller] : [])] : continuityControl || invocation.method === 'ensureAgentContinuity' ? [...invocation.args, {
        ...(context.signal ? { requestSignal: context.signal } : {}),
        ...(context.assertCurrent ? { assertCurrent: context.assertCurrent } : {}),
        ...(invocation.method === 'ensureAgentContinuity' && this.inputContextCaptureReader ? { captureReader: this.inputContextCaptureReader } : {}),
        ...(externalAuthor ? { externalAuthor } : {})
      }] : controlledInput ? [...invocation.args, {
        ...(context.signal ? { requestSignal: context.signal } : {}),
        ...(context.assertCurrent ? { assertCurrent: context.assertCurrent } : {}),
        ...(context.retainAcceptedInputAuthority ? { retainAcceptedInputAuthority: context.retainAcceptedInputAuthority } : {}),
        ...(this.inputContextCaptureReader ? { captureReader: this.inputContextCaptureReader } : {}),
        ...(externalAuthor ? { externalAuthor } : {}),
        ...(externalAction ? { externalAction } : {}),
        ...(externalQuestion ? { externalQuestion } : {})
      } satisfies import('./agent-input-wait.js').AgentInputCallContext] : invocation.args)
      value = invocation.method === 'sessionHistorySources' ? await observe(Promise.resolve(pending), context.signal) : await pending
    }
    } catch (error) { await recordActivity('unknown'); throw error }
    if (invocation.method === 'inspectAgentCreation') value = parseCreationInspection(value, invocation.args[0] as string | { createOperationId: string; agentSessionId?: string })
    if (invocation.method === 'resolveAgentCreation') value = parseCreationInspection(value, parseCreationResolveInput(invocation.args[0]))
    if (invocation.method === 'continueAgentCreation') value = parseCreationContinueReceipt(value, invocation.args[0])
    if (historyRead || invocation.method === 'sessionHistoryResource') {
      context.signal?.throwIfAborted(); this.assertFence(p.fence)
    }
    await recordActivity('confirmed')
    // The transport can close after Core issued the page but before dispatch
    // hands it to the client. Only the undelivered opening belongs to us.
    if (context.signal?.aborted && (invocation.method === 'readAgentConversation' || invocation.method === 'readConversationChanges')) {
      if (opensConversationView(invocation.args[0])) await this.client.releaseConversationView(conversationPageRelease(value as AgentConversationReadPage))
      context.signal.throwIfAborted()
    }
    return { value: encodeHostedValue(invocation.method === 'readAgentMessageQueuePath' ? parseHostedMessageQueuePath(value) : (invocation.method === 'readAgentSession' || invocation.method === 'readAgentSessionForInspection')
      ? parseHostedAgentSessionRead(value, invocation.args[0]) : value) }
  }
  private async acquire(target: AgentMuxHostedAttachmentTarget, afterByte: number, view: AgentMuxRunAttachmentRequest,
    refresh: boolean, operationId: string | undefined, destination: Reader, fence: AgentMuxRuntimeFence, signal?: AbortSignal) {
    if (target.kind === 'terminal-run') await observe(this.client.metadata.assertRawTerminal({ runId: target.runId }), signal)
    const session = target.kind === 'agent-session' ? await observe(this.client.metadata.resolveRaw(target.agentSessionId), signal) : undefined
    signal?.throwIfAborted(); this.assertFence(fence)
    const runId = session?.run.runId ?? (target as { runId: string }).runId
    if (!runId || target.runId !== undefined && target.runId !== runId) throw new AgentMuxError('The Session now refers to another Run.', 'STALE_AGENT_SESSION_BINDING')
    let entry = this.runs.get(runId)
    while (entry?.closing) { await observe(entry.closing, signal); this.assertFence(fence); entry = this.runs.get(runId) }
    let first: Promise<AgentMuxRunAttachment> | undefined
    if (!entry) {
      first = Promise.resolve().then(async () => {
        if (session && this.client.agentSession(session.agentSessionId).run.runId !== runId) throw new AgentMuxError('Session changed while its previous observation closed.', 'STALE_AGENT_SESSION_BINDING')
        return await this.client.refreshRunAttachment({ runId }, afterByte, view, ...(refresh && operationId !== undefined ? [operationId] : []))
      })
      // Every reader observes the opening failure. Only the first needs its replay and restore bytes.
      entry = { readers: new Set(), open: first.then(() => {}) }
      this.runs.set(runId, entry)
    }
    const current = entry
    current.readers.add(destination)
    let released = false
    const dispose = async () => {
      if (released) return; released = true
      current.readers.delete(destination)
      if (!current.readers.size && this.runs.get(runId) === current) {
        current.closing ??= Promise.resolve().then(async () => {
          try { await current.open.catch(() => {}); await this.client.releaseRunAttachment({ runId }) }
          finally { if (this.runs.get(runId) === current) this.runs.delete(runId) }
        })
        await current.closing
      }
    }
    try {
      await observe(current.open, signal)
      const attachment = first ? await first : refresh
        ? await observe(this.client.refreshRunAttachment({ runId }, afterByte, view, operationId), signal)
        : await observe(this.client.readRunReplay({ runId }, afterByte, view), signal)
      signal?.throwIfAborted(); this.assertFence(fence)
      if (attachment.run.runId !== runId || !matchesHostedRun(target, attachment.run)) {
        throw new AgentMuxError('Attachment no longer belongs to its requested owner.', 'RUN_KIND_MISMATCH')
      }
      return { value: session ? { session: this.client.agentSession(session.agentSessionId), attachment } : attachment, dispose }
    } catch (error) {
      const cleanup = dispose().catch(failure => this.releaseUnconfirmed(failure))
      // Cancelling a reader removes its destination now. The exact RunReaders owner
      // retains late opening/detach cleanup; that receipt cannot hold the reader open.
      if (signal?.aborted) void cleanup
      else await cleanup
      throw error
    }
  }
  async subscribe(method: string, params: unknown, emit: Emit, context: Context = {}): Promise<{ initial: unknown; start?(): Promise<void>; dispose(): Promise<void> }> {
    if (!Object.hasOwn(AGENTMUX_HOSTED_RPC_FIELDS, method)) throw new AgentMuxError('Unknown hosted subscription.', 'RPC_METHOD_NOT_FOUND')
    const p = record(params, AGENTMUX_HOSTED_RPC_FIELDS[method as AgentMuxHostedRuntimeMethod]), id = identifier(p.consumerId)
    this.assertFence(p.fence)
    const owner = this.owner()
    if (method === 'runtime.events') {
      const projection = hostedSessionProjection(p.sessions), selected = hostedSessionIds(p.agentSessionIds)
      const consumer = this.observationConsumer(id)
      if (consumer.events && !consumer.events.closed) throw new AgentMuxError('Host consumer already has an event owner.', 'CONTROL_OWNER_BUSY')
      let events: InitialReader
      const dispose = async () => {
        this.eventReaders.remove(events); events.close()
        if (consumer.events !== events) return
        consumer.stopMessages?.(); delete consumer.stopMessages
        delete consumer.events
        // Legacy attachments deliver into this event destination. Independent
        // Attachment and history readers own their own output and remain open.
        const releases = [...consumer.runs.values()]; consumer.runs.clear()
        this.pruneConsumer(id, consumer)
        await Promise.all(releases.map(release => release()))
      }
      try { events = reader(emit, undefined, () => { void dispose().catch(error => this.releaseUnconfirmed(error)) }, true, projection) }
      catch (error) { this.pruneConsumer(id, consumer); throw error }
      consumer.events = events
      this.eventReaders.add(events, selected)
      if (selected === undefined) consumer.stopMessages = this.client.onEvent(event => {
        if (consumer.events !== events || events.closed ||
          event.type !== 'agent-message-changed' && event.type !== 'agent-message-observation') return
        try { events.enqueue(hostedTransfer({ kind: 'event', event }, mintObjectId())) }
        catch (error) { events.fail(error) }
      }, { observeMessages: true })
      if (this.endpointState) events.enqueue(hostedTransfer({ kind: 'event', event: this.endpointState }, mintObjectId()))
      const abort = () => { void dispose().catch(error => this.releaseUnconfirmed(error)) }
      context.signal?.addEventListener('abort', abort, { once: true })
      if (context.signal?.aborted) { await dispose(); throw new AgentMuxError('Host subscription was cancelled.', 'CONTROL_CANCELLED') }
      try {
        const scoped = selected === undefined ? undefined : await this.scopedSessions(selected, context.signal, events)
        const sessions = scoped?.sessions ?? new Map((await observe(this.client.readAgentSessions(), context.signal)).map(session => [session.agentSessionId, session]))
        // Only the full inventory needs to reconcile concurrent changes.
        if (!scoped) for (const id of new Set([...events.metadataIds(), ...this.client.metadata.pendingIds()])) {
          await observe(this.client.metadata.read(id, session => {
            if (events.closed || consumer.events !== events) return
            if (session) sessions.set(id, session)
            else sessions.delete(id)
            events.coverMetadata(id, queued => this.client.metadata.retainObservation(session, queued))
          }, context.signal), context.signal)
        }
        context.signal?.throwIfAborted(); this.assertFence(p.fence)
        if (events.closed || consumer.events !== events) throw new AgentMuxError('Host opening was released.', 'CONTROL_CANCELLED')
        events.begin(this.bootstrapSnapshot([...sessions.values()], projection, selected === undefined ? undefined : { agentSessionIds: selected, missing: [...scoped!.missing], unavailable: [...scoped!.unavailable.values()] }))
      } catch (error) { context.signal?.removeEventListener('abort', abort); await dispose(); throw error }
      return { initial: { owner, transferId: events.initialId }, start: () => events.start(), dispose: async () => {
        context.signal?.removeEventListener('abort', abort); await dispose()
      } }
    }
    const original = this.observationConsumer(id)
    original.pending++
    try {
    if (method === 'runtime.history-watch' || method === 'runtime.conversation-watch') {
      if (method === 'runtime.history-watch' && typeof p.agentSessionId !== 'string') throw new AgentMuxError('History watch requires exact Session identity.', 'INVALID_CONTROL_REQUEST')
      let stopped = false, observer: Awaited<ReturnType<AgentMuxClient['observeSessionHistory']>> | Awaited<ReturnType<AgentMuxClient['observeConversation']>> | undefined
      let consumer!: Reader
      let observerReleased = false
      const releaseObserver = (value: NonNullable<typeof observer>) => {
        if (observerReleased) return
        observerReleased = true
        try { value.dispose() } catch (error) { this.releaseUnconfirmed(error) }
      }
      const stop = () => {
        if (stopped) return
        stopped = true; if (observer) releaseObserver(observer)
        original.histories.delete(stop); this.pruneConsumer(id, original)
        const ended = consumer.closed; consumer.close()
        if (!ended) { try { void Promise.resolve(emit({ type: 'end', data: { reason: 'consumer-released' } })).catch(() => {}) } catch { /* One observer callback cannot retain another lease. */ } }
      }
      consumer = reader(emit, {}, stop)
      const watchOptions = { ...record(decodeHostedValue(p.options ?? {}), method === 'runtime.conversation-watch' ? [] : undefined), ...(context.signal ? { signal: context.signal } : {}) }
      const opening = method === 'runtime.conversation-watch'
        ? this.client.observeConversation(p.reference as import('./conversation.js').ConversationRef, observation => {
          if (stopped || this.consumers.get(id) !== original) return
          try { consumer.enqueue(hostedTransfer({ kind: 'conversation', observation }, mintObjectId())) } catch (error) { consumer.fail(error) }
        }, watchOptions)
        : this.client.observeSessionHistory(p.agentSessionId as string, observation => {
          if (stopped || this.consumers.get(id) !== original) return
          try { consumer.enqueue(hostedTransfer({ kind: 'history', observation }, mintObjectId())) } catch (error) { consumer.fail(error) }
        }, watchOptions)
      // The Provider/Core may still finish acquiring after this reader is cancelled.
      // Its exact late handle is released once without retaining Consumer.pending.
      const trackedOpening = opening.then(value => {
        observer = value
        if (stopped) releaseObserver(value)
        return value
      })
      try {
        observer = await observe(trackedOpening, context.signal)
        if (method === 'runtime.history-watch') this.assertFence(p.fence)
      } catch (error) { stop(); throw error }
      if (stopped || this.consumers.get(id) !== original || context.signal?.aborted) {
        releaseObserver(observer); throw new AgentMuxError('History consumer closed while its native observer was acquired.', 'CONTROL_CANCELLED')
      }
      original.histories.add(stop)
      return { initial: method === 'runtime.conversation-watch' ? { owner, opening: { hostId: (observer as import('./conversation-changes.js').ConversationObservationHandle).hostId, agentSessionId: (observer as import('./conversation-changes.js').ConversationObservationHandle).agentSessionId, sourceHostId: (observer as import('./conversation-changes.js').ConversationObservationHandle).sourceHostId, scope: (observer as import('./conversation-changes.js').ConversationObservationHandle).scope, coverage: (observer as import('./conversation-changes.js').ConversationObservationHandle).coverage } } : { owner, source: (observer as import('./types.js').AgentSessionHistoryObservationHandle).source }, start: () => consumer.start(), dispose: async () => stop() }
    }
    if (method !== 'runtime.attachment-watch' && method !== 'runtime.replay-watch') throw new AgentMuxError('Unknown hosted subscription.', 'RPC_METHOD_NOT_FOUND')
    await observe(this.client.connectRuntime(), context.signal)
    this.assertFence(p.fence)
    const target = record(p.target) as AgentMuxHostedAttachmentTarget, afterByte = count(p.afterByte)
    const view = parseTerminalAttachmentRequest(p.view)
    if (target.kind !== 'agent-session' && target.kind !== 'terminal-run' && target.kind !== 'run') throw new AgentMuxError('Invalid Attachment target or view.', 'INVALID_CONTROL_REQUEST')
    if (target.kind === 'agent-session' && typeof target.agentSessionId !== 'string' || target.kind !== 'agent-session' && typeof target.runId !== 'string') throw new AgentMuxError('Invalid Attachment identity.', 'INVALID_CONTROL_REQUEST')
    if (method === 'runtime.replay-watch') {
      const throughByte = 'throughByte' in target ? count(target.throughByte) : undefined
      if (throughByte !== undefined && (target.kind !== 'run' || view !== 'raw' || throughByte < afterByte))
        throw new AgentMuxError('Only an exact raw Run replay can specify an end byte.', 'INVALID_CONTROL_REQUEST')
      const session = target.kind === 'agent-session' ? await observe(this.client.metadata.resolveRaw(target.agentSessionId), context.signal) : undefined
      context.signal?.throwIfAborted(); this.assertFence(p.fence)
      const runId = session?.run.runId ?? target.runId!
      if (target.runId !== undefined && runId !== target.runId) throw new AgentMuxError('The Session now refers to another Run.', 'STALE_AGENT_SESSION_BINDING')
      if (target.kind === 'terminal-run') await observe(this.client.metadata.assertRawTerminal({ runId }), context.signal)
      const attachment = throughByte === undefined
        ? await observe(this.client.readRunReplay({ runId }, afterByte, view), context.signal)
        : await observe(this.client.readRunReplay({ runId }, afterByte, 'raw', throughByte), context.signal)
      if (attachment.run.runId !== runId || ('terminal' in attachment && !matchesHostedRun(target, attachment.run))) throw new AgentMuxError('Replay no longer belongs to its requested owner.', 'RUN_KIND_MISMATCH')
      context.signal?.throwIfAborted(); this.assertFence(p.fence)
      if (this.consumers.get(id) !== original) throw new AgentMuxError('Replay consumer closed during observation admission.', 'CONTROL_CANCELLED')
      let consumer!: Reader
      const dispose = async () => { consumer.close(); original.readers.delete(dispose); this.pruneConsumer(id, original) }
      consumer = 'source' in attachment
        ? reader(emit, attachment, () => { void dispose() })
        : attachmentReader(emit, session ? { session, attachment } : attachment, () => { void dispose() })
      original.readers.add(dispose)
      return { initial: { owner, transferId: consumer.initialId }, start: async () => {
        await consumer.start(); if (!consumer.closed) await emit({ type: 'end', data: { runId, reason: 'replay-complete' } })
      }, dispose }
    }
    const pending: AgentMuxHostedTransferChunk[][] = []
    let bytes = 0, failed: unknown, output: Reader | undefined, release: (() => Promise<void>) | undefined
    const destination: Reader = { initialId: '', sessions: 'full', get closed() { return output?.closed ?? failed !== undefined },
      enqueue(chunks, metadata) {
        // A newly opening reader confirms its own initial cut. Existing readers receive
        // the recovery fact once; replaying it through both leases duplicates the notice.
        if (!output && metadata?.type === 'attachment-state' && metadata.state === 'restored') return
        if (output) output.enqueue(chunks)
        else if (failed === undefined) {
          bytes += chunks.reduce((sum, chunk) => sum + chunk.dataBase64.length, 0)
          if (bytes > AGENTMUX_HOSTED_TRANSFER_MAX_BYTES * 2) { failed = new AgentMuxError('This initial reader fell behind; its Run remains live.', 'RUNTIME_READER_BUDGET_EXCEEDED'); pending.length = 0 }
          else pending.push(chunks)
        }
      }, fail(error) { if (output) output.fail(error); else { failed = error; pending.length = 0 } }, start: async () => {}, close() { pending.length = 0; output?.close() } }
    let released = false
    const dispose = async () => { if (released) return; released = true; destination.close(); original.readers.delete(dispose); this.pruneConsumer(id, original); await release?.() }
    try {
      const acquired = await this.acquire(target, afterByte, view, p.refresh === true,
        typeof p.operationId === 'string' ? p.operationId : undefined, destination, p.fence as AgentMuxRuntimeFence, context.signal)
      release = acquired.dispose
      if (failed !== undefined) throw failed
      if (this.consumers.get(id) !== original || original.events?.closed) throw new AgentMuxError('Consumer closed during Attachment admission.', 'CONTROL_CANCELLED')
      output = attachmentReader(emit, acquired.value, () => { void dispose().catch(error => this.releaseUnconfirmed(error)) })
      for (const chunks of pending) output.enqueue(chunks)
      pending.length = 0; original.readers.add(dispose)
      const observedOwner = this.owner()
      this.assertFence(p.fence)
      return { initial: { owner: observedOwner, transferId: output.initialId }, start: () => output!.start(), dispose }
    } catch (error) { await dispose().catch(failure => this.releaseUnconfirmed(failure)); throw error }
    } finally { original.pending--; this.pruneConsumer(id, original) }
  }
  async releaseConsumer(id: string): Promise<boolean> {
    const consumer = this.consumers.get(id)
    if (!consumer) return false
    consumer.stopMessages?.(); delete consumer.stopMessages
    if (consumer.events) this.eventReaders.remove(consumer.events)
    consumer.events?.close()
    for (const release of [...consumer.histories]) release()
    const releases = await Promise.allSettled([...consumer.readers, ...consumer.runs.values()].map(release => release()))
    if (this.consumers.get(id) === consumer) this.consumers.delete(id)
    const errors = releases.flatMap(value => value.status === 'rejected' ? [value.reason] : [])
    if (errors.length) throw new AggregateError(errors, 'Consumer observation release is unconfirmed; no Run was stopped.')
    return true
  }
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true; this.unsubscribe()
    await Promise.all([...this.consumers.keys()].map(id => this.releaseConsumer(id)))
  }
}
