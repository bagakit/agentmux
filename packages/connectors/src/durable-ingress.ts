import { canWakeOwnedInput, originalInputAcceptance, originalInputCanRejoin, projectInputReceipt } from '@agentmux/core/input-receipt-projection'
import { connectionApplicationScope } from '@agentmux/core/connections'
import { ensureSenderIndex } from './ingress-senders.js'
import { grantAuthorReference, inheritanceId } from './effective-grant.js'
import { parseExternalConversationReference, type AgentExternalAuthoritySource, type AgentExternalConversationAuthority, type AgentExternalConversationReference } from '@agentmux/core'
import { isDeepStrictEqual } from 'node:util'
import { createHash } from 'node:crypto'
import { ConversationActions, externalActionIntentDigest } from './conversation-actions.js'
import { readRoomPublicationBinding, sameRoomPublication, parseConnectionQuestionAnswerSubmissions } from '@agentmux/core/connections'
import { mintObjectId, AgentMuxError, observeRead, parseAgentExternalMessageAuthor, agentInteractionIntentDigest, sessionSemanticResumeSourceRuns, type AgentInputCallContext, type AgentMuxClient, type AgentMuxMessageEnvelope } from '@agentmux/core'
import { AgentMuxRpcError } from '@agentmux/core/public-rpc-http'
import { CONNECTION_INGRESS_AUTHORITY_CODES, connectionDiagnosisIntakeCodes, parseConnectionActor, parseConnectionIngressRecord, parseIngressParams, parseIngressResult, type ConnectionConfig, type ConnectionIngressAuthority, type ConnectionIngressAuthorityCode, type ConnectionIngressInspection, type ConnectionIngressListInput, type ConnectionIngressMessage, type ConnectionIngressAction, type ConnectionIngressPort, type ConnectionIngressRecord, type RoomBinding, type RoomBindingReadPort } from '@agentmux/core/connections'
import type { ConnectionHost } from './connection-host.js'
import { parseChannelTranscriptQuote, parseChannelQuoteRange, parseChannelQuoteGaps, type ChannelQuoteRange, type ChannelTranscriptQuote, type AgentSessionHistorySource } from '@agentmux/core'
import { ingressContextRevision, IngressContextPositions, unavailableChannelQuote } from './ingress-context.js'
import type { ConnectionIngressInspectInput, ConnectionIngressReadContext, ConnectionIngressRuntimeObservation, ConnectionIngressRejoinInput, ConnectionIngressRejoinAction, ConnectionIngressRejoinSource, ConnectionIngressRejoinContext, RoomBindingCallContext } from '@agentmux/core/connections'

/** Returned only by a Host-registered adapter after verifying the original transport proof. */
export type VerifiedIngressMessage = {
  kind?: never
  eventId: string; messageId: string; externalConversationId: string
  conversationKind?: 'direct' | 'group'
  actor: import('@agentmux/core/connections').ConnectionActor
  body: string
  /** Original platform addressing facts, not body matching. */
  selection: 'mention' | 'reply' | 'message'
  /** Frozen native parent identity; its presence alone never qualifies a bot reply. */
  replyToMessageId?: string
  /** No text projection exists; retain the complete raw event and refuse only this input. */
  unsupportedContent?: true
  /** The receiver has not confirmed its native initial stream boundary. This is an admission observation, not an immutable message fact. */
  sourceBoundaryUnconfirmed?: true
}
/** One retained message with its native addressing facts, for owner-private projections. */
export type IngressApplicationMessage = { sequence: number; record: ConnectionIngressMessage; selection: VerifiedIngressMessage['selection']; replyToMessageId: string | null }
export type VerifiedIngressAction = Pick<import('@agentmux/core/connections').ConnectionIngressAction,
  'kind' | 'eventId' | 'actor' | 'externalConversationId' | 'sourceMessageId' | 'actionRef' | 'answers'>
export type VerifiedIngressEvent = VerifiedIngressMessage | VerifiedIngressAction
export type ConnectionQuestionFormInput = {
  connectionId: string; application: ConnectionConfig['application']; actor: NonNullable<ConnectionIngressAction['actor']>
  externalConversationId: string; sourceMessageId: string; actionRef: string
}
export type ConnectionQuestionForm = { questions: import('@agentmux/core').AgentSessionHistoryQuestion[]; status: 'pending' }
export interface IngressAuthenticator {
  readonly adapterId: string
  /** Own signature/token verification and issuer checks. Never expose this port over RPC. */
  verify(config: ConnectionConfig, raw: string, transportProof?: unknown): Promise<VerifiedIngressEvent>
  /** Read the exact parent after persistence/ACK, outside original Core input admission. */
  qualifyReply?(config: ConnectionConfig, event: Readonly<VerifiedIngressEvent>, raw: string, credential: string, signal: AbortSignal): Promise<'reply' | 'message' | 'unknown'>
  /** Native history is quoted data, never another authenticated input or grant. */
  readHistory?(config: ConnectionConfig, input: { externalConversationId: string; range: ChannelQuoteRange; knownThreadIds?: string[]; assertCurrent?(): void; snapshot?(read: () => ChannelTranscriptQuote): void }, credential: string, signal: AbortSignal): Promise<ChannelTranscriptQuote>
}
export type DurableIngressCore = Pick<AgentMuxClient, 'recordExternalConversationMessage' | 'submitAgentMessage' | 'rejoinAgentInputWaiting' | 'ensureAgentContinuity'> & Partial<Pick<AgentMuxClient, 'readAgentInputChanges' | 'agentSession' | 'onEvent' | 'respondAgentInteraction' | 'inspectAgentInteractionOperation' | 'replySessionQuestion' | 'inspectAgentPromptSubmission' | 'runtimeSubject'>> & {
  /** Borrowed readonly context only; never occupies Core's original caller argument. */
  inspectAgentInput(selector: Parameters<AgentMuxClient['inspectAgentInput']>[0], caller?: Parameters<AgentMuxClient['inspectAgentInput']>[1], observation?: { signal?: AbortSignal }): ReturnType<AgentMuxClient['inspectAgentInput']>
  readAgentSession(id: string, expectedRuntimeId?: string): ReturnType<AgentMuxClient['readAgentSession']>
  providers?: { get(id: string): { catalog: import('@agentmux/core').AgentCatalogEntry } }
}
export type DurableIngressOptions = {
  connections: ConnectionHost
  bindings: RoomBindingReadPort
  authenticators: readonly IngressAuthenticator[]
  /** Resolve only an authenticated, retained, unclaimed input before borrowing Core. */
  moteGroupAtIntake?(input: { application: ConnectionConfig['application']; externalConversationId: string }): NonNullable<ConnectionIngressMessage['group']>['mote']
  groupBindingAtIntake?(input: { application: ConnectionConfig['application']; externalConversationId: string }): RoomBinding | null
  prepareInput?(record: ConnectionIngressMessage, selection?: VerifiedIngressMessage['selection']): Promise<{ state: 'ready'; groupBinding?: RoomBinding; guidance?: NonNullable<NonNullable<ConnectionIngressMessage['group']>['mote']>['guidance'] } | { state: 'refused'; code: string }>
  /** Original immutable logical Main Session admission. The input owner freezes its Run after preparation. */
  inputRoute?(record: ConnectionIngressMessage): { binding: RoomBinding; moteReply?: import('@agentmux/core/mote-chat').MoteChatReplyReference; unavailable?: { code: string } } | undefined
  /** Original admission owner may address its durable conversation for future input. */
  inputTarget?(record: ConnectionIngressMessage, binding: RoomBinding): import('@agentmux/core').AgentDirectedPromptTarget | undefined
  /** Optional publication feedback follows authorized intake, never owns Agent input. */
  queryReceived?(binding: RoomBinding, record: ConnectionIngressMessage): void
  /** Borrow original confirmed publication identities; never a second history or authority owner. */
  contextPublications?: Pick<import('./publication-store.js').PublicationStore, 'knownContextMessages'>
  /** Return the original executing Host's client; Region occupants and focus are not routes. */
  core(hostId: string, executionRuntimeId?: string): DurableIngressCore | undefined
  /** Existing confirmed configured-owner metadata only; never performs I/O before native ACK. */
  authoritySource?(hostId: string, executionRuntimeId?: string): AgentExternalAuthoritySource | undefined
}
type ContextPreparation = {
  revision: number; observationId: string; phase: 'position' | 'credential' | 'history' | 'ended'
  target: { hostId: string; agentSessionId: string; expectedRun: { runId: string }; author: import('@agentmux/core').AgentExternalMessageAuthor; source?: AgentSessionHistorySource }
  range: ChannelQuoteRange; gaps: ChannelTranscriptQuote['gaps']; quote?: ChannelTranscriptQuote
}
type IngressRejoinRecord = { actor: RoomBindingCallContext['actor']; action: ConnectionIngressRejoinAction; preparationRevision?: number }
type RetryDelay = { failures: number; nextAt: number; refusal?: { error: AgentMuxError; ref?: import('@agentmux/core').AgentInputWaitRef } }
type IngressWork = { capture?: Promise<ConnectionIngressMessage>; promise?: Promise<ConnectionIngressInspection>; observer?: {
  observationId: string; abort: AbortController; snapshot?: () => ChannelTranscriptQuote
} }
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const intakeRows = 'SELECT sequence,connection_id,ingress_id,record_json FROM connection_ingress_message UNION ALL SELECT intake_sequence AS sequence,connection_id,ingress_id,record_json FROM connection_ingress_event WHERE record_json IS NOT NULL'
const unroutedGroup = `json_extract(record_json,'$.conversationKind')='group' AND json_extract(record_json,'$.state')='refused'
  AND json_extract(record_json,'$.code')='INGRESS_BINDING_UNAVAILABLE'
  AND json_extract(record_json,'$.group.target') IS NULL AND json_extract(record_json,'$.group.mote') IS NULL`
const unfinishedMessage = `(json_extract(record_json,'$.state')='received' OR (
  json_extract(record_json,'$.group.target.agentSessionId') IS NOT NULL AND json_extract(record_json,'$.group.mote') IS NULL
  AND COALESCE(json_extract(record_json,'$.code'),'')!='INGRESS_CONTENT_UNSUPPORTED'
  AND (json_extract(record_json,'$.group.recording.state')='unavailable' OR
    (json_extract(record_json,'$.group.recorded') IS NULL AND json_extract(record_json,'$.group.recording.state') IS NULL))))`
const unfinishedAction = "json_extract(record_json,'$.state')='received'"
const recoveryOperationId = (ref: import('@agentmux/core').AgentInputWaitRef) => createHash('sha256')
  .update(JSON.stringify(['connector-input', ref.key, ref.waitGeneration])).digest('hex')
export function isIngressAuthorityRefusal(error: unknown): boolean {
  return error instanceof AgentMuxError && ['INGRESS_BINDING_UNAVAILABLE', 'INGRESS_ACTOR_NOT_AUTHORIZED', 'INGRESS_AUTHORITY_REVISED'].includes(error.code)
}
function receiverAction(receipt: import('@agentmux/core').AgentInputSubmissionReceipt) {
  if (receipt.control.state === 'stopped-before-dispatch' || receipt.status === 'not-applied') return 'backoff'
  // An ambiguous effect is not an invitation to prepare a recipient again.
  // Only Core can offer the original interrupted handoff, under its existing gate.
  if (originalInputAcceptance(receipt)) return 'settled'
  if (receipt.status !== 'waiting' && receipt.status !== 'unknown') return 'settled'
  return originalInputCanRejoin(receipt) || canWakeOwnedInput(receipt) ? 'wake' : 'observe'
}
function fail(code: string): never { throw new AgentMuxError('This external intake cannot use the original target or authority. Existing Agents and inputs are retained.', code) }
function verified(value: VerifiedIngressEvent): VerifiedIngressEvent {
  const text = (v: unknown): string => { if (typeof v !== 'string' || !v.trim() || v.length > 16_384 || /[\u0000-\u001f\u007f]/u.test(v)) fail('INVALID_CONNECTION_INGRESS'); return v as string }
  if (value.kind === 'action') return { kind: 'action', eventId: text(value.eventId),
    ...(value.actor === undefined ? {} : { actor: parseConnectionActor(value.actor) }),
    ...(value.externalConversationId === undefined ? {} : { externalConversationId: text(value.externalConversationId) }),
    ...(value.sourceMessageId === undefined ? {} : { sourceMessageId: text(value.sourceMessageId) }),
    ...(value.actionRef === undefined ? {} : { actionRef: text(value.actionRef) }),
    ...(value.answers === undefined ? {} : { answers: parseConnectionQuestionAnswerSubmissions(value.answers) }) }
  if (value.kind !== undefined || typeof value.body !== 'string' || !['mention', 'reply', 'message'].includes(value.selection)) fail('INVALID_CONNECTION_INGRESS')
  if (value.conversationKind !== undefined && !['direct', 'group'].includes(value.conversationKind)) fail('INVALID_CONNECTION_INGRESS')
  if (value.unsupportedContent !== undefined && value.unsupportedContent !== true) fail('INVALID_CONNECTION_INGRESS')
  if (value.sourceBoundaryUnconfirmed !== undefined && value.sourceBoundaryUnconfirmed !== true) fail('INVALID_CONNECTION_INGRESS')
  return { eventId: text(value.eventId), messageId: text(value.messageId), externalConversationId: text(value.externalConversationId), actor: parseConnectionActor(value.actor), body: value.body, selection: value.selection, ...(value.conversationKind === undefined ? {} : { conversationKind: value.conversationKind }),
    ...(value.replyToMessageId === undefined ? {} : { replyToMessageId: text(value.replyToMessageId) }), ...(value.unsupportedContent ? { unsupportedContent: true } : {}), ...(value.sourceBoundaryUnconfirmed ? { sourceBoundaryUnconfirmed: true } : {}) }
}
function nativeEventFacts(event: VerifiedIngressEvent) {
  if (event.kind === 'action') return event
  const { sourceBoundaryUnconfirmed: _observation, ...facts } = event
  return facts
}

/** A new decoder can read previously unsupported content. Only the identical delivery may reuse its original refusal. */
function newlyReadableContent(event: VerifiedIngressEvent, saved: string): boolean {
  if (event.kind === 'action' || event.unsupportedContent) return false
  const original: VerifiedIngressEvent = JSON.parse(saved)
  return original.kind !== 'action' && original.unsupportedContent === true &&
    isDeepStrictEqual(original, { ...nativeEventFacts(event), body: original.body, unsupportedContent: true })
}

function needsReplyAddress(binding: RoomBinding, event: VerifiedIngressMessage, record: ConnectionIngressMessage): boolean {
  return binding.scope.input === 'mentions-and-replies' && event.selection === 'message' && !record.group?.mote?.guidance
}

/** Durable transport admission only. The original Core queue owns all Agent input and delivery facts. */
export class DurableIngressHost implements ConnectionIngressPort {
  readonly permissions: ConversationActions
  /** Host-private read for a native modal; submitting still enters the original durable action owner. */
  questionForm(input: ConnectionQuestionFormInput): ConnectionQuestionForm | null { return this.permissions.questionForm(input) }
  private readonly database
  private readonly authenticators: Map<string, IngressAuthenticator>
  private readonly pending = new Map<string, IngressWork>()
  private readonly recoveryDelay = new Map<string, RetryDelay>()
  private readingNativeHistory = false
  private readonly recording = new Map<string, Promise<ConnectionIngressMessage>>()
  private indexedRecovery = false
  private readonly recordingDelay = new Map<string, RetryDelay>()
  private contextPositions: IngressContextPositions | undefined
  private readonly historyAbort = new AbortController()
  constructor(private readonly options: DurableIngressOptions) {
    this.permissions = new ConversationActions(options)
    this.database = options.connections.database
    this.authenticators = new Map(options.authenticators.map(port => [port.adapterId, port]))
    if (this.authenticators.size !== options.authenticators.length) fail('INGRESS_AUTHENTICATOR_CONFLICT')
    this.safe(() => this.database.exec(`
      CREATE TABLE IF NOT EXISTS connection_ingress_inheritance (operation_id TEXT PRIMARY KEY, inherited_by TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS connection_ingress_message (sequence INTEGER PRIMARY KEY AUTOINCREMENT, ingress_id TEXT NOT NULL UNIQUE, domain TEXT NOT NULL, app_id TEXT NOT NULL, message_id TEXT NOT NULL, connection_id TEXT NOT NULL, event_json TEXT NOT NULL, record_json TEXT NOT NULL, UNIQUE(domain, app_id, message_id));
      CREATE TABLE IF NOT EXISTS connection_ingress_event (domain TEXT NOT NULL, app_id TEXT NOT NULL, event_id TEXT NOT NULL, ingress_id TEXT NOT NULL, event_json TEXT NOT NULL, raw_payload TEXT NOT NULL, PRIMARY KEY(domain, app_id, event_id));
      CREATE INDEX IF NOT EXISTS connection_ingress_query_input ON connection_ingress_message(json_extract(record_json,'$.input.hostId'),json_extract(record_json,'$.input.agentSessionId'),json_extract(record_json,'$.input.expectedRun.runId'),json_extract(record_json,'$.input.messageId'));
      CREATE INDEX IF NOT EXISTS connection_ingress_received ON connection_ingress_message(connection_id,sequence) WHERE json_extract(record_json,'$.state')='received';
      CREATE INDEX IF NOT EXISTS connection_ingress_direct_application ON connection_ingress_message(domain,app_id,sequence) WHERE json_extract(record_json,'$.conversationKind')='direct';
      CREATE INDEX IF NOT EXISTS connection_ingress_message_application ON connection_ingress_message(domain,app_id,sequence);
      CREATE INDEX IF NOT EXISTS connection_ingress_unrouted_group ON connection_ingress_message(connection_id,domain,app_id) WHERE ${unroutedGroup};
      CREATE UNIQUE INDEX IF NOT EXISTS connection_ingress_input_operation ON connection_ingress_message(json_extract(record_json,'$.input.operationId')) WHERE json_extract(record_json,'$.input.operationId') IS NOT NULL;
    `))
    ensureSenderIndex(this.database)
    // Action receipts belong to the original authenticated event, not a fabricated platform message.
    this.transaction(() => {
      // A derived work index on the original intake, never an input receipt or another queue.
      // Existing claims are observed once in bounded pages before they can leave this index.
      const messageColumns = this.database.prepare('PRAGMA table_info(connection_ingress_message)').all().map(column => column.name)
      if (!messageColumns.includes('context_json')) this.database.exec('ALTER TABLE connection_ingress_message ADD COLUMN context_json TEXT')
      if (!messageColumns.includes('rejoin_json')) this.database.exec("ALTER TABLE connection_ingress_message ADD COLUMN rejoin_json TEXT NOT NULL DEFAULT '{}'")
      if (!messageColumns.includes('input_settled')) this.database.exec('ALTER TABLE connection_ingress_message ADD COLUMN input_settled INTEGER NOT NULL DEFAULT 0')
      this.database.exec("CREATE INDEX IF NOT EXISTS connection_ingress_pending_input ON connection_ingress_message(connection_id,sequence) WHERE input_settled=0 AND json_extract(record_json,'$.state')='claimed'")
      const columns = this.database.prepare('PRAGMA table_info(connection_ingress_event)').all().map(column => column.name)
      for (const [name, type] of [['record_json', 'TEXT'], ['connection_id', 'TEXT'], ['intake_sequence', 'INTEGER']]) {
        if (!columns.includes(name)) this.database.exec(`ALTER TABLE connection_ingress_event ADD COLUMN ${name} ${type}`)
      }
      this.database.exec(`CREATE UNIQUE INDEX IF NOT EXISTS connection_ingress_action_sequence ON connection_ingress_event(intake_sequence) WHERE record_json IS NOT NULL; CREATE UNIQUE INDEX IF NOT EXISTS connection_ingress_action_identity ON connection_ingress_event(ingress_id) WHERE record_json IS NOT NULL; CREATE INDEX IF NOT EXISTS connection_ingress_action_connection ON connection_ingress_event(connection_id,intake_sequence) WHERE record_json IS NOT NULL; CREATE INDEX IF NOT EXISTS connection_ingress_message_connection ON connection_ingress_message(connection_id,sequence); CREATE INDEX IF NOT EXISTS connection_ingress_message_audience ON connection_ingress_message(domain,app_id,json_extract(record_json,'$.externalConversationId'),sequence); CREATE INDEX IF NOT EXISTS connection_ingress_event_audience ON connection_ingress_event(domain,app_id,json_extract(record_json,'$.externalConversationId'),intake_sequence) WHERE record_json IS NOT NULL;`)
      this.database.exec("CREATE INDEX IF NOT EXISTS connection_ingress_action_input_operation ON connection_ingress_event(json_extract(record_json,'$.input.operationId')) WHERE record_json IS NOT NULL AND json_extract(record_json,'$.input.operationId') IS NOT NULL")
    })
    // Derived partial indexes only. A failed rebuild must leave the prior storage and live intake usable.
    try {
      this.transaction(() => this.database.exec(`
        CREATE INDEX IF NOT EXISTS connection_ingress_pending_group_or_message ON connection_ingress_message(connection_id,sequence) WHERE ${unfinishedMessage};
        CREATE INDEX IF NOT EXISTS connection_ingress_unfinished_action ON connection_ingress_event(connection_id,intake_sequence) WHERE record_json IS NOT NULL AND ${unfinishedAction};
        DROP INDEX IF EXISTS connection_ingress_unfinished_message;`))
      this.indexedRecovery = true
    } catch { /* Keep the same cursor but bound the physical page before testing eligibility. */ }
    try { this.contextPositions = new IngressContextPositions(this.database) }
    catch { /* Each original preparation exposes this metadata observation gap. */ }
  }
  /** Feedback borrows this original input owner; events only invalidate exact receipt reads. */
  observeQueryInputs(binding: RoomBinding, wake: () => void): () => void {
    const client = this.options.core(binding.executionHostId, binding.executionRuntimeId)
    if (!client?.onEvent) throw new AgentMuxError('Original input observation is unavailable.', 'INGRESS_TARGET_UNCONFIRMED')
    return client.onEvent(event => {
      if (event.type === 'agent-input' && event.receipt.key.agentSessionId === binding.agentSessionId ||
          event.type === 'agent-input-recorded' && event.agentSessionId === binding.agentSessionId ||
          event.type === 'attachment-state' && event.agentSessionId === binding.agentSessionId && event.state === 'restored' ||
          event.type === 'connection-state' && event.state === 'restored' ||
          event.type === 'control-endpoint-state' && event.state === 'available') wake()
    })
  }
  async readQueryInputChanges(binding: RoomBinding, input: import('@agentmux/core').AgentInputChangesRead): Promise<import('@agentmux/core').AgentInputChangesPage> {
    const client = this.options.core(binding.executionHostId, binding.executionRuntimeId)
    if (!client?.readAgentInputChanges || input.agentSessionId !== binding.agentSessionId)
      throw new AgentMuxError('Original input changes cannot be observed.', 'INGRESS_TARGET_UNCONFIRMED')
    return await client.readAgentInputChanges(input)
  }
  /** Current original author authority; never grants access from a feedback operation or a label. */
  queryAuthorized(query: ConnectionIngressMessage): boolean {
    try { this.authorize(query, query.input); return true } catch { return false }
  }
  /** Cancels only optional original history observation, never an Agent or a Core input. */
  close(): void { this.historyAbort.abort() }
  private safe<T>(read: () => T): T {
    try { return read() } catch (error) {
      if (error instanceof AgentMuxError) throw error
      throw new AgentMuxError('External intake storage is unconfirmed. Do not acknowledge or replay input; inspect the original intake. Existing Agents remain available.', 'INGRESS_STORAGE_UNCONFIRMED')
    }
  }
  private transaction<T>(run: () => T): T {
    return this.safe(() => {
      this.database.exec('BEGIN IMMEDIATE')
      try { const result = run(); this.database.exec('COMMIT'); return result }
      catch (error) { try { this.database.exec('ROLLBACK') } catch { /* A lost commit ACK keeps original intake identities. */ } throw error }
    })
  }
  /** Original local source read for an exact authored reply; no Core or platform effect. */
  readMessage(ingressId: string): ConnectionIngressMessage | null {
    const record = this.read(ingressId)
    return record && record.kind !== 'action' ? record : null
  }
  private read(ingressId: string): ConnectionIngressRecord | null {
    return this.safe(() => { const row = this.database.prepare('SELECT record_json FROM connection_ingress_message WHERE ingress_id=? UNION ALL SELECT record_json FROM connection_ingress_event WHERE ingress_id=? AND record_json IS NOT NULL').get(ingressId, ingressId); return row ? parseConnectionIngressRecord(JSON.parse(String(row.record_json))) : null })
  }
  private nextSequence(): number {
    return Number(this.database.prepare('SELECT max(sequence) AS sequence FROM (SELECT max(sequence) AS sequence FROM connection_ingress_message UNION ALL SELECT max(intake_sequence) AS sequence FROM connection_ingress_event WHERE record_json IS NOT NULL)').get()!.sequence ?? 0) + 1
  }
  private write<T extends ConnectionIngressRecord>(record: T): T {
    const value = parseConnectionIngressRecord(record)
    this.database.prepare(value.kind === 'action' ? 'UPDATE connection_ingress_event SET record_json=? WHERE ingress_id=? AND record_json IS NOT NULL' : 'UPDATE connection_ingress_message SET record_json=? WHERE ingress_id=?').run(JSON.stringify(value), value.ingressId)
    return value as T
  }
  private assertService(connectionId: string): void {
    const connection = this.options.connections.readConfiguration(connectionId)
    if (!connection) fail('INGRESS_CONNECTION_UNAVAILABLE')
    try { this.options.connections.assertServiceEnabled(connection.config.adapterId) }
    catch (error) { fail(error instanceof AgentMuxError && error.code === 'CONNECTION_SERVICE_DISABLED' ? 'INGRESS_SERVICE_DISABLED' : 'INGRESS_SERVICE_UNCONFIRMED') }
  }
  /** Authenticate, retain the complete original event, then ACK. ACK certifies persistence alone. */
  async receive(input: { connectionId: string; raw: string; transportProof?: unknown }, acknowledge: () => void | Promise<void>): Promise<{ ingress: ConnectionIngressRecord; duplicate: 'event' | 'message' | null }> {
    input = { ...input }
    this.assertService(input.connectionId)
    const connection = this.options.connections.readConfiguration(input.connectionId)
    if (!connection?.config.enabled) fail('INGRESS_CONNECTION_UNAVAILABLE')
    const authenticator = this.authenticators.get(connection.config.adapterId)
    if (!authenticator || typeof input.raw !== 'string') fail('INGRESS_AUTHENTICATION_UNAVAILABLE')
    let event: VerifiedIngressEvent
    try { event = verified(await authenticator.verify(structuredClone(connection.config), input.raw, input.transportProof)) }
    catch { return fail('INGRESS_AUTHENTICATION_FAILED') }
    if (event.actor && !equal(event.actor.application, connection.config.application)) fail('INGRESS_ISSUER_MISMATCH')
    const saved = this.transaction(() => {
      this.assertService(input.connectionId)
      const current = this.options.connections.readConfiguration(input.connectionId)
      if (!current?.config.enabled || current.revision !== connection.revision) fail('INGRESS_CONNECTION_REVISED')
      const { appId } = current.config.application, domain = connectionApplicationScope(current.config.application), encoded = JSON.stringify(nativeEventFacts(event))
      const originalEvent = this.database.prepare('SELECT ingress_id,event_json,raw_payload FROM connection_ingress_event WHERE domain=? AND app_id=? AND event_id=?').get(domain, appId, event.eventId)
      if (originalEvent) {
        const saved = String(originalEvent.event_json), projectionChanged = saved !== encoded
        if ((event.kind === 'action' || projectionChanged) && originalEvent.raw_payload !== input.raw) fail('INGRESS_EVENT_CONFLICT')
        if (projectionChanged && !newlyReadableContent(event, saved)) fail('INGRESS_EVENT_CONFLICT')
        return { ingress: this.read(String(originalEvent.ingress_id))!, duplicate: 'event' as const }
      }
      if (event.kind === 'action') {
        const original: ConnectionIngressAction = { ...event, ingressId: mintObjectId(), connectionId: input.connectionId,
          application: current.config.application, state: 'received' }
        const code = this.permissions.intakeCode(original)
        const ingress = parseConnectionIngressRecord({ ...original, ...(code ? { state: 'refused', code } : {}) })
        this.database.prepare('INSERT INTO connection_ingress_event (domain,app_id,event_id,ingress_id,event_json,raw_payload,record_json,connection_id,intake_sequence) VALUES (?,?,?,?,?,?,?,?,?)')
          .run(domain, appId, event.eventId, ingress.ingressId, encoded, input.raw, JSON.stringify(ingress), input.connectionId, this.nextSequence())
        return { ingress, duplicate: null }
      }
      const originalMessage = this.database.prepare('SELECT ingress_id,event_json FROM connection_ingress_message WHERE domain=? AND app_id=? AND message_id=?').get(domain, appId, event.messageId)
      // A platform message may be redelivered under another event, but cannot replace its original body or author.
      const messageFacts = ({ eventId: _eventId, sourceBoundaryUnconfirmed: _observation, ...facts }: VerifiedIngressMessage) => facts
      if (originalMessage && !equal(messageFacts(JSON.parse(String(originalMessage.event_json))), messageFacts(event))) fail('INGRESS_MESSAGE_CONFLICT')
      const ingress = originalMessage ? this.read(String(originalMessage.ingress_id))! : parseConnectionIngressRecord({
        ingressId: mintObjectId(), receivedAt: Date.now(), connectionId: input.connectionId, application: current.config.application,
        eventId: event.eventId, externalMessageId: event.messageId, externalConversationId: event.externalConversationId, actor: event.actor, body: event.body, ...(event.conversationKind === undefined ? {} : { conversationKind: event.conversationKind }),
        ...(event.conversationKind === 'group' ? { group: this.groupAtIntake(current.config.application, event) } : {}),
        ...(event.sourceBoundaryUnconfirmed ? { state: 'refused', code: 'INGRESS_SOURCE_BOUNDARY_UNCONFIRMED' } : event.unsupportedContent ? { state: 'refused', code: 'INGRESS_CONTENT_UNSUPPORTED' } : { state: 'received' })
      })
      if (!originalMessage) this.database.prepare('INSERT INTO connection_ingress_message (sequence,ingress_id,domain,app_id,message_id,connection_id,event_json,record_json) VALUES (?,?,?,?,?,?,?,?)').run(this.nextSequence(), ingress.ingressId, domain, appId, event.messageId, input.connectionId, encoded, JSON.stringify(ingress))
      this.database.prepare('INSERT INTO connection_ingress_event (domain,app_id,event_id,ingress_id,event_json,raw_payload) VALUES (?,?,?,?,?,?)').run(domain, appId, event.eventId, ingress.ingressId, encoded, input.raw)
      return { ingress, duplicate: originalMessage ? 'message' as const : null }
    })
    await acknowledge()
    // Let the transport finish its native ACK before optional profile I/O. A
    // failed/missing profile is never part of the original input admission.
    if (event.actor) setImmediate(() => { void this.options.connections.observeChannelActor(connection.config, event.actor!, {
      kind: event.kind === 'action' ? 'incoming-action' : 'incoming-message', ...(event.externalConversationId && { externalConversationId: event.externalConversationId })
    }).catch(() => {}) })
    if (event.kind !== 'action' && event.conversationKind === 'group') setImmediate(() => { void this.options.connections.observeChannelConversation(connection.config, event.externalConversationId).catch(() => {}) })
    return saved
  }
  private freezeGroup(application: ConnectionConfig['application'], externalConversationId: string): NonNullable<ConnectionIngressMessage['group']>['target'] {
    const input = { application, externalConversationId }
    const binding = this.options.groupBindingAtIntake ? this.options.groupBindingAtIntake(input) : this.options.bindings.findActiveAudience(input)
    return binding ? this.groupTarget(binding) : null
  }
  private groupAtIntake(application: ConnectionConfig['application'], event: VerifiedIngressMessage): NonNullable<ConnectionIngressMessage['group']> {
    const target = event.sourceBoundaryUnconfirmed ? null : this.freezeGroup(application, event.externalConversationId)
    const mote = !target && !event.sourceBoundaryUnconfirmed && !event.unsupportedContent
      ? this.options.moteGroupAtIntake?.({ application, externalConversationId: event.externalConversationId }) : undefined
    return { target, ...(mote ? { mote } : {}) }
  }
  private groupTarget(binding: RoomBinding): NonNullable<NonNullable<ConnectionIngressMessage['group']>['target']> {
    const source = binding && (binding.executionHostId === 'local' || binding.executionRuntimeId)
      ? this.options.authoritySource?.(binding.executionHostId, binding.executionRuntimeId) : undefined
    let publication: RoomBinding | null = null
    try { if (binding?.scope.publication === 'future-shared-conversation' && !binding.publicationOrigin) publication = readRoomPublicationBinding(this.options.bindings, binding) }
    catch { /* Intake remains usable; absent root metadata cannot join another configuration's position. */ }
    return { hostId: binding.executionHostId, agentSessionId: binding.agentSessionId, connectionId: binding.connectionId, bindingId: binding.bindingId, bindingRevision: binding.revision, ...(publication ? { publicationRevision: publication.revision } : {}), ...(source ? { authoritySource: source } : {}) }
  }
  /** The original source owner resolves attribution; callers supply only its immutable ingress reference. */
  async recordAuthority(value: AgentExternalConversationReference): Promise<AgentExternalConversationAuthority> {
    const input = parseExternalConversationReference(value)
    let message: AgentExternalConversationAuthority['message'] = null
    try {
      return this.safe(() => {
        const record = this.read(input.ingressId), target = record?.kind !== 'action' ? record?.group?.target : undefined
        if (!record || record.kind === 'action' || !target || target.agentSessionId !== input.agentSessionId || record.code === 'INGRESS_CONTENT_UNSUPPORTED') return { message, authority: 'refused', code: 'INGRESS_BINDING_UNAVAILABLE' }
        if (!isDeepStrictEqual(input.authoritySource, target.authoritySource)) fail('INGRESS_AUTHORITY_REVISED')
        message = { agentSessionId: target.agentSessionId, ingressId: record.ingressId, ...(target.authoritySource ? { authoritySource: target.authoritySource } : {}), hostId: target.hostId, body: record.body,
          inputMetadata: { ingressId: record.ingressId, state: record.state, ...(record.code && connectionDiagnosisIntakeCodes.includes(record.code as never) ? { code: record.code as typeof connectionDiagnosisIntakeCodes[number] } : {}) }, author: {
          kind: 'external', connectionId: target.connectionId, actor: record.actor, externalConversationId: record.externalConversationId, externalMessageId: record.externalMessageId, bindingId: target.bindingId, bindingRevision: target.bindingRevision, ...(target.authoritySource ? { authoritySource: target.authoritySource } : {})
        } }
        this.assertService(record.connectionId)
        if (target.connectionId !== record.connectionId) this.assertService(target.connectionId)
        const binding = this.binding(record), current = binding && this.options.bindings.readCurrent(binding.bindingId)
        const connection = this.options.connections.readConfiguration(target.connectionId), receiver = this.options.connections.readConfiguration(record.connectionId)
        if (!binding || !current || current.state !== 'active' || !sameRoomPublication(binding, current) || binding.agentSessionId !== target.agentSessionId || binding.executionHostId !== target.hostId || binding.connectionId !== target.connectionId || binding.executionRuntimeId && binding.executionRuntimeId !== target.authoritySource?.executionRuntimeId) fail('INGRESS_BINDING_UNAVAILABLE')
        if (!connection?.config.enabled || !receiver?.config.enabled || !equal(connection.config.application, record.application) || !equal(receiver.config.application, record.application)) fail('INGRESS_CONNECTION_UNAVAILABLE')
        return { message, authority: 'current' }
      })
    } catch (error) {
      const code = error instanceof AgentMuxError ? error.code : 'INGRESS_STORAGE_UNCONFIRMED'
      return { message, authority: ['INGRESS_SERVICE_UNCONFIRMED', 'INGRESS_STORAGE_UNCONFIRMED'].includes(code) ? 'unavailable' : 'refused', code }
    }
  }
  // The original capture remains valid, but it cannot certify metadata from a
  // later claim/refusal. Persist that gap with the transition, before awaiting Core.
  private finishIntake(record: ConnectionIngressMessage) {
    const group = record.group
    return this.write(group?.recorded && !group.recording
      ? { ...record, group: { ...group, recording: { state: 'unavailable' as const, code: 'EXTERNAL_RECORD_UNAVAILABLE' } } }
      : record)
  }
  private recordingFailure(record: ConnectionIngressMessage, error: unknown) {
    const code = error instanceof AgentMuxError ? error.code : 'EXTERNAL_RECORD_UNAVAILABLE'
    const state = !record.group?.recorded && code === 'INGRESS_BINDING_UNAVAILABLE' ? 'refused' as const : 'unavailable' as const
    const recording = { state, code }
    if (state === 'unavailable') this.backOff(record.ingressId, this.recordingDelay.get(record.ingressId), this.recordingDelay,
      !!record.group?.recorded && code === 'UNKNOWN_AGENT_SESSION')
    else this.recordingDelay.delete(record.ingressId)
    if (isDeepStrictEqual(record.group?.recording, recording)) return record
    return this.transaction(() => {
      const current = this.read(record.ingressId)
      if (!current || current.kind === 'action' || !current.group || !equal(current.group.target, record.group?.target)) fail('INGRESS_EVENT_CONFLICT')
      if (!isDeepStrictEqual(current.group.recorded, record.group?.recorded) || isDeepStrictEqual(current.group.recording, recording)) return current
      return this.write({ ...current, group: { ...current.group, recording } })
    })
  }
  private async recordGroup(record: ConnectionIngressMessage): Promise<ConnectionIngressMessage> {
    const target = record.group?.target
    if (!target) return record
    const client = this.options.core(target.hostId, target.authoritySource?.executionRuntimeId)
    if (!client) fail('INGRESS_CORE_UNAVAILABLE')
    if (this.options.authoritySource && target.hostId !== 'local' && !target.authoritySource) fail('INGRESS_TARGET_UNCONFIRMED')
    if (target.authoritySource && !isDeepStrictEqual(target.authoritySource, this.options.authoritySource?.(target.hostId, target.authoritySource.executionRuntimeId))) fail('INGRESS_TARGET_UNCONFIRMED')
    const receipt = await client.recordExternalConversationMessage({ agentSessionId: target.agentSessionId, ingressId: record.ingressId, ...(target.authoritySource ? { authoritySource: target.authoritySource } : {}) })
    return this.transaction(() => {
      const current = this.read(record.ingressId)
      if (!current || current.kind === 'action' || !current.group || !equal(current.group.target, target)) fail('INGRESS_AUTHORITY_REVISED')
      if (!current.group.recording && isDeepStrictEqual(current.group.recorded, receipt)) return current
      const { recording: _recording, ...group } = current.group
      const updated = { ...current, group: { ...group, recorded: receipt } }
      // The claim can advance while the original capture is in flight.
      return current.state === record.state && current.code === record.code ? this.write(updated) : this.finishIntake(updated)
    })
  }
  private captureGroup(record: ConnectionIngressMessage) {
    const active = this.recording.get(record.ingressId)
    if (active) return active
    const task = this.recordGroup(record).then(updated => {
      this.recordingDelay.delete(record.ingressId)
      return updated
    }, error => {
      try { return this.recordingFailure(record, error) }
      catch {
        const recording = { state: 'unavailable' as const, code: error instanceof AgentMuxError ? error.code : 'EXTERNAL_RECORD_UNAVAILABLE' }
        return { ...record, group: { ...record.group!, recording } }
      }
    }).finally(() => this.recording.delete(record.ingressId))
    this.recording.set(record.ingressId, task)
    return task
  }
  /** The receiver may owe only a recording, even during an independent input backoff. */
  repairRecording(ingressId: string): void {
    const record = this.readMessage(ingressId)
    if (record?.group?.target && !record.group.mote && record.group.recording?.state !== 'refused' &&
      (!record.group.recorded || record.group.recording) && record.code !== 'INGRESS_CONTENT_UNSUPPORTED') void this.captureGroup(record)
  }
  inputRecoveryDue(ingressId: string): boolean {
    return (this.recoveryDelay.get(ingressId)?.nextAt ?? 0) <= Date.now()
  }
  private binding(record: ConnectionIngressMessage): RoomBinding | null {
    if (record.conversationKind === 'group') return record.group?.target ? this.options.bindings.readExact(record.group.target.bindingId, record.group.target.bindingRevision) : null
    return this.options.inputRoute?.(record)?.binding ?? this.options.bindings.findActiveAudience({ application: record.application, externalConversationId: record.externalConversationId })
  }
  private authorize(record: ConnectionIngressMessage, expected?: ConnectionIngressMessage['input'], allowPendingReply = false) {
    this.assertService(record.connectionId)
    const connection = this.options.connections.readConfiguration(record.connectionId)
    const binding = expected ? this.options.bindings.readExact(expected.author.bindingId, expected.author.bindingRevision) : this.binding(record)
    const current = binding ? this.options.bindings.readCurrent(binding.bindingId) : null
    if (!current || current.state !== 'active' || !binding || current.revision !== binding.revision && (!expected || !sameRoomPublication(binding, current) || !this.options.bindings.publicationAuthority(binding.bindingId, binding.revision).authorized)) fail('INGRESS_BINDING_UNAVAILABLE')
    if (!connection?.config.enabled || !equal(connection.config.application, record.application)) fail('INGRESS_CONNECTION_UNAVAILABLE')
    if (!binding) fail('INGRESS_BINDING_UNAVAILABLE')
    const target = binding.connectionId === record.connectionId ? connection : this.options.connections.readConfiguration(binding.connectionId)
    if (!target?.config.enabled || !equal(target.config.application, record.application)) fail('INGRESS_CONNECTION_UNAVAILABLE')
    if (binding.connectionId !== record.connectionId) this.assertService(binding.connectionId)
    const grant = this.options.bindings.effectiveGrant(binding.bindingId, current.revision, record.actor)
    if (!grant || grant.state !== 'active' || !grant.capabilities.includes('input') || !equal(grant.actor, record.actor)) fail('INGRESS_ACTOR_NOT_AUTHORIZED')
    if (expected?.author.grantSource === 'application') {
      const frozen = this.database.prepare('SELECT inherited_by FROM connection_ingress_inheritance WHERE operation_id=?').get(expected.operationId)
      if (frozen?.inherited_by !== inheritanceId(this.database, binding.bindingId, record.actor)) fail('INGRESS_AUTHORITY_REVISED')
    }
    const event = JSON.parse(String(this.database.prepare('SELECT event_json FROM connection_ingress_message WHERE ingress_id=?').get(record.ingressId)!.event_json)) as VerifiedIngressMessage
    const qualifiedReply = record.addressing?.state === 'confirmed' && record.addressing.selection === 'reply' && record.addressing.replyToMessageId === event.replyToMessageId
    if (needsReplyAddress(binding, event, record) && !qualifiedReply) {
      if (!event.replyToMessageId || record.addressing?.state === 'confirmed') fail('INGRESS_INPUT_OUTSIDE_SCOPE')
      if (!allowPendingReply) fail('INGRESS_ADDRESSING_UNCONFIRMED')
    }
    const source = expected ? expected.author.authoritySource : record.group ? record.group.target?.authoritySource
      : binding.executionHostId === 'local' || binding.executionRuntimeId ? this.options.authoritySource?.(binding.executionHostId, binding.executionRuntimeId) : undefined
    if (this.options.authoritySource && binding.executionHostId !== 'local' && !source) fail('INGRESS_TARGET_UNCONFIRMED')
    if (source && !isDeepStrictEqual(source, this.options.authoritySource?.(binding.executionHostId, binding.executionRuntimeId))) fail('INGRESS_TARGET_UNCONFIRMED')
    const author = parseAgentExternalMessageAuthor({ kind: 'external', connectionId: binding.connectionId, actor: record.actor, externalConversationId: record.externalConversationId, externalMessageId: record.externalMessageId, bindingId: binding.bindingId, bindingRevision: binding.revision, ...grantAuthorReference(grant), ...(source ? { authoritySource: source } : {}) })
    if (expected?.admissionIntent) {
      const { expectedRun: _run, ...target } = expected.admissionIntent
      // Retained inputs keep the original Binding target; new semantic inputs
      // also require the exact admission owner to confirm this original query.
      const authorized = target.kind === 'session-conversation'
        ? this.newInputTarget(record, binding) : binding.inputTarget ?? { kind: 'manual-actor' }
      if (!isDeepStrictEqual(target, authorized)) fail('INGRESS_AUTHORITY_REVISED')
    }
    if (expected && (expected.hostId !== binding.executionHostId || expected.agentSessionId !== binding.agentSessionId || !equal(expected.author, author))) fail('INGRESS_AUTHORITY_REVISED')
    return { binding, author, event }
  }
  private async qualifyReply(record: ConnectionIngressMessage, event: VerifiedIngressMessage): Promise<ConnectionIngressMessage> {
    if (record.addressing?.state === 'confirmed') return record
    const replyToMessageId = event.replyToMessageId!, connection = this.options.connections.readConfiguration(record.connectionId)
    if (!connection?.config.enabled || !equal(connection.config.application, record.application)) fail('INGRESS_CONNECTION_UNAVAILABLE')
    const authenticator = this.authenticators.get(connection.config.adapterId)
    let addressing: NonNullable<ConnectionIngressRecord['addressing']> = { replyToMessageId, state: 'unknown', reason: 'reply-unconfirmed' }
    if (!authenticator?.qualifyReply) addressing = { replyToMessageId, state: 'unavailable', reason: 'adapter-unavailable' }
    else {
      const raw = this.safe(() => String(this.database.prepare('SELECT raw_payload FROM connection_ingress_event WHERE domain=? AND app_id=? AND event_id=?').get(connectionApplicationScope(record.application), record.application.appId, record.eventId)!.raw_payload))
      let timer: ReturnType<typeof setTimeout> | undefined
      const controller = new AbortController()
      try {
        const unknown = { replyToMessageId, state: 'unknown' as const, reason: 'reply-unconfirmed' as const }
        const timeout = new Promise<typeof addressing>(resolve => { timer = setTimeout(() => { controller.abort(); resolve(unknown) }, 5_000); timer.unref?.() })
        const observe = async (): Promise<typeof addressing> => {
          const credential = await this.options.connections.resolveCredential(record.connectionId)
          if (controller.signal.aborted) return unknown
          if (!credential) return { replyToMessageId, state: 'unavailable', reason: 'credential-missing' }
          this.assertService(record.connectionId)
          const selection = await authenticator.qualifyReply!(structuredClone(connection.config), structuredClone(event), raw, credential, controller.signal)
          return !controller.signal.aborted && (selection === 'reply' || selection === 'message') ? { replyToMessageId, state: 'confirmed', selection } : unknown
        }
        addressing = await Promise.race([observe(), timeout])
      } catch { /* A parent read failure is an observation gap, never an outside-scope verdict. */ }
      finally { if (timer) clearTimeout(timer); controller.abort() }
    }
    return this.transaction(() => {
      const current = this.read(record.ingressId)!
      if (current.kind === 'action') fail('INVALID_CONNECTION_INGRESS')
      if (current.state !== 'received' || current.addressing?.state === 'confirmed') return current
      return this.write({ ...current, addressing })
    })
  }
  /** Qualified private input cannot advance into a newly shared Session. Existing reply intents use original author policy independently. */
  private assertInputAudience(record: ConnectionIngressMessage): void {
    const issue = this.options.inputRoute?.(record)?.unavailable
    if (issue) fail(issue.code)
  }
  private context(record: ConnectionIngressMessage): AgentInputCallContext {
    const ref = record.input!
    return { externalAuthor: { identity: ref.author, assertCurrent: intent => {
      if (intent.agentSessionId !== ref.agentSessionId || !equal(intent.expectedRun, ref.expectedRun) || intent.operationId !== ref.operationId || intent.messageId !== ref.messageId || intent.body !== record.body || !ref.admissionIntent || !isDeepStrictEqual(intent.admissionIntent, ref.admissionIntent) || !isDeepStrictEqual(intent.channelQuote, ref.channelQuote)) fail('INGRESS_INPUT_MISMATCH')
      this.assertInputAudience(record)
      this.safe(() => this.authorize(record, ref))
    } } }
  }
  private nativeContextSource(binding: RoomBinding, session: Awaited<ReturnType<DurableIngressCore['readAgentSession']>>): AgentSessionHistorySource | undefined {
    if (binding.inputTarget?.kind === 'native-conversation') return structuredClone(binding.inputTarget.source)
    const handle = session?.nativeHandle
    return handle?.kind === 'provider' && !session?.nativeSourceObservation
      ? { providerId: handle.providerId, nativeSessionId: handle.sessionId } : undefined
  }
  /** A new external message addresses its conversation, not an arbitrary native setup screen.
   * Existing frozen terminal inputs keep their original authorization path above. */
  private newInputTarget(record: ConnectionIngressMessage, binding: RoomBinding): import('@agentmux/core').AgentDirectedPromptTarget {
    return this.options.inputTarget?.(record, binding) ?? binding.inputTarget ?? { kind: 'session-conversation' }
  }
  private readPreparation(ingressId: string): ContextPreparation | undefined {
    const row = this.database.prepare('SELECT context_json FROM connection_ingress_message WHERE ingress_id=?').get(ingressId)
    if (!row?.context_json) return undefined
    const value = JSON.parse(String(row.context_json)) as ContextPreparation
    if (!Number.isSafeInteger(value.revision) || value.revision < 1 || typeof value.observationId !== 'string' || !value.observationId ||
      !['position','credential','history','ended'].includes(value.phase) || !value.target?.hostId || !value.target.agentSessionId || !value.target.expectedRun?.runId) fail('INGRESS_STORAGE_UNCONFIRMED')
    value.target.author = parseAgentExternalMessageAuthor(value.target.author)
    value.range = parseChannelQuoteRange(value.range)
    value.gaps = parseChannelQuoteGaps(value.gaps)
    if (value.quote) value.quote = parseChannelTranscriptQuote(value.quote)
    return value
  }
  private writePreparation(ingressId: string, value: ContextPreparation): void {
    this.database.prepare('UPDATE connection_ingress_message SET context_json=? WHERE ingress_id=?').run(JSON.stringify(value), ingressId)
  }
  private preparationObservation(record: ConnectionIngressMessage): ConnectionIngressInspection['preparation'] {
    const value = this.readPreparation(record.ingressId)
    return value ? { observationId: value.observationId, revision: value.revision, phase: value.phase, range: value.range,
      ...(value.target.source ? { source: value.target.source } : {}), gaps: value.gaps } : undefined
  }
  private async prepareQuote(record: ConnectionIngressMessage, binding: RoomBinding, client: DurableIngressCore, expectedRun: { runId: string },
    contextSource?: AgentSessionHistorySource, receiverSignal?: AbortSignal, work?: IngressWork): Promise<ChannelTranscriptQuote> {
    const author = this.authorize(record).author
    const target = { hostId: binding.executionHostId, agentSessionId: binding.agentSessionId, expectedRun: { ...expectedRun }, author,
      ...(contextSource ? { source: structuredClone(contextSource) } : {}) }
    let retainedRange: ChannelQuoteRange = { from: null, throughMessageId: record.externalMessageId, origin: 'first-observed' }
    let positionUnavailable = false
    try { this.contextPositions ??= new IngressContextPositions(this.database); retainedRange = this.contextPositions.range(record, binding, contextSource) }
    catch { positionUnavailable = true }
    const original = this.transaction(() => {
      const previous = this.readPreparation(record.ingressId)
      // A consumed observation freezes its quote even if the reply or next claim was lost.
      if (previous?.quote) {
        // The frozen prefix fences its recipient, source and author, not a Run; the claim fences the current Run separately.
        const { expectedRun: _observedRun, ...frozenRecipient } = previous.target, { expectedRun: _currentRun, ...currentRecipient } = target
        if (!isDeepStrictEqual(frozenRecipient, currentRecipient)) fail('INGRESS_TARGET_UNCONFIRMED')
        return previous
      }
      const value: ContextPreparation = { revision: (previous?.revision ?? 0) + 1, observationId: mintObjectId(), phase: 'position', target,
        range: retainedRange, gaps: positionUnavailable ? [{ reason: 'context-position-unavailable' }] : [] }
      this.writePreparation(record.ingressId, value)
      return value
    })
    if (original.quote) return original.quote
    const observer: NonNullable<IngressWork['observer']> = { observationId: original.observationId, abort: new AbortController() }
    if (work) work.observer = observer
    const signals = [this.historyAbort.signal, observer.abort.signal, ...(receiverSignal ? [receiverSignal] : [])]
    const signal = AbortSignal.any(signals)
    const current = () => {
      const value = this.readPreparation(record.ingressId)
      if (!value || value.observationId !== observer.observationId) fail('INGRESS_CONTEXT_OBSERVATION_REVISED')
      return value
    }
    const phase = (value: ContextPreparation['phase']) => this.transaction(() => {
      const preparation = current()
      if (!preparation.quote) this.writePreparation(record.ingressId, { ...preparation, phase: value, range: original.range, gaps: original.gaps })
    })
    const assertCurrent = () => {
      signal.throwIfAborted(); current()
      if (!isDeepStrictEqual(this.authorize(record).author, author)) fail('INGRESS_AUTHORITY_REVISED')
    }
    const gap = (reason: string) => { if (!original.gaps.some(item => item.reason === reason)) original.gaps.push({ reason }) }
    const read = async <T>(call: (signal: AbortSignal) => Promise<T>): Promise<T> => {
      assertCurrent()
      const accurate = AbortSignal.any([signal, AbortSignal.timeout(15_000)])
      const value = await observeRead(call(accurate), accurate)
      assertCurrent()
      return value
    }
    const finish = (quote: ChannelTranscriptQuote) => {
      const frozen = current().quote
      if (frozen) return frozen
      const gaps = [...quote.gaps, ...original.gaps.filter(item => !quote.gaps.some(gap => gap.reason === item.reason))]
      const result = { ...quote, gaps, coverage: gaps.length ? quote.records.length ? 'partial' as const : 'unavailable' as const : quote.coverage }
      original.gaps = gaps
      phase('ended')
      return result
    }
    try {
      this.contextPositions ??= new IngressContextPositions(this.database)
      if (contextSource) await this.contextPositions.reconcile({ bindingId: binding.bindingId,
        bindingRevision: ingressContextRevision(record, binding.revision), hostId: binding.executionHostId, agentSessionId: binding.agentSessionId, source: contextSource },
        async operationId => {
          try { return await read(signal => client.inspectAgentInput({ kind: 'message-control', originalControlOperationId: operationId }, undefined, { signal })) }
          catch { signal.throwIfAborted(); current(); gap('context-position-unavailable'); return null }
        })
      if (!original.gaps.some(item => item.reason === 'context-position-unavailable')) original.range = this.contextPositions.range(record, binding, contextSource)
    } catch {
      const frozen = current().quote
      if (frozen) return frozen
      signal.throwIfAborted(); gap('context-position-unavailable')
      // Keep this observation's last confirmed cut; a concurrent later input must not replace its retained baseline.
    }
    phase('credential')
    const connection = this.options.connections.readConfiguration(record.connectionId)
    const reader = connection && this.authenticators.get(connection.config.adapterId)?.readHistory
    let quote: ChannelTranscriptQuote
    try {
      assertCurrent()
      if (!connection || !reader) return finish(unavailableChannelQuote(record, original.range, 'native-history-unsupported'))
      let credential: string | null
      try { credential = await read(() => this.options.connections.resolveCredential(record.connectionId)) }
      catch { const frozen = current().quote; if (frozen) return frozen; signal.throwIfAborted(); return finish(unavailableChannelQuote(record, original.range, 'native-history-credential-unavailable')) }
      if (!credential) return finish(unavailableChannelQuote(record, original.range, 'native-history-credential-missing'))
      phase('history')
      const adapter = this.authenticators.get(connection.config.adapterId)!
      quote = parseChannelTranscriptQuote(await observeRead(reader.call(adapter, connection.config,
        { externalConversationId: record.externalConversationId, range: original.range, assertCurrent: () => {
          assertCurrent()
          if (this.options.connections.readConfiguration(record.connectionId)?.revision !== connection.revision) fail('INGRESS_AUTHORITY_REVISED')
        }, snapshot: snapshot => { assertCurrent(); observer.snapshot = snapshot } }, credential, signal), signal))
      assertCurrent()
      if (!isDeepStrictEqual(quote.application, record.application) || quote.externalConversationId !== record.externalConversationId || !isDeepStrictEqual(quote.range, original.range))
        quote = unavailableChannelQuote(record, original.range, 'native-history-target-unconfirmed')
    } catch {
      const frozen = current().quote
      if (frozen) return frozen
      quote = observer.snapshot?.() ?? unavailableChannelQuote(record, original.range, 'native-history-unavailable')
      const reason = signal.aborted ? 'native-history-cancelled' : 'native-history-unavailable'
      if (!quote.gaps.some(gap => gap.reason === reason)) quote.gaps.push({ reason })
    }
    return finish(quote)
  }
  async dispatch(ingressId: string, receiverSignal?: AbortSignal): Promise<ConnectionIngressInspection> {
    return await this.dispatchOriginal(ingressId, receiverSignal)
  }
  private async dispatchOriginal(ingressId: string, receiverSignal?: AbortSignal, custodyOnly = false, observationRevision?: number): Promise<ConnectionIngressInspection> {
    const active = this.pending.get(ingressId)
    if (observationRevision !== undefined) {
      const preparation = this.readPreparation(ingressId)
      if (preparation && (preparation.revision > observationRevision || preparation.revision === observationRevision &&
        active?.observer?.observationId !== preparation.observationId && this.read(ingressId)?.state === 'received')) return await this.inspect({ ingressId })
    }
    if (active) return await active.promise!
    const entry: IngressWork = {}
    // Only input work belongs to pending. Even a hung capture must not hold
    // the next custody or wake attempt behind an unrelated observation.
    const work = this.deliver(ingressId, receiverSignal, custodyOnly, entry)
      .finally(() => { if (this.pending.get(ingressId) === entry) this.pending.delete(ingressId) })
    entry.promise = work
    this.pending.set(ingressId, entry)
    const result = await work, record = result.ingress
    if (!record || record.kind === 'action' || !record.group?.target || record.group.mote ||
      record.code === 'INGRESS_CONTENT_UNSUPPORTED' || record.group.recording?.state === 'refused') return result
    const complete = async () => {
      let current = record
      if (entry.capture) {
        const initial = await entry.capture
        if (!initial.group?.recorded) return { ...record, group: initial.group! }
        current = this.readMessage(ingressId) ?? record
      }
      if (current.group?.recorded && !current.group.recording ||
        receiverSignal && (this.recordingDelay.get(ingressId)?.nextAt ?? 0) > Date.now()) return current
      return await this.captureGroup(current)
    }
    if (custodyOnly || receiverSignal) {
      void complete().catch(() => { /* The original durable work remains pending. */ })
      return result
    }
    return { ...result, ingress: await complete() }
  }
  private async deliver(ingressId: string, receiverSignal?: AbortSignal, custodyOnly = false, work?: IngressWork): Promise<ConnectionIngressInspection> {
    let intake = this.read(ingressId)
    if (!intake) fail('UNKNOWN_CONNECTION_INGRESS')
    if (intake.kind === 'action') return intake.state === 'refused' ? await this.inspect({ ingressId }) : await this.dispatchAction(intake)
    if (intake.state === 'received' && intake.conversationKind === 'group' && this.options.queryReceived) {
      // Receipt feedback needs only durable authenticated intake and the original addressed authority.
      // Pending reply qualification still follows the original path below; no Core record is fabricated.
      try { const original = this.authorize(intake); this.options.queryReceived(original.binding, intake) }
      catch { /* This optional feedback cannot decide or block original input; deliver records its own authority result below. */ }
    }
    if (work && intake.state === 'received' && intake.group?.target && !intake.group.mote && !intake.group.recorded &&
      !intake.group.recording && intake.code !== 'INGRESS_CONTENT_UNSUPPORTED') work.capture = this.captureGroup(intake)
    // A duplicate callback cannot undo a previous exact observation. The
    // index prevents replay; it never substitutes for the current Core receipt.
    if (intake.state === 'claimed' && this.inputSettled(ingressId))
      return await this.inspect({ ingressId })
    if (intake.state !== 'received') return intake.state === 'claimed'
      ? custodyOnly ? await this.ensureOriginalInput(intake) : await this.continueInput(ingressId, intake, receiverSignal)
      : await this.inspect({ ingressId })
    if (this.options.prepareInput) {
      let preparation: Awaited<ReturnType<NonNullable<DurableIngressOptions['prepareInput']>>>
      try {
        if (intake.group?.mote && !intake.group.target) {
          const event = this.safe(() => JSON.parse(String(this.database.prepare('SELECT event_json FROM connection_ingress_message WHERE ingress_id=?').get(ingressId)!.event_json))) as VerifiedIngressMessage
          if (!intake.group.mote.mode && event.selection === 'message' && event.replyToMessageId) {
            intake = await this.qualifyReply(intake, event)
            if (intake.state !== 'received' || intake.addressing?.state !== 'confirmed') return await this.inspect({ ingressId })
          }
          preparation = intake.group?.mote?.mode || event.selection !== 'message' || intake.addressing?.state === 'confirmed' && intake.addressing.selection === 'reply'
            ? await this.options.prepareInput(intake, event.selection) : { state: 'refused', code: 'INGRESS_INPUT_OUTSIDE_SCOPE' }
        } else preparation = await this.options.prepareInput(intake)
      }
      catch (error) {
        const code = error instanceof AgentMuxError ? error.code : 'INGRESS_PREPARATION_UNAVAILABLE'
        this.transaction(() => {
          const current = this.read(ingressId)!
          if (current.kind !== 'action' && current.state === 'received') this.write({ ...current, code })
        })
        // The original receiver still owns recovery; recording an observation never claims input.
        throw error
      }
      if (preparation.state === 'refused') {
        this.transaction(() => { const current = this.read(ingressId)!; if (current.kind !== 'action' && current.state === 'received') this.finishIntake({ ...current, state: 'refused', code: preparation.code }) })
        return await this.inspect({ ingressId })
      }
      intake = this.transaction(() => {
        const current = this.read(ingressId)!
        if (current.kind === 'action') fail('INGRESS_EVENT_CONFLICT')
        if (current.state !== 'received') return current
        if (preparation.groupBinding && current.group?.mote && !current.group.target) {
          const { code: _resolvedPreparation, ...ready } = current
          return this.write({ ...ready, group: { ...current.group, target: this.groupTarget(preparation.groupBinding),
            mote: { ...current.group.mote, ...(preparation.guidance ? { guidance: preparation.guidance } : {}) } } })
        }
        if (current.code === undefined) return current
        const { code: _resolvedPreparation, ...ready } = current
        return this.write(ready)
      })
    }
    let record: ConnectionIngressMessage = intake
    let original: ReturnType<DurableIngressHost['authorize']>
    try {
      const issue = this.options.inputRoute?.(record!)?.unavailable
      if (issue) {
        this.transaction(() => { const current = this.read(ingressId)!; if (current.kind !== 'action' && current.state === 'received') this.write({ ...current, code: issue.code }) })
        return await this.inspect({ ingressId })
      }
      original = this.safe(() => this.authorize(record!, undefined, true))
      if (needsReplyAddress(original.binding, original.event, record) && original.event.replyToMessageId) {
        record = await this.qualifyReply(record, original.event)
        if (record.state !== 'received' || record.addressing?.state !== 'confirmed') return await this.inspect({ ingressId })
        original = this.safe(() => this.authorize(record!))
      }
    }
    catch (error) {
      if (error instanceof AgentMuxError && ['INGRESS_SERVICE_DISABLED', 'INGRESS_SERVICE_UNCONFIRMED'].includes(error.code)) return await this.inspect({ ingressId })
      if (!(error instanceof AgentMuxError) || error.code === 'INGRESS_STORAGE_UNCONFIRMED') throw error
      this.transaction(() => { const current = this.read(ingressId)!; if (current.kind !== 'action' && current.state === 'received') this.finishIntake({ ...current, state: 'refused', code: error.code }) })
      return await this.inspect({ ingressId })
    }
    this.options.queryReceived?.(original.binding, record)
    const client = this.options.core(original.binding.executionHostId, original.author.authoritySource?.executionRuntimeId)
    if (!client) fail('INGRESS_CORE_UNAVAILABLE')
    const exact = await this.prepareRecipient(record, client).catch(error => {
      if (original.binding.inputOnly) this.transaction(() => {
        const current = this.read(ingressId)
        if (current?.kind !== 'action' && current?.state === 'received') this.write({ ...current,
          code: error instanceof AgentMuxError ? error.code : 'INGRESS_RECOVERY_PENDING' })
      })
      throw error
    })
    const expectedRun = { ...exact.run }
    const contextSource = this.nativeContextSource(original.binding, exact)
    let channelQuote = record.conversationKind === 'group' ? await this.prepareQuote(record, original.binding, client, exact.run, contextSource, receiverSignal, work) : undefined
    let contextObservation: 'known-publications-unavailable' | undefined
    if (channelQuote && contextSource && this.options.contextPublications) {
      try {
        const known = this.options.contextPublications.knownContextMessages({ application: record.application,
          externalConversationId: record.externalConversationId, hostId: original.binding.executionHostId,
          agentSessionId: original.binding.agentSessionId, source: contextSource }, channelQuote.records.map(item => item.messageId))
        channelQuote = { ...channelQuote, records: channelQuote.records.filter(item => !known.has(item.messageId)) }
      } catch { contextObservation = 'known-publications-unavailable' }
    }
    if (this.historyAbort.signal.aborted || receiverSignal?.aborted) return await this.inspect({ ingressId })
    const currentTarget = channelQuote ? await client.readAgentSession(original.binding.agentSessionId, original.author.authoritySource?.executionRuntimeId) : exact
    if (!currentTarget || !isDeepStrictEqual(currentTarget.run, expectedRun) || !isDeepStrictEqual(this.nativeContextSource(original.binding, currentTarget), contextSource)) fail('INGRESS_TARGET_UNCONFIRMED')
    const claimed = this.transaction(() => {
      if (work?.observer && this.readPreparation(ingressId)?.observationId !== work.observer.observationId) fail('INGRESS_CONTEXT_OBSERVATION_REVISED')
      const current = this.read(ingressId)!
      if (current.kind === 'action') fail('INGRESS_EVENT_CONFLICT')
      if (current.state !== 'received') return { record: current, own: false as const }
      const issue = this.options.inputRoute?.(current)?.unavailable
      if (issue) return { record: this.write({ ...current, code: issue.code }), own: false as const }
      const observed = this.options.connections.readChannelActor(current.connectionId, current.actor)
      // Directory diagnostics belong to local metadata. Keep frozen inputs readable
      // by existing execution Hosts with the original, closed reason vocabulary.
      const channelProfile = observed.reason === 'access-denied' ? { ...observed, reason: 'not-visible' as const }
        : observed.reason === 'identity-mismatch' || observed.reason === 'rate-limited' || observed.reason === 'timed-out'
          ? { ...observed, reason: 'source-unconfirmed' as const } : observed
      const target = this.newInputTarget(current, original.binding)
      const frozen = { hostId: original.binding.executionHostId, agentSessionId: original.binding.agentSessionId, expectedRun: expectedRun!, operationId: mintObjectId(), messageId: mintObjectId(), createdAt: Date.now(), author: original.author, channelProfile, ...(channelQuote ? { channelQuote, ...(contextSource ? { contextSource } : {}), ...(contextObservation ? { contextObservation } : {}) } : {}), admissionIntent: { ...target, expectedRun } }
      if (frozen.author.grantSource === 'application') {
        const id = inheritanceId(this.database, frozen.author.bindingId, current.actor)
        if (id) this.database.prepare('INSERT INTO connection_ingress_inheritance(operation_id,inherited_by) VALUES (?,?)').run(frozen.operationId, id)
      }
      this.authorize(current, frozen)
      const next = this.finishIntake({ ...current, state: 'claimed', input: frozen })
      this.contextPositions?.claimed(next)
      const preparation = this.readPreparation(ingressId)
      if (preparation?.quote) {
        const { quote: _handedOffPrefix, ...completed } = preparation
        this.writePreparation(ingressId, completed) // The original claimed input now holds the complete frozen quote.
      }
      return { record: next, own: true as const }
    })
    if (!claimed.own) return await this.inspect({ ingressId })
    return await this.ensureOriginalInput(claimed.record, !custodyOnly)
  }
  private inputSettled(ingressId: string): boolean {
    return this.database.prepare('SELECT input_settled FROM connection_ingress_message WHERE ingress_id=?').get(ingressId)?.input_settled === 1
  }
  /** Ensure custody of one frozen request; Core alone decides its original effect. */
  private async ensureOriginalInput(record: ConnectionIngressMessage, surfaceRefusal = false): Promise<ConnectionIngressInspection> {
    if (!record.input?.admissionIntent || this.inputSettled(record.ingressId)) return await this.inspect({ ingressId: record.ingressId })
    const retained = this.transaction(() => {
      const current = this.read(record.ingressId)
      if (!current || current.kind === 'action' || !current.input) fail('INGRESS_INPUT_MISMATCH')
      if (current.input.createdAt !== undefined) return current
      // Historical missing envelope time is a first reconstruction observation,
      // not a fabricated native event timestamp or an input eligibility proof.
      return this.write({ ...current, input: { ...current.input, createdAt: Date.now() } })
    })
    const ref = retained.input!, client = this.options.core(ref.hostId, ref.author.authoritySource?.executionRuntimeId)
    if (!client) return await this.inspect({ ingressId: record.ingressId })
    const envelope: AgentMuxMessageEnvelope = { schema: 'agentmux.a2a.v1', messageId: ref.messageId, operationId: ref.operationId, createdAt: ref.createdAt!,
      sender: ref.author, ...(ref.channelProfile ? { channelProfile: ref.channelProfile } : {}), ...(ref.channelQuote ? { channelQuote: ref.channelQuote } : {}), recipient: { kind: 'agent-session', agentSessionId: ref.agentSessionId }, threadId: JSON.stringify(['external', record.application.domain, record.application.appId, ...(record.application.issuer === undefined ? [] : [record.application.issuer]), record.externalConversationId]), correlationId: JSON.stringify(['external', record.application.domain, record.application.appId, ...(record.application.issuer === undefined ? [] : [record.application.issuer]), record.externalMessageId]), replyTo: null, workspaceId: null, senderSessionId: null, senderRunId: null, recipientSessionId: ref.agentSessionId, recipientRunId: ref.expectedRun.runId, body: record.body }
    let refusal: AgentMuxError | undefined
    try {
      const guidance = retained.group?.mote?.guidance
      const moteReply = this.options.inputRoute?.(retained)?.moteReply
      await client.submitAgentMessage({ agentSessionId: ref.agentSessionId, envelope, admissionIntent: ref.admissionIntent!, execution: 'immediate', scope: 'ensure-custody', sourceChannel: 'agent-message',
        ...(guidance ? { moteGroup: { ingressId: retained.ingressId, ...guidance } } : {}),
        ...(retained.conversationKind ? { conversationKind: retained.conversationKind } : {}), ...(moteReply ? { moteReply } : {}) }, this.context(retained))
    } catch (error) {
      // No reply proves neither absence nor a new effect right. Inspect this exact operation.
      // A local transport absence never reached Core and stays unknown, as in the public RPC service; other AgentMuxErrors are stated outcomes.
      if (error instanceof AgentMuxError && (error instanceof AgentMuxRpcError || error.code !== 'CONTROL_UNAVAILABLE')) refusal = error
    }
    const inspection = await this.inspect({ ingressId: record.ingressId })
    // Core observed no record of this exact operation, so its stated refusal is the outcome.
    // The frozen claim stays for explicit continuation; the bounded retry keeps the same refusal visible.
    if (surfaceRefusal && refusal && inspection.observation === 'observed' && !inspection.inputReceipt) {
      (this.recoveryDelay.get(record.ingressId) ?? this.backOff(record.ingressId, undefined)).refusal = { error: refusal }
      throw refusal
    }
    return inspection
  }

  /** Save the original input before asking Core to carry it through recovery. */
  private async prepareRecipient(record: ConnectionIngressMessage, client: DurableIngressCore,
    messageInputRef?: import('@agentmux/core').AgentInputWaitRef) {
    const original = this.authorize(record, record.input)
    const session = await client.readAgentSession(original.binding.agentSessionId, original.author.authoritySource?.executionRuntimeId)
    if (!session || session.agentSessionId !== original.binding.agentSessionId || session.hostId !== original.binding.executionHostId) fail('INGRESS_TARGET_UNCONFIRMED')
    if (!messageInputRef) return original.binding.inputOnly ? await this.prepareInputOnlyRecipient(record, client, session) : session
    const originalOperation = session.continuityOperations?.[recoveryOperationId(messageInputRef)]
    const current = originalOperation ?? session.continuity
    const pending = current && ['pending', 'starting'].includes(current.kind) &&
      current.operationId === recoveryOperationId(messageInputRef) &&
      [current.previousRun.runId, current.newRun?.runId].includes(session.run.runId) ? current : undefined
    if (!pending && !originalOperation?.messageInput?.plan && client.runtimeSubject) {
      try {
        const subject = await client.runtimeSubject({ kind: 'terminal-run', runId: session.run.runId })
        if (subject.run.runId !== session.run.runId || subject.run.workspacePath !== session.workspacePath) fail('INGRESS_TARGET_UNCONFIRMED')
        if (subject.run.state === 'running') return session
      } catch (error) {
        if (error instanceof AgentMuxError && ['INGRESS_TARGET_UNCONFIRMED', 'RUNTIME_OWNER_MISMATCH', 'CONTROL_PERMISSION_DENIED'].includes(error.code)) throw error
        // An unavailable observer does not prove a dead Run. Core can still save the
        // exact input and own its runtime wait; the receiver will revisit that wait.
        if (!(error instanceof AgentMuxError && error.code === 'CTXMUX_run_not_found')) return session
      }
    }
    const expectedRun = originalOperation?.previousRun ?? pending?.previousRun ?? session.run
    this.authorize(record, record.input)
    const result = await client.ensureAgentContinuity({ agentSessionId: session.agentSessionId, expectedRun,
      operationId: originalOperation?.operationId ?? pending?.operationId ?? recoveryOperationId(messageInputRef), trigger: 'input', messageInputRef }, this.context(record))
    this.authorize(record, record.input)
    if (result.kind !== 'resumed' && result.kind !== 'reattachable') fail('INGRESS_RECOVERY_PENDING')
    if (result.session.agentSessionId !== session.agentSessionId || result.session.hostId !== session.hostId) fail('INGRESS_TARGET_UNCONFIRMED')
    return result.session
  }
  /** A new qualified input may recover this same Session before its first Run/key claim.
   * The immutable relationship keeps its role/Session; old claims keep their original Run. */
  private async prepareInputOnlyRecipient(record: ConnectionIngressMessage, client: DurableIngressCore,
    session: NonNullable<Awaited<ReturnType<DurableIngressCore['readAgentSession']>>>) {
    const operationId = 'mote-input-recovery-' + createHash('sha256').update(record.ingressId).digest('hex')
    const prior = session.continuityOperations?.[operationId], previousRun = prior?.previousRun.runId
    // Before the input claim, a confirmed semantic resume can satisfy this receipt’s original target.
    const resumedByAnother = previousRun !== undefined && previousRun !== session.run.runId &&
      sessionSemanticResumeSourceRuns(session).includes(previousRun)
    if ((!prior || resumedByAnother) && client.runtimeSubject) {
      try {
        const subject = await client.runtimeSubject({ kind: 'terminal-run', runId: session.run.runId })
        if (subject.run.runId !== session.run.runId || subject.run.workspacePath !== session.workspacePath) fail('INGRESS_TARGET_UNCONFIRMED')
        if (subject.run.state === 'running') return session
      } catch (error) {
        if (error instanceof AgentMuxError && ['INGRESS_TARGET_UNCONFIRMED', 'RUNTIME_OWNER_MISMATCH', 'CONTROL_PERMISSION_DENIED'].includes(error.code)) throw error
        // Without an earlier recovery to settle, an observation gap does not imply a dead Run.
        if (!prior && !(error instanceof AgentMuxError && error.code === 'CTXMUX_run_not_found')) return session
      }
    } else if (!prior && !client.runtimeSubject) return session
    this.authorize(record)
    const result = await client.ensureAgentContinuity({ agentSessionId: session.agentSessionId, expectedRun: prior?.previousRun ?? session.run,
      operationId, trigger: 'input', policy: { continuationEnabled: false, reminderMode: 'off' } })
    this.authorize(record)
    if (result.kind !== 'resumed' && result.kind !== 'reattachable') fail('INGRESS_RECOVERY_PENDING')
    if (result.session.agentSessionId !== session.agentSessionId || result.session.hostId !== session.hostId) fail('INGRESS_TARGET_UNCONFIRMED')
    return result.session
  }
  private async continueInput(ingressId: string, intake: ConnectionIngressMessage, signal?: AbortSignal): Promise<ConnectionIngressInspection> {
    // Only the first observation shares deliver's read. A wake can change the original waiting generation.
    const input = parseIngressParams('connection.ingress.inspect', { ingressId })
    const original = await this.inspectRecord(input, intake, undefined, !signal?.aborted && this.inputRecoveryDue(ingressId))
    const record = original.ingress, receipt = original.inputReceipt
    // Only an exact original receipt grants continuation; silence or an absent reply never does.
    if (!record || record.kind === 'action' || !record.input) return original
    const delay = this.recoveryDelay.get(ingressId)
    const action = receipt && receiverAction(receipt)
    // A duplicate can observe a settled or replaced wait immediately. Merely
    // reading the same blocked wait cannot clear its dispatch refusal.
    const refusal = delay?.refusal
    const sameWait = refusal?.ref && isDeepStrictEqual(receipt?.ref, refusal.ref)
    if (action === 'settled') return original
    if (receipt && refusal?.ref && !sameWait) {
      // A manual replacement gets its own first retry, never an immediate wake
      // or the refused generation's longer observation interval.
      this.backOff(ingressId, undefined)
      return original
    }
    if (delay && refusal && delay.nextAt > Date.now() && !signal?.aborted &&
      (refusal.ref ? sameWait && action === 'wake' : !receipt && original.observation === 'observed')) throw refusal.error
    // Unavailable is not confirmed absence. Only an explicit Core action can
    // advance a stopped or not-applied generation; revisit it without replay.
    if (action === 'backoff' || action === 'observe' || !receipt && original.observation !== 'observed') {
      if (!delay || delay.nextAt <= Date.now()) {
        const next = this.backOff(ingressId, delay, this.recoveryDelay, action === 'observe')
        if (!receipt && refusal?.ref) next.refusal = refusal
      }
      return original
    }
    if (delay && delay.nextAt > Date.now() || signal?.aborted) return original
    if (!receipt) {
      // Bound repeated confirmed-absent ensures with the same delay; a settled receipt clears it in inspect.
      this.backOff(ingressId, delay)
      return await this.ensureOriginalInput(record, true)
    }
    let denied: AgentMuxError | undefined
    try {
      // Only recheck a previously refused original. Core still verifies the
      // exact generation and current authorization before any input effect.
      if (sameWait) {
        this.assertInputAudience(record)
        this.safe(() => this.authorize(record, record.input))
      }
      const client = this.options.core(record.input.hostId, record.input.author.authoritySource?.executionRuntimeId)
      if (!client) fail('INGRESS_CORE_UNAVAILABLE')
      const waiting = await client.rejoinAgentInputWaiting({ ref: receipt.ref, scope: 'wake-only' }, this.context(record))
      if (isDeepStrictEqual(waiting.ref, receipt.ref) && receiverAction(waiting) === 'wake') {
        await this.prepareRecipient(record, client, receipt.ref)
        signal?.throwIfAborted()
        await client.rejoinAgentInputWaiting({ ref: receipt.ref, scope: 'wake-only' }, this.context(record))
      }
    } catch (error) {
      if (error instanceof AgentMuxError && isIngressAuthorityRefusal(error)) denied = error
      // Stop or an explicit retry may have won during Run observation. Read its result without following it.
      if (!(error instanceof AgentMuxError) || error.code !== 'AGENT_INPUT_WAIT_STOPPED' && error.code !== 'AGENT_INPUT_WAIT_GENERATION_STALE') throw error
    } finally {
      // Keep the original pending work while bounding repeated unavailable/not-applied attempts.
      const next = this.backOff(ingressId, delay, this.recoveryDelay, !!denied)
      if (denied) next.refusal = { error: denied, ref: receipt.ref }
    }
    return await this.inspect({ ingressId })
  }
  // Slow repeated observations of an existing effect, an unavailable recording
  // target or refused authority. Explicit inspection and unrelated work bypass the timer.
  private backOff(ingressId: string, delay: RetryDelay | undefined, retries = this.recoveryDelay, observationOnly = false): RetryDelay {
    const failures = Math.min((delay?.failures ?? 0) + 1, observationOnly ? 9 : 5)
    const next = { failures, nextAt: Date.now() + Math.min(observationOnly ? 900_000 : 60_000, 5_000 * 2 ** (failures - 1)) }
    retries.set(ingressId, next)
    return next
  }
  private async dispatchAction(original: ConnectionIngressAction): Promise<ConnectionIngressInspection> {
    const result = await this.advanceAction(original)
    const record = result.ingress
    if (record?.kind !== 'action' || !record.input) return result
    // One timer per unresolved operation even if the platform redelivers the
    // answer as another event. A completed operation cannot acquire a timer.
    let ingressId: string | null
    try { ingressId = this.permissions.recoveryIngressId(record.input.operationId) }
    catch { return result } // Failure to read the work index does not erase a receipt.
    if (!ingressId) return result
    // Current authorization governs execution, not reconciliation of a retained
    // claim. An exact saved receipt ends automatic work even if delivery is unknown.
    if (result.interactionReceipt || result.questionReceipt) {
      try {
        this.permissions.executionObserved(record.input.operationId)
        this.recoveryDelay.delete(ingressId)
        return result
      } catch { /* Keep the receipt visible if the derived work index is unavailable. */ }
    }
    if (this.inputRecoveryDue(ingressId)) this.backOff(ingressId, this.recoveryDelay.get(ingressId), this.recoveryDelay, result.observation === 'observed')
    return result
  }
  private async advanceAction(original: ConnectionIngressAction): Promise<ConnectionIngressInspection> {
    let claimed: ReturnType<ConversationActions['claim']> | undefined
    let client: DurableIngressCore | undefined
    this.transaction(() => {
      const record = this.read(original.ingressId)
      if (!record || record.kind !== 'action' || record.state === 'refused') return
      try {
        this.assertService(record.connectionId)
        claimed = this.permissions.claim(record, target => {
          client = this.options.core(target.binding.executionHostId, record.input?.author.authoritySource?.executionRuntimeId ?? target.binding.executionRuntimeId)
          // Keep the original received record until its exact consumer can start.
          return !!(target.kind === 'question' ? client?.replySessionQuestion : client?.respondAgentInteraction)
        })
        if (claimed && record.state === 'received') this.write(claimed.record)
      }
      catch (error) {
        // A service or storage observation gap cannot consume this already acknowledged original event.
        if (error instanceof AgentMuxError && ['INGRESS_SERVICE_DISABLED', 'INGRESS_SERVICE_UNCONFIRMED', 'INGRESS_STORAGE_UNCONFIRMED'].includes(error.code)) return
        if (!(error instanceof AgentMuxError) || error.code !== 'INGRESS_QUESTION_ANSWER_INVALID' && !CONNECTION_INGRESS_AUTHORITY_CODES.includes(error.code as never)) throw error
        if (record.state === 'received') this.write({ ...record, state: 'refused', code: error.code as NonNullable<ConnectionIngressAction['code']> })
      }
    })
    if (claimed && client) {
      const input = claimed.input, record = claimed.record
      if (!claimed.own) {
        // A retained claim is not evidence of dispatch. Only this exact execution
        // owner's original receipt can establish absence; any saved/unknown
        // operation is observation-only and is never automatically resubmitted.
        try {
          const observed = await this.inspectAction(record, client)
          // Once an execution receipt was seen, a later empty read cannot
          // authorize even an identical card event to call the responder again.
          if (observed.started || !this.permissions.recoveryIngressId(input.operationId)) return observed.inspection
        } catch { return this.unavailableAction(record) }
      }
      const assertCurrent = async (intent: import('./conversation-actions.js').ExternalActionInput) => {
        const authority = await this.authority({ operationId: input.operationId })
        if (authority.authority !== 'current' || externalActionIntentDigest(intent) !== record.input!.intentDigest || !isDeepStrictEqual(intent.externalAction, record.input!.author)) fail('INGRESS_AUTHORITY_REVISED')
      }
      try {
        if ('expectedRequest' in input) await client?.respondAgentInteraction?.(input, { externalAction: { identity: record.input!.author, assertCurrent } })
        else await client?.replySessionQuestion?.(input, { externalQuestion: { identity: record.input!.author, assertCurrent } })
      } catch { /* A Core response may be saved or written. Only inspect this exact operation. */ }
      try {
        return (await this.inspectAction(record, client)).inspection
      } catch { return this.unavailableAction(record) }
    }
    return await this.inspect({ ingressId: original.ingressId })
  }
  private inspectContext(ingress: ConnectionIngressMessage, receipt: import('@agentmux/core').AgentInputSubmissionReceipt | null): import('@agentmux/core/connections').ConnectionIngressContextObservation | undefined {
    const input = ingress.input, quote = input?.channelQuote
    if (!input || !quote) return undefined
    const summary = { coverage: quote.coverage, quotedMessages: quote.records.length, gapCount: quote.gaps.length,
      ...(input.contextObservation ? { code: input.contextObservation } : {}) }
    if (!this.contextPositions || !input.contextSource) return { ...summary, positionMessageId: null, observation: 'unavailable' }
    try {
      if (receipt) this.contextPositions.observe(ingress, receipt)
      const position = this.contextPositions.position({ bindingId: input.author.bindingId, bindingRevision: ingressContextRevision(ingress, input.author.bindingRevision),
        hostId: input.hostId, agentSessionId: input.agentSessionId, source: input.contextSource })
      return { ...summary, positionMessageId: position?.messageId ?? null, observation: 'observed' }
    } catch {
      return { ...summary, positionMessageId: null, observation: 'unavailable' }
    }
  }
  async inspect(value: ConnectionIngressInspectInput, context?: ConnectionIngressReadContext): Promise<ConnectionIngressInspection> {
    const input = parseIngressParams('connection.ingress.inspect', value)
    return this.inspectRecord(input, this.read(input.ingressId), context)
  }
  private async inspectRecord(input: ConnectionIngressInspectInput, ingress: ConnectionIngressRecord | null,
    context?: ConnectionIngressReadContext, reconcile = false): Promise<ConnectionIngressInspection> {
    await context?.authorize(ingress)
    const continuation = () => {
      const source = ingress && ingress.kind !== 'action' ? this.rejoinSource(ingress) : undefined
      return source ? { rejoinSource: source } : {}
    }
    const preparation = ingress && ingress.kind !== 'action' ? this.preparationObservation(ingress) : undefined
    if (!ingress?.input) return parseIngressResult('connection.ingress.inspect', { ingress, inputReceipt: null, observation: 'not-started', ...(preparation ? { preparation } : {}), ...continuation() }, input)
    if (ingress.kind === 'action') {
      try {
        const client = this.options.core(ingress.input.hostId, ingress.input.author.authoritySource?.executionRuntimeId)
        if (!client) throw Error('Original action execution owner is unavailable.')
        return (await this.inspectAction(ingress, client)).inspection
      } catch { return this.unavailableAction(ingress) }
    }

    try {
      const client = this.options.core(ingress.input.hostId, ingress.input.author.authoritySource?.executionRuntimeId)
      if (!client) return { ingress, inputReceipt: null, observation: 'unavailable', ...(preparation ? { preparation } : {}), ...continuation() }
      let inputReceipt = await client.inspectAgentInput({ kind: 'message-control', originalControlOperationId: ingress.input.operationId })
      // Only unresolved native claims warrant a Provider history read. This is
      // outside intake, ordinary inspection and delivery of unrelated messages.
      if (reconcile && inputReceipt?.status === 'unknown' && inputReceipt.persistence === 'confirmed' &&
        inputReceipt.admission?.admission?.transport === 'native' && inputReceipt.admission.admission.native.plan.clientCorrelation &&
        !originalInputAcceptance(inputReceipt)) {
        // Validate the operation, MID, Session and Run before following any returned key.
        parseIngressResult('connection.ingress.inspect', { ingress, inputReceipt, observation: 'observed' }, input)
        // Proving uniqueness may scan a large source. Admit one background
        // lookup per owner; other originals retain their place in the durable
        // index and are due next tick, without queuing new inputs behind it.
        if (this.readingNativeHistory) this.backOff(ingress.ingressId, undefined)
        else {
          this.readingNativeHistory = true
          try {
            const observed = await client.inspectAgentInput({ key: inputReceipt.key, inspectNativeAdoption: true })
            if (observed && observed.originalControlOperationId === ingress.input.operationId &&
              isDeepStrictEqual(observed.ref, inputReceipt.ref)) inputReceipt = projectInputReceipt(inputReceipt, observed)
          } catch { /* Neither a failed read nor conflicting evidence authorizes another attempt. */ }
          finally { this.readingNativeHistory = false }
        }
      }
      const context = this.inspectContext(ingress, inputReceipt)
      const result = parseIngressResult('connection.ingress.inspect', { ingress, inputReceipt, observation: 'observed', ...(context ? { context } : {}), ...(preparation ? { preparation } : {}), ...(inputReceipt ? {} : continuation()) }, input)
      if (inputReceipt && receiverAction(inputReceipt) === 'settled') {
        try { this.database.prepare('UPDATE connection_ingress_message SET input_settled=1 WHERE ingress_id=? AND input_settled=0').run(ingress.ingressId) }
        catch { /* A failed work-index update leaves extra observation work, never erases a valid Core receipt. */ }
        this.recoveryDelay.delete(ingress.ingressId)
      }
      return result
    } catch { return { ingress, inputReceipt: null, observation: 'unavailable', ...(preparation ? { preparation } : {}), ...continuation() } }
  }
  private unavailableAction(ingress: ConnectionIngressAction): ConnectionIngressInspection {
    return { ingress, inputReceipt: null, ...(ingress.input?.responseKind === 'question' ? { questionReceipt: null } : { interactionReceipt: null }), observation: 'unavailable' }
  }
  private async inspectAction(ingress: ConnectionIngressAction, client: DurableIngressCore): Promise<{ started: boolean; inspection: ConnectionIngressInspection }> {
    const input = ingress.input!
    if (input.responseKind === 'question') {
      if (!client.inspectAgentPromptSubmission) throw Error('Original question observation is unavailable.')
      const key = { kind: 'prompt' as const, agentSessionId: input.agentSessionId, expectedRun: input.expectedRun, submissionId: input.operationId }
      const original = await client.inspectAgentPromptSubmission(key)
      const question = original?.admission?.intent?.message?.questionReply, admission = original?.admission
      if (original !== null && (original.agentSessionId !== key.agentSessionId || original.run.runId !== key.expectedRun.runId ||
        (admission?.submissionId ?? admission?.operationId) !== key.submissionId || !isDeepStrictEqual(question?.externalAction, input.author)))
        throw Error('Foreign original question receipt.')
      const questionReceipt = question && admission ? { agentSessionId: input.agentSessionId, expectedRun: input.expectedRun, operationId: input.operationId,
        source: question.source, recordId: question.recordId, questionIds: question.questionIds,
        outcome: admission.transport === 'native' ? admission.native.outcome === 'admitted' ? 'submitted' as const : admission.native.outcome === 'not-applied' ? 'not-applied' as const : 'unknown' as const : 'saved' as const } : null
      return { started: original !== null, inspection: parseIngressResult('connection.ingress.inspect', { ingress, inputReceipt: null, questionReceipt, observation: 'observed' }, { ingressId: ingress.ingressId }) }
    }
    if (!client.inspectAgentInteractionOperation) throw Error('Original permission observation is unavailable.')
    const receipt = await client.inspectAgentInteractionOperation({ agentSessionId: input.agentSessionId, operationId: input.operationId })
    if (receipt && (agentInteractionIntentDigest({ ...receipt, expectedRun: receipt.run }) !== input.intentDigest || !isDeepStrictEqual(receipt.externalAction, input.author))) throw Error('Foreign original interaction receipt.')
    const interactionReceipt = receipt ? { operationId: receipt.operationId, agentSessionId: receipt.agentSessionId, run: receipt.run, delivery: receipt.delivery, nativeAdoption: receipt.nativeAdoption } : null
    return { started: receipt !== null, inspection: parseIngressResult('connection.ingress.inspect', { ingress, inputReceipt: null, interactionReceipt, observation: 'observed' }, { ingressId: ingress.ingressId }) }
  }
  /** Read only original DB authority. Calling Core here would cycle back into an executing input callback. */
  async authority(value: { operationId: string }): Promise<ConnectionIngressAuthority> {
    const input = parseIngressParams('connection.ingress.authority', value)
    let ingress: ConnectionIngressRecord | null = null
    try {
      return this.safe(() => {
        const row = this.database.prepare(`SELECT ingress_id FROM (${intakeRows}) WHERE json_extract(record_json,'$.input.operationId')=? ORDER BY sequence LIMIT 1`).get(input.operationId)
        ingress = row ? this.read(String(row.ingress_id)) : null
        if (!ingress?.input || ingress.state !== 'claimed') return { ingress: null, authority: 'refused', code: 'INGRESS_CLAIM_UNAVAILABLE' }
        if (ingress.kind === 'action') { this.assertService(ingress.connectionId); this.permissions.authorize(ingress); this.permissions.originalInput(ingress) }
        else {
          const issue = this.options.inputRoute?.(ingress)?.unavailable
          if (issue) return { ingress, authority: issue.code === 'MOTE_CHAT_MAIN_EXTERNAL_AUDIENCE' ? 'refused' : 'unavailable', code: issue.code === 'MOTE_CHAT_MAIN_EXTERNAL_AUDIENCE' ? 'INGRESS_INPUT_OUTSIDE_SCOPE' : 'INGRESS_TARGET_UNCONFIRMED' }
          this.authorize(ingress, ingress.input)
        }
        return { ingress, authority: 'current' }
      })
    } catch (error) {
      const code: ConnectionIngressAuthorityCode = error instanceof AgentMuxError && CONNECTION_INGRESS_AUTHORITY_CODES.includes(error.code as never)
        ? error.code as ConnectionIngressAuthorityCode : 'INGRESS_STORAGE_UNCONFIRMED'
      return { ingress, authority: code === 'INGRESS_STORAGE_UNCONFIRMED' || code === 'INGRESS_SERVICE_UNCONFIRMED' || code === 'INGRESS_ADDRESSING_UNCONFIRMED' ? 'unavailable' : 'refused', code }
    }
  }
  /** Observe the frozen input Run or the exact carrier from its Core launch receipt. */
  async inspectInputRuntime(ingressId: string, carrierRunId?: string): Promise<ConnectionIngressRuntimeObservation | null> {
    const original = this.read(ingressId)
    if (!original?.input || original.kind === 'action') return null
    const input = original.input, runId = carrierRunId ?? input.expectedRun.runId
    const result: ConnectionIngressRuntimeObservation = { target: 'unavailable', state: 'unavailable', exitCode: null, continuity: 'unavailable' }
    const client = this.options.core(input.hostId, input.author.authoritySource?.executionRuntimeId)
    if (!client) return result
    try {
      const session = await client.readAgentSession(input.agentSessionId, input.author.authoritySource?.executionRuntimeId)
      result.target = !session ? 'missing' : session.agentSessionId === input.agentSessionId && session.hostId === input.hostId &&
        session.run.runId === runId ? 'original' : 'changed'
      if (session) result.continuity = session.agentSessionId === input.agentSessionId && session.hostId === input.hostId &&
        sessionSemanticResumeSourceRuns(session).includes(runId) ? 'confirmed' : 'unconfirmed'
    } catch { /* A failed metadata observation does not prove the original target changed. */ }
    try {
      const subject = await client.runtimeSubject?.({ kind: 'terminal-run', runId })
      if (subject?.run.runId === runId) {
        result.state = subject.run.state
        result.exitCode = subject.run.state === 'exited' && Number.isSafeInteger(subject.run.exitCode) ? subject.run.exitCode! : null
      }
    } catch { /* The original Run remains unknown, never inferred dead from an input error. */ }
    return result
  }
  /** Ensure this owner's original custody only; explicit Core controls stay at Core. */
  async rejoin(value: ConnectionIngressRejoinInput, context: ConnectionIngressRejoinContext): Promise<import('@agentmux/core/connections').ConnectionIngressRejoinResult> {
    const input = parseIngressParams('connection.ingress.rejoin', value)
    await context.assertCurrent?.()
    const observed = this.read(input.ingressId)
    if (context.actor.kind === 'agent' && (!context.authorize ||
      !observed || observed.kind === 'action' || !observed.input && !observed.group?.target)) throw new AgentMuxError(
      'Custody continuation requires this Agent on the original frozen message target. Context cancellation has separate authority.', 'CONTROL_PERMISSION_DENIED')
    await context.authorize?.(observed)
    if (input.source.kind === 'context-observation' && context.actor.kind === 'agent') {
      const preparation = observed && observed.kind !== 'action' ? this.readPreparation(observed.ingressId) : undefined
      const target = observed?.kind !== 'action' ? observed?.group?.target : undefined
      if (!target || !preparation?.target.source || preparation.target.hostId !== target.hostId ||
        preparation.target.agentSessionId !== target.agentSessionId || preparation.target.author.bindingId !== target.bindingId ||
        preparation.target.author.bindingRevision !== target.bindingRevision) throw new AgentMuxError(
          'Context continuation requires the original observer and this authenticated frozen recipient.', 'CONTROL_PERMISSION_DENIED')
    }
    const selected = this.transaction(() => {
      // The Hosting Runtime and ingress row scope this action identity.
      const record = this.read(input.ingressId)
      if (!record || record.kind === 'action') fail('INGRESS_REJOIN_SOURCE_UNAVAILABLE')
      const row = this.database.prepare('SELECT rejoin_json FROM connection_ingress_message WHERE ingress_id=?').get(input.ingressId)!
      const actions = JSON.parse(String(row.rejoin_json)) as Record<string, IngressRejoinRecord>
      const prior = Object.hasOwn(actions, input.operationId) ? actions[input.operationId] : undefined
      if (prior) {
        if (!isDeepStrictEqual(prior.actor, context.actor) || !isDeepStrictEqual(prior.action.source, input.source)) fail('INGRESS_REJOIN_CONFLICT')
        return { record, action: prior.action, preparationRevision: prior.preparationRevision }
      }
      const source = this.rejoinSource(record)
      const action: ConnectionIngressRejoinAction = { ...input, outcome: source && isDeepStrictEqual(input.source, source) ? 'pending' : 'stale' }
      const preparation = input.source.kind === 'received' ? this.readPreparation(input.ingressId) : undefined
      const active = this.pending.get(input.ingressId)?.observer
      const preparationRevision = input.source.kind === 'received'
        ? preparation && active?.observationId === preparation.observationId ? preparation.revision : (preparation?.revision ?? 0) + 1 : undefined
      Object.defineProperty(actions, input.operationId, { value: { actor: context.actor, action, ...(preparationRevision === undefined ? {} : { preparationRevision }) }, enumerable: true, writable: true })
      this.database.prepare('UPDATE connection_ingress_message SET rejoin_json=? WHERE ingress_id=?').run(JSON.stringify(actions), input.ingressId)
      return { record, action, preparationRevision }
    })
    let action = selected.action
    if (action.outcome === 'pending') {
      await context.authorize?.(this.read(input.ingressId))
      await context.assertCurrent?.()
      // Current input grants authorize only new advancement; an already stored
      // handoff remains readable without turning those observations into grants.
      if (input.source.kind === 'context-observation') {
        action = this.endContextObservation(input, selected.record)
      }
      const inspection = input.source.kind === 'context-observation' ? undefined
        : input.source.kind === 'firstsave' ? await this.ensureOriginalInput(selected.record)
        : await this.dispatchOriginal(input.ingressId, undefined, true, selected.preparationRevision ?? input.source.preparationRevision + 1)
      if (inspection?.inputReceipt) {
        action = this.transaction(() => {
          const row = this.database.prepare('SELECT rejoin_json FROM connection_ingress_message WHERE ingress_id=?').get(input.ingressId)!
          const actions = JSON.parse(String(row.rejoin_json)) as Record<string, IngressRejoinRecord>
          const prior = actions[input.operationId]!
          if (prior.action.outcome === 'pending') {
            prior.action = { ...prior.action, outcome: 'handed-off', inputRef: { key: inspection.inputReceipt!.key, waitGeneration: 1 } }
            this.database.prepare('UPDATE connection_ingress_message SET rejoin_json=? WHERE ingress_id=?').run(JSON.stringify(actions), input.ingressId)
          }
          return prior.action
        })
      }
    }
    if (action.outcome === 'context-ended') {
      await context.authorize?.(this.read(input.ingressId))
      await context.assertCurrent?.()
      // A pending original deliver borrows the frozen gap; replay never creates a new observation.
      const record = this.read(input.ingressId)
      const preparation = this.readPreparation(input.ingressId)
      if (record?.state === 'received' && input.source.kind === 'context-observation' &&
        preparation?.observationId === input.source.observationId && preparation.quote) {
        void this.dispatchOriginal(input.ingressId, undefined, true).catch(error => {
          // Preserve the completed local action when a distinct strong body/target step remains unavailable.
          const code = error instanceof AgentMuxError ? error.code : 'INGRESS_PREPARATION_UNAVAILABLE'
          try { this.transaction(() => { const current = this.read(input.ingressId); if (current?.kind !== 'action' && current?.state === 'received') this.write({ ...current, code }) }) }
          catch { /* The completed local action remains durable even if this later observation cannot be saved. */ }
        })
      }
    }
    return parseIngressResult('connection.ingress.rejoin', { action, inspection: input.source.kind === 'context-observation' ? this.inspectLocal(input.ingressId)
      : await this.inspect({ ingressId: input.ingressId }, context.authorize ? { authorize: context.authorize } : undefined) }, input)
  }
  /** Local action receipts never wait for a distinct Core observation or body step. */
  private inspectLocal(ingressId: string): ConnectionIngressInspection {
    const ingress = this.read(ingressId)
    if (!ingress || ingress.kind === 'action') fail('INGRESS_REJOIN_SOURCE_UNAVAILABLE')
    const preparation = this.preparationObservation(ingress), source = this.rejoinSource(ingress), context = this.inspectContext(ingress, null)
    return parseIngressResult('connection.ingress.inspect', { ingress, inputReceipt: null, observation: ingress.input ? 'unavailable' : 'not-started',
      ...(preparation ? { preparation } : {}), ...(source ? { rejoinSource: source } : {}), ...(context ? { context } : {}) }, { ingressId })
  }
  private endContextObservation(input: ConnectionIngressRejoinInput, record: ConnectionIngressMessage): ConnectionIngressRejoinAction {
    if (input.source.kind !== 'context-observation') fail('INGRESS_REJOIN_SOURCE_UNAVAILABLE')
    const observationId = input.source.observationId
    const preparation = this.readPreparation(input.ingressId), active = this.pending.get(input.ingressId)?.observer
    let prefix: ChannelTranscriptQuote | undefined
    if (preparation?.observationId === input.source.observationId && active?.observationId === input.source.observationId) {
      try { prefix = active.snapshot?.() } catch { /* Only already confirmed native data can enter the frozen gap. */ }
    }
    const action = this.transaction(() => {
      const currentRecord = this.read(input.ingressId), current = this.readPreparation(input.ingressId)
      const row = this.database.prepare('SELECT rejoin_json FROM connection_ingress_message WHERE ingress_id=?').get(input.ingressId)!
      const actions = JSON.parse(String(row.rejoin_json)) as Record<string, { action: ConnectionIngressRejoinAction }>
      const prior = actions[input.operationId]!
      if (prior.action.outcome !== 'pending') return prior.action
      if (currentRecord?.kind !== 'action' && currentRecord?.state === 'received' && current && current.phase !== 'ended' &&
        current.observationId === observationId && current.target.source) {
        // Fresh original local author/grant checks authorize this effect, separately from read access.
        if (!isDeepStrictEqual(this.authorize(currentRecord).author, current.target.author)) fail('INGRESS_AUTHORITY_REVISED')
        const quote = prefix && isDeepStrictEqual(prefix.application, record.application) && prefix.externalConversationId === record.externalConversationId &&
          isDeepStrictEqual(prefix.range, current.range) ? parseChannelTranscriptQuote(prefix)
          : unavailableChannelQuote(record, current.range, 'context-prefix-unavailable')
        quote.gaps = [...quote.gaps, ...current.gaps.filter(item => !quote.gaps.some(gap => gap.reason === item.reason)), { reason: 'context-observation-cancelled' }]
        quote.coverage = quote.records.length ? 'partial' : 'unavailable'
        this.writePreparation(input.ingressId, { ...current, phase: 'ended', quote, gaps: quote.gaps })
        prior.action = { ...prior.action, outcome: 'context-ended' }
      } else prior.action = { ...prior.action, outcome: 'stale' }
      this.database.prepare('UPDATE connection_ingress_message SET rejoin_json=? WHERE ingress_id=?').run(JSON.stringify(actions), input.ingressId)
      return prior.action
    })
    // Consume the named durable source before touching its live observation. Never abort a newer O2.
    if (action.outcome === 'context-ended' && active?.observationId === observationId) active.abort.abort()
    return action
  }
  private rejoinSource(record: ConnectionIngressMessage): ConnectionIngressRejoinSource | undefined {
    if (record.state === 'received') {
      const preparation = this.readPreparation(record.ingressId)
      return preparation && preparation.phase !== 'ended' && preparation.target.source
        ? { kind: 'context-observation', observationId: preparation.observationId }
        : { kind: 'received', preparationRevision: preparation?.revision ?? 0 }
    }
    const ref = record.input
    return record.state === 'claimed' && ref?.admissionIntent && !this.inputSettled(record.ingressId) ? { kind: 'firstsave', messageOperationId: ref.operationId, messageId: ref.messageId, expectedRun: ref.expectedRun } : undefined
  }
  /** Read newest original group events, independently of local receiver aliases or claim success. */
  async listAudience(input: import('@agentmux/core/connections').ConnectionIngressAudienceInput): Promise<import('@agentmux/core/connections').ConnectionIngressAudiencePage> {
    const application = input.application, limit = input.limit ?? 5
    if (!application || ![application.domain, application.appId, input.externalConversationId].every(value => typeof value === 'string' && value.length > 0) || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) fail('INVALID_CONNECTION_INGRESS')
    return this.safe(() => {
      const fields = [connectionApplicationScope(application), application.appId, input.externalConversationId]
      const audienceRows = "SELECT sequence,ingress_id,record_json FROM connection_ingress_message WHERE domain=? AND app_id=? AND json_extract(record_json,'$.externalConversationId')=? UNION ALL SELECT intake_sequence AS sequence,ingress_id,record_json FROM connection_ingress_event WHERE domain=? AND app_id=? AND json_extract(record_json,'$.externalConversationId')=? AND record_json IS NOT NULL"
      const before = input.beforeIngressId ? this.database.prepare('SELECT sequence FROM (' + audienceRows + ') WHERE ingress_id=?').get(...fields, ...fields, input.beforeIngressId) : undefined
      if (input.beforeIngressId && !before) fail('INGRESS_CURSOR_MISMATCH')
      const rows = this.database.prepare('SELECT record_json FROM (' + audienceRows + ')' + (before ? ' WHERE sequence<?' : '') + ' ORDER BY sequence DESC LIMIT ?').all(...fields, ...fields, ...(before ? [Number(before.sequence)] : []), limit + 1)
      const ingresses = rows.slice(0, limit).map(row => parseConnectionIngressRecord(JSON.parse(String(row.record_json))))
      return { ingresses, nextBeforeIngressId: rows.length > limit ? ingresses.at(-1)!.ingressId : null }
    })
  }
  async list(value: ConnectionIngressListInput) {
    const input = parseIngressParams('connection.ingress.ls', value)
    return this.safe(() => {
      const after = input.afterIngressId ? this.database.prepare(`SELECT sequence FROM (${intakeRows}) WHERE ingress_id=? AND connection_id=?` + (input.bindingId ? " AND COALESCE(json_extract(record_json,'$.group.target.bindingId'),json_extract(record_json,'$.input.author.bindingId'))=?" : '')).get(input.afterIngressId, input.connectionId, ...(input.bindingId ? [input.bindingId] : [])) : undefined
      if (input.afterIngressId && !after) fail('INGRESS_CURSOR_MISMATCH')
      const rows = this.database.prepare(`SELECT record_json FROM (${intakeRows}) WHERE connection_id=? AND sequence>? ` + (input.bindingId ? "AND COALESCE(json_extract(record_json,'$.group.target.bindingId'),json_extract(record_json,'$.input.author.bindingId'))=? " : '') + 'ORDER BY sequence LIMIT ?').all(input.connectionId, Number(after?.sequence ?? 0), ...(input.bindingId ? [input.bindingId] : []), (input.limit ?? 25) + 1)
      const ingresses = rows.slice(0, input.limit ?? 25).map(row => parseConnectionIngressRecord(JSON.parse(String(row.record_json))))
      return { ingresses, nextAfterIngressId: rows.length > ingresses.length ? ingresses.at(-1)!.ingressId : null }
    })
  }
  /** Owner-private bounded observation; callers publish only a redacted diagnostic projection. */
  knownGroup(source: Pick<ConnectionIngressMessage, 'application' | 'externalConversationId'>): boolean {
    return this.safe(() => !!this.database.prepare("SELECT 1 FROM connection_ingress_message WHERE domain=? AND app_id=? AND json_extract(record_json,'$.externalConversationId')=? AND json_extract(record_json,'$.conversationKind')='group' LIMIT 1")
      .get(connectionApplicationScope(source.application), source.application.appId, source.externalConversationId))
  }
  countUnroutedGroupMessages(connection: Pick<ConnectionIngressMessage, 'connectionId' | 'application'>, limit: number) {
    const { connectionId, application } = connection
    return this.safe(() => {
      const row = this.database.prepare(`SELECT count(*) AS observed FROM (
        SELECT 1 FROM connection_ingress_message WHERE connection_id=? AND domain=? AND app_id=? AND ${unroutedGroup} LIMIT ?)`)
        .get(connectionId, connectionApplicationScope(application), application.appId, limit + 1)
      const observed = Number(row!.observed)
      return { count: Math.min(observed, limit), more: observed > limit }
    })
  }
  listMoteChatIntake(application: ConnectionIngressMessage['application'], limit: number, groupSpaceId?: string): { ingresses: ConnectionIngressMessage[]; more: boolean } {
    return this.safe(() => {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) fail('INVALID_CONNECTION_INGRESS')
      const scope = groupSpaceId === undefined ? "json_extract(record_json,'$.conversationKind')='direct'" : "json_extract(record_json,'$.group.mote.spaceId')=?"
      const rows = this.database.prepare(`SELECT record_json FROM connection_ingress_message WHERE domain=? AND app_id=? AND ${scope} ORDER BY sequence DESC LIMIT ?`)
        .all(connectionApplicationScope(application), application.appId, ...(groupSpaceId === undefined ? [] : [groupSpaceId]), limit + 1)
      const ingresses = rows.slice(0, limit).map(row => parseConnectionIngressRecord(JSON.parse(String(row.record_json))) as ConnectionIngressMessage)
      return { ingresses, more: rows.length > limit }
    })
  }
  /** Owner-private page of one application's original messages in intake order; no claim, input or platform effect. */
  listApplication(application: ConnectionIngressMessage['application'], input: { after: number } | { before: number }, limit: number): { rows: IngressApplicationMessage[]; more: boolean } {
    return this.safe(() => {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) fail('INVALID_CONNECTION_INGRESS')
      const backward = 'before' in input, bound = backward ? input.before : input.after
      if (!Number.isSafeInteger(bound) || bound < 0) fail('INVALID_CONNECTION_INGRESS')
      const rows = this.database.prepare(`SELECT sequence,event_json,record_json FROM connection_ingress_message WHERE domain=? AND app_id=? AND sequence${backward ? '<' : '>'}? ORDER BY sequence ${backward ? 'DESC' : 'ASC'} LIMIT ?`)
        .all(connectionApplicationScope(application), application.appId, bound, limit + 1)
      return { more: rows.length > limit, rows: rows.slice(0, limit).map(row => {
        const event = JSON.parse(String(row.event_json)) as Partial<VerifiedIngressMessage>
        const record = parseConnectionIngressRecord(JSON.parse(String(row.record_json))) as ConnectionIngressMessage
        const selection = event.selection === 'mention' ? 'mention'
          : event.selection === 'reply' || record.addressing?.state === 'confirmed' && record.addressing.selection === 'reply' ? 'reply' : 'message'
        return { sequence: Number(row.sequence), record, selection, replyToMessageId: typeof event.replyToMessageId === 'string' ? event.replyToMessageId : null }
      }) }
    })
  }
  /** Bounded count after one intake position; `more` means the count stopped at `cap`. */
  countApplication(application: ConnectionIngressMessage['application'], after: number, cap: number): { count: number; more: boolean } {
    return this.safe(() => {
      const row = this.database.prepare('SELECT COUNT(*) AS total FROM (SELECT 1 FROM connection_ingress_message WHERE domain=? AND app_id=? AND sequence>? LIMIT ?)').get(connectionApplicationScope(application), application.appId, after, cap + 1)
      const total = Number(row?.total ?? 0)
      return { count: Math.min(total, cap), more: total > cap }
    })
  }
  newestApplication(application: ConnectionIngressMessage['application']): number | null {
    return this.safe(() => {
      const row = this.database.prepare('SELECT MAX(sequence) AS newest FROM connection_ingress_message WHERE domain=? AND app_id=?').get(connectionApplicationScope(application), application.appId)
      return row?.newest === null || row?.newest === undefined ? null : Number(row.newest)
    })
  }
  /** Private recovery reader: unfinished observation or unclaimed input, bounded to this connection. */
  received(connectionId: string, afterIngressId?: string, limit = 25): { ingressIds: string[]; recordingIds?: string[]; deferred?: true; nextAfterIngressId: string | null } {
    return this.safe(() => {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) fail('INVALID_CONNECTION_INGRESS')
      const after = afterIngressId ? this.database.prepare(`SELECT sequence FROM (${intakeRows}) WHERE connection_id=? AND ingress_id=?`).get(connectionId, afterIngressId) : undefined
      if (afterIngressId && !after) fail('INGRESS_CURSOR_MISMATCH')
      // Without the partial index, project eligibility only on a bounded range
      // of the connection index. Never filter an unbounded history before LIMIT.
      const rows = this.database.prepare(`SELECT ingress_id,sequence,received,eligible FROM (
        SELECT ingress_id,sequence,connection_id,json_extract(record_json,'$.state')='received' AS received,
          ${this.indexedRecovery ? '1' : 'CASE WHEN ' + unfinishedMessage + ' THEN 1 ELSE 0 END'} AS eligible FROM connection_ingress_message ${this.indexedRecovery ? 'WHERE ' + unfinishedMessage : ''}
        UNION ALL SELECT ingress_id,intake_sequence AS sequence,connection_id,${this.indexedRecovery ? '1' : unfinishedAction},0 FROM connection_ingress_event
          WHERE record_json IS NOT NULL ${this.indexedRecovery ? 'AND ' + unfinishedAction : ''}
      ) WHERE connection_id=? AND sequence>? ORDER BY sequence LIMIT ?`)
        .all(connectionId, Number(after?.sequence ?? 0), limit + 1)
      const claimed = this.database.prepare("SELECT ingress_id,sequence FROM connection_ingress_message WHERE connection_id=? AND input_settled=0 AND json_extract(record_json,'$.state')='claimed' AND sequence>? ORDER BY sequence LIMIT ?")
        .all(connectionId, Number(after?.sequence ?? 0), limit + 1)
      // Cursor over all candidates, even when a whole page is sleeping. Recording
      // and delivery have independent deadlines and either can wake the original.
      const candidates = new Map<string, number>(), input = new Set<string>(), recording = new Set<string>()
      for (const row of rows) {
        const id = String(row.ingress_id)
        candidates.set(id, Number(row.sequence))
        if (row.received) input.add(id)
        else if (row.eligible && !this.recording.has(id) && (this.recordingDelay.get(id)?.nextAt ?? 0) <= Date.now()) recording.add(id)
      }
      for (const row of claimed) {
        const id = String(row.ingress_id)
        candidates.set(id, Number(row.sequence))
        if (this.inputRecoveryDue(id)) input.add(id)
      }
      for (const row of this.permissions.recoveryCandidates(connectionId, Number(after?.sequence ?? 0), limit + 1)) {
        candidates.set(row.ingressId, row.sequence)
        if (this.inputRecoveryDue(row.ingressId)) input.add(row.ingressId)
      }
      const page = [...candidates].sort((a, b) => a[1] - b[1]).slice(0, limit).map(([id]) => id)
      const ingressIds = page.filter(id => input.has(id))
      const recordingIds = page.filter(id => recording.has(id))
      const deferred = page.some(id => !input.has(id) && !recording.has(id) && (this.recoveryDelay.has(id) || this.recordingDelay.has(id) || this.recording.has(id)))
      return { ingressIds, ...(recordingIds.length ? { recordingIds } : {}), ...(deferred ? { deferred: true as const } : {}), nextAfterIngressId: candidates.size > page.length ? page.at(-1)! : null }
    })
  }
}
