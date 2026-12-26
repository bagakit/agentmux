import { sha256 } from '@noble/hashes/sha2.js'
import type { AgentInputSubmissionReceipt } from '../agent-input-wait.js'
import type { AgentProviderInputInitialization } from '../agent-provider.js'
import { parseProviderInputInitialization } from '../agent-initialization.js'
import { agentPromptInputId } from '../agent-prompt-condition.js'
import { connectionDiagnosisIntakeCodes, connectionDiagnosisSourceCodes, type ConnectionDiagnosisIntake } from '../connection-diagnosis-contract.js'
import { parseConnectionDiagnosisWaiting } from '../connection-diagnosis-codec.js'
import { readAgentPromptPreparationWait, type AgentPromptPreparationWaitReason } from '../prompt-preparation.js'
import { parseConnectionObservation, parseConnectionReceiverLifecycle } from '../connection-record-codec.js'
import { sameConnectionApplication, type ConnectionObservation, type ConnectionReceiverObservation } from '../connections-contract.js'
import type { ConnectionIngressMessage } from '../ingress-contract.js'
import { parseConnectionActor } from '../room-binding-codec.js'
import { AgentMuxError } from '../errors.js'
import { isMoteChatReplyStatus, type MoteChatReplyStatus, type MoteChatTarget } from './chat-contract.js'
import type { ConnectionDelivery, ConnectionDeliveryCoverage, ConnectionDeliveryObservation, ConnectionDeliveryReceiptReason } from '../connection-delivery-contract.js'
import type { ConnectionDeliverySourceObservation } from '../connection-diagnosis-source.js'
import { CONNECTION_DELIVERY_GAP_REASONS, CONNECTION_DELIVERY_RECEIPT_REASONS, CONNECTION_DELIVERY_STATES,
  parseConnectionDeliveryObservation, parseConnectionDeliverySourceObservation } from '../connection-delivery-codec.js'
import type { ConnectionIngressRuntimeObservation } from '../ingress-contract.js'
import { parseMoteConnectionValues, parseMotePreferencesTarget, type MoteConnectionRef } from './preferences.js'
import { rpcRecord } from '../rpc-data.js'

export const moteChatDiagnosisWindowLimit = 5 as const
/** Original typed causes only; exception messages and arbitrary codes never cross this boundary. */
export const moteChatDiagnosisCodes = [...connectionDiagnosisIntakeCodes, ...connectionDiagnosisSourceCodes,
  'MOTE_CHAT_TARGET_CHANGED', 'MOTE_CHAT_CONNECTION_UNAVAILABLE', 'MOTE_CHAT_SOURCE_MISMATCH',
  'MOTE_CHAT_ADMISSION_CONFLICT', 'MOTE_CHAT_ROUTE_CHANGED', 'MOTE_CHAT_QUOTA_EXHAUSTED', 'MOTE_CHAT_GROUP_PARTICIPANTS_UNCONFIRMED',
  'MOTE_CHAT_AUTHORITY_UNCONFIRMED', 'MOTE_CHAT_ROUTE_DISABLED', 'MOTE_CHAT_PREPARE_MISMATCH',
  'MOTE_CHAT_CREATE_MISMATCH', 'MOTE_CHAT_SOURCE_UNCONFIRMED', 'MOTE_CHAT_HOST_UNAVAILABLE',
  'MOTE_CHAT_EXECUTOR_REQUIRED', 'MOTE_CHAT_EXECUTOR_UNAVAILABLE', 'MOTE_CHAT_EXECUTOR_UNCONFIRMED',
  'MOTE_CHAT_TARGET_UNCONFIRMED', 'MOTE_CHAT_AGENT_RETIRED', 'MOTE_CHAT_CONTEXT_UNCONFIRMED',
  'MOTE_CHAT_RECOVERY_PENDING', 'MOTE_CHAT_RECOVERY_UNAVAILABLE',
  'MOTE_CHAT_STORAGE_UNCONFIRMED', 'INGRESS_RECOVERY_PENDING', 'MOTE_CHAT_REPLY_ROUTE_UNCONFIRMED', 'MOTE_CHAT_MAIN_EXTERNAL_AUDIENCE', 'MOTE_CHAT_MAIN_REQUIRED', 'MOTE_CHAT_MAIN_UNCONFIRMED', 'MOTE_MAIN_CHANGED', 'CONTROL_UNAVAILABLE',
  'CONNECTION_SERVICE_DISABLED', 'CONNECTION_SERVICE_UNCONFIRMED', 'INGRESS_PREPARATION_UNAVAILABLE'
] as const
export type MoteChatDiagnosisCode = typeof moteChatDiagnosisCodes[number]
export const moteChatDiagnosisCode = (value: unknown): MoteChatDiagnosisCode | null => moteChatDiagnosisCodes.find(code => code === value) ?? null
/** Original preclaim leaves only; this is not a general error-log or Provider error catalog. */
export const moteChatInputFailureCodes = [
  'UNKNOWN_AGENT_SESSION', 'AGENT_SESSION_STORE_READ_UNCONFIRMED', 'STALE_AGENT_SESSION',
  'AGENT_SESSION_IDENTITY_CONFLICT', 'AGENT_SESSION_RUN_MISMATCH', 'STALE_AGENT_SESSION_BINDING',
  'AGENT_RUN_NOT_RUNNING', 'CTXMUX_INPUT_CURSOR_MISSING', 'CTXMUX_DISCONNECTED',
  'AGENT_INTERACTION_PENDING', 'AGENT_PROMPT_SUBMISSION_BUSY', 'AGENT_PROMPT_INPUT_UNCONFIRMED', 'AGENT_INITIAL_INPUT_UNCONFIRMED',
  'AGENT_NATIVE_INPUT_UNAVAILABLE',
  'AGENT_PROMPT_OPERATION_CONFLICT', 'AGENT_PROMPT_SOURCE_CHANGED', 'INVALID_AGENT_PROMPT',
  'INVALID_SESSION_ID', 'INVALID_AGENT_PROVIDER', 'UNKNOWN_PROVIDER', 'AGENT_PROMPT_CANCELLED',
  'EXTERNAL_INPUT_AUTHORITY_UNCONFIRMED', 'INGRESS_SERVICE_DISABLED', 'INGRESS_SERVICE_UNCONFIRMED',
  'INGRESS_ACTOR_NOT_AUTHORIZED', 'INGRESS_AUTHORITY_REVISED', 'INGRESS_BINDING_UNAVAILABLE',
  'INGRESS_CONNECTION_UNAVAILABLE', 'INGRESS_INPUT_MISMATCH', 'INGRESS_TARGET_UNCONFIRMED'
] as const
export type MoteChatInputFailureCode = typeof moteChatInputFailureCodes[number]
export type MoteChatDiagnosisInput = { target: MoteChatTarget; conversationKind?: 'group'; includeSource?: true }
const inputObservationPhases = ['current-run', 'input-coordination', 'current-target', 'native-initialization'] as const
export type MoteChatInputWaitObservation = {
  phase: typeof inputObservationPhases[number] | null
  initialization: AgentProviderInputInitialization | null
}
/** A bounded observation of the explicit reply lane for this intake. */
export type MoteChatDiagnosisReply = MoteChatReplyStatus
  | { state: 'not-started' }
  | { state: 'unavailable' }
/** Exact original identifiers for an authorized group refusal read. */
export type MoteChatDiagnosisSource = Pick<ConnectionIngressMessage, 'ingressId' | 'actor' | 'externalConversationId' | 'externalMessageId'> & { receivedAt: number | null }
export type MoteChatDiagnosisIntake = {
  key: string
  state: 'received' | 'refused' | 'claimed'
  code: MoteChatDiagnosisCode | null
  codeRecorded: boolean
  /** Current owner-scoped guidance, never a retained intake failure or delivery receipt. */
  noticeCode?: 'MOTE_CHAT_MAIN_EXTERNAL_AUDIENCE' | 'MOTE_CHAT_MAIN_UNCONFIRMED' | 'MOTE_CHAT_REPLY_ROUTE_UNCONFIRMED'
  preparation: 'not-admitted' | 'reserved' | 'prepared' | 'creation-dispatched' | 'ready' | 'other-route'
  source?: MoteChatDiagnosisSource
  reply?: MoteChatDiagnosisReply
  input: { status: AgentInputSubmissionReceipt['status'] | null; observation: 'not-started' | 'observed' | 'unavailable'
    controlState: AgentInputSubmissionReceipt['control']['state'] | null
    receiptObservation: AgentInputSubmissionReceipt['observation'] | null
    /** Last retained reason, not proof of an active await or permission to retry. */
    waiting: ConnectionDiagnosisIntake['waiting']
    waitObservation: MoteChatInputWaitObservation | null
    preparationReason: AgentPromptPreparationWaitReason | null
    failureCode: MoteChatInputFailureCode | null
    runtime: ConnectionIngressRuntimeObservation | null }
}
function originalInputFailure(receipt: AgentInputSubmissionReceipt) {
  const waiting = receipt.control.waiting
  return waiting?.phase === 'native-environment' ? waiting.observation?.failure : waiting?.failure
}
/** Read only the original retained typed cause; never infer one from text or nested error details. */
export function moteChatInputFailureCode(receipt: AgentInputSubmissionReceipt): MoteChatInputFailureCode | null {
  const failure = originalInputFailure(receipt)
  return moteChatInputFailureCodes.find(code => code === failure?.code) ?? null
}
/** Project only retained typed detail. It neither qualifies a successor Run nor grants input. */
export function moteChatInputWaitObservation(receipt: AgentInputSubmissionReceipt): MoteChatInputWaitObservation | null {
  const waiting = receipt.control.waiting
  if (!waiting) return null
  const phase = 'observation' in waiting ? inputObservationPhases.find(phase => phase === waiting.observation?.phase) ?? null : null
  let initialization: AgentProviderInputInitialization | null = null
  if ('initialization' in waiting && waiting.initialization) {
    const { state, reason, source, scope } = waiting.initialization
    try { initialization = parseProviderInputInitialization({ state, reason, source, scope }) } catch { /* Optional detail stays unknown. */ }
  }
  return phase === null && initialization === null ? null : { phase, initialization }
}
/** Read a typed original preparation observation, then discard every private identity and retry fence. */
export function moteChatPreparationReason(receipt: AgentInputSubmissionReceipt): AgentPromptPreparationWaitReason | null {
  const observed = readAgentPromptPreparationWait(originalInputFailure(receipt))
  return observed && observed.agentSessionId === receipt.key.agentSessionId && observed.runId === receipt.key.expectedRun.runId &&
    observed.operationId === agentPromptInputId(receipt.key) ? observed.reason : null
}
export const moteChatDiagnosisIssues = ['configuration-unavailable', 'target-changed', 'service-unavailable', 'connection-unavailable', 'receiver-unavailable', 'intake-unavailable', 'group-intake-unavailable'] as const
/** One generation's publication window, never a causal reply to an individual intake. */
export type MoteChatDiagnosisPublication = {
  generationKey: string
  /** Provider frozen by the original prepared launch; never the current Mote default. */
  preparedProviderId: string | null
  intakeKeys: string[]
  reading: 'not-started' | 'unavailable' | 'observed'
  observation: ConnectionDeliveryObservation | null
  sourceObservation: ConnectionDeliverySourceObservation | null
  effectObservation: ConnectionDeliveryObservation | null
  coverage: { state: ConnectionDeliveryCoverage['state']; gaps: Array<{
    reason: ConnectionDeliveryCoverage['gaps'][number]['reason']; code: typeof connectionDiagnosisSourceCodes[number] | null; codeRecorded: boolean
  }>; more: boolean; originCount: number } | null
  effects: Array<{ kind: 'conversation' | 'interaction' | 'binding-notice' | 'query-feedback' | 'mote-chat-reply'; effect: ConnectionDelivery['effect']; state: ConnectionDelivery['state'];
    receipt: { state: 'confirmed' | 'unknown' | 'not-applied'; reason: ConnectionDeliveryReceiptReason | null } | null;
    resourceUpload: NonNullable<ConnectionDelivery['resourceUpload']>['state'] | null }> | null
  more: boolean
}
export type MoteChatDiagnosis = {
  /** Diagnostic equality, never a selector, capability or a private path. */
  targetKey: string
  limit: typeof moteChatDiagnosisWindowLimit
  configuration: { revision: number; enabled: boolean; connection: MoteConnectionRef | null } | null
  readiness: { state: 'ready' | 'unavailable' | 'not-configured'; code: MoteChatDiagnosisCode | null }
  service: { enabled: boolean; revision: number } | null
  adapterService: { enabled: boolean; revision: number } | null
  connection: ({ enabled: boolean; revision: number
    /** Only the current receiver's public lifecycle. Its recovery reference stays with the connection owner. */
    receiver?: Pick<ConnectionReceiverObservation, 'state' | 'reason' | 'nextAttemptAt'>
  } & ConnectionObservation) | null
  incoming: { rows: MoteChatDiagnosisIntake[]; more: boolean } | null
  /** Management-only window on the selected bot's original intake, independent of Mote group ownership. */
  unroutedGroupMessages?: { count: number; more: boolean }
  publications: MoteChatDiagnosisPublication[]
  issues: Array<typeof moteChatDiagnosisIssues[number]>
}
/** Hash only the exact parsed input. Neither fingerprint grants history, retry or management authority. */
export function moteChatDiagnosisKey(target: MoteChatTarget, ingressId?: string): string {
  return diagnosisKey(target, ingressId === undefined ? 'target' : 'intake', ingressId)
}
export function moteChatDiagnosisGenerationKey(target: MoteChatTarget, generationId: string): string {
  return diagnosisKey(target, 'generation', generationId)
}
function diagnosisKey(target: MoteChatTarget, kind: 'target' | 'intake' | 'generation', id?: string): string {
  const original = parseMotePreferencesTarget(target)
  if (id !== undefined && (typeof id !== 'string' || !id.trim() || /[\u0000-\u001f\u007f]/u.test(id)))
    throw new AgentMuxError('A diagnostic intake key requires its original identity.', 'INVALID_CONTROL_REQUEST')
  const encoded = JSON.stringify(['mote-chat-diagnosis-v1', id === undefined ? [kind, original] : [kind, original, id]],
    (_key, item: unknown) => item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : item)
  return Array.from(sha256(new TextEncoder().encode(encoded)), byte => byte.toString(16).padStart(2, '0')).join('')
}

const fail = (): never => { throw new AgentMuxError('The redacted Mote chat diagnosis is malformed or belongs to another original target.', 'CONTROL_PROTOCOL_ERROR') }
function fields(value: unknown, names: string[]): Record<string, unknown> {
  const p = rpcRecord(value, names, 'CONTROL_PROTOCOL_ERROR')
  if (names.some(name => !Object.hasOwn(p, name))) fail()
  return p
}
function member<T extends string>(value: unknown, choices: readonly T[]): T { if (!choices.includes(value as T)) fail(); return value as T }
function bool(value: unknown): boolean { if (typeof value !== 'boolean') fail(); return value as boolean }
function count(value: unknown, min: number): number { if (!Number.isSafeInteger(value) || Number(value) < min) fail(); return value as number }
function key(value: unknown): string { if (typeof value !== 'string' || !/^[a-f0-9]{64}$/u.test(value)) fail(); return value as string }
function sourceId(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 16_384 || /[\u0000-\u001f\u007f]/u.test(value)) return fail()
  return value
}
function nullable<T>(value: unknown, parse: (value: unknown) => T): T | null { return value === null ? null : parse(value) }
function array<T>(value: unknown, parse: (value: unknown) => T, limit: number): T[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length > limit || Reflect.ownKeys(value).length !== value.length + 1) fail()
  return Array.from({ length: (value as unknown[]).length }, (_, index) => {
    const entry = Object.getOwnPropertyDescriptor(value, String(index))
    if (!entry?.enumerable || !('value' in entry)) fail()
    return parse(entry!.value)
  })
}
export function parseMoteChatDiagnosis(value: unknown, input?: MoteChatDiagnosisInput): MoteChatDiagnosis {
  const required = ['targetKey', 'limit', 'configuration', 'readiness', 'service', 'adapterService', 'connection', 'incoming', 'publications', 'issues']
  const p = rpcRecord(value, [...required, 'unroutedGroupMessages'], 'CONTROL_PROTOCOL_ERROR')
  if (required.some(name => !Object.hasOwn(p, name))) fail()
  const targetKey = key(p.targetKey)
  if (p.limit !== moteChatDiagnosisWindowLimit || input && targetKey !== moteChatDiagnosisKey(input.target)) fail()
  const configuration = nullable(p.configuration, value => {
    const c = fields(value, ['revision', 'enabled', 'connection'])
    const connection = parseMoteConnectionValues({ connection: c.connection }, 'CONTROL_PROTOCOL_ERROR').connection
    if (c.enabled === true && connection === null) fail()
    return { revision: count(c.revision, 1), enabled: bool(c.enabled), connection }
  })
  const unroutedGroupMessages = p.unroutedGroupMessages === undefined ? undefined : (() => {
    if (input && input.conversationKind !== 'group' || !configuration?.connection) fail()
    const sample = fields(p.unroutedGroupMessages, ['count', 'more'])
    const observed = count(sample.count, 0), more = bool(sample.more)
    if (observed > moteChatDiagnosisWindowLimit || more && observed !== moteChatDiagnosisWindowLimit) fail()
    return { count: observed, more }
  })()
  const r = fields(p.readiness, ['state', 'code']), readiness = {
    state: member(r.state, ['ready', 'unavailable', 'not-configured'] as const),
    code: nullable(r.code, value => member(value, moteChatDiagnosisCodes))
  }
  if (readiness.state !== 'unavailable' && readiness.code !== null) fail()
  const service = (value: unknown) => { const s = fields(value, ['enabled', 'revision']); return { enabled: bool(s.enabled), revision: count(s.revision, 0) } }
  const connection = nullable(p.connection, value => {
    const c = rpcRecord(value, ['enabled', 'revision', 'authentication', 'transport', 'intake', 'delivery', 'recovery', 'receiver'], 'CONTROL_PROTOCOL_ERROR')
    try {
      return { enabled: bool(c.enabled), revision: count(c.revision, 1),
        ...parseConnectionObservation({ authentication: c.authentication, transport: c.transport, intake: c.intake, delivery: c.delivery, recovery: c.recovery }),
        ...(c.receiver === undefined ? {} : { receiver: parseConnectionReceiverLifecycle(c.receiver) }) }
    } catch { return fail() }
  })
  const incoming = nullable(p.incoming, value => {
    const page = fields(value, ['rows', 'more'])
    const rows = array(page.rows, value => {
      const row = rpcRecord(value, ['key', 'state', 'code', 'codeRecorded', 'noticeCode', 'preparation', 'input', 'reply', 'source'], 'CONTROL_PROTOCOL_ERROR')
      if (['key', 'state', 'code', 'codeRecorded', 'preparation', 'input'].some(name => !Object.hasOwn(row, name))) fail()
      const noticeCode = row.noticeCode === undefined ? undefined : member(row.noticeCode, ['MOTE_CHAT_MAIN_EXTERNAL_AUDIENCE', 'MOTE_CHAT_MAIN_UNCONFIRMED', 'MOTE_CHAT_REPLY_ROUTE_UNCONFIRMED'] as const)
      const i = fields(row.input, ['status', 'observation', 'controlState', 'receiptObservation', 'waiting', 'waitObservation', 'preparationReason', 'failureCode', 'runtime'])
      const code = nullable(row.code, value => member(value, moteChatDiagnosisCodes)), codeRecorded = bool(row.codeRecorded)
      const preparation = member(row.preparation, ['not-admitted', 'reserved', 'prepared', 'creation-dispatched', 'ready', 'other-route'] as const)
      const source = row.source === undefined ? undefined : (() => {
        if (input && (input.conversationKind !== 'group' || input.includeSource !== true) || row.state !== 'refused' ||
          code !== 'INGRESS_ACTOR_NOT_AUTHORIZED' || preparation !== 'not-admitted' || !configuration?.connection) return fail()
        const original = fields(row.source, ['ingressId', 'actor', 'externalConversationId', 'externalMessageId', 'receivedAt'])
        const ingressId = sourceId(original.ingressId)
        let actor: MoteChatDiagnosisSource['actor']
        try { actor = parseConnectionActor(original.actor) } catch { return fail() }
        if (!sameConnectionApplication(actor.application, configuration.connection.application) ||
          input && row.key !== moteChatDiagnosisKey(input.target, ingressId)) return fail()
        return { ingressId, actor, externalConversationId: sourceId(original.externalConversationId), externalMessageId: sourceId(original.externalMessageId),
          receivedAt: nullable(original.receivedAt, value => count(value, 0)) }
      })()
      let reply: MoteChatDiagnosisReply | undefined
      if (row.reply !== undefined) {
        if (input?.conversationKind === 'group' || preparation !== 'ready' || row.state !== 'claimed') fail()
        const candidate = rpcRecord(row.reply, ['state', 'confirmed', 'total'], 'CONTROL_PROTOCOL_ERROR')
        if (candidate.state === 'unavailable' || candidate.state === 'not-started') {
          fields(row.reply, ['state']); reply = { state: candidate.state }
        } else {
          if (!isMoteChatReplyStatus(candidate)) return fail()
          reply = candidate
        }
      }
      const observation = member(i.observation, ['not-started', 'observed', 'unavailable'] as const)
      const status = nullable(i.status, value => member(value, ['waiting', 'stopped', 'terminal-confirmed', 'admitted', 'launch-carried', 'not-applied', 'unknown'] as const))
      const controlState = nullable(i.controlState, value => member(value, ['enabled', 'stopped-before-dispatch', 'dispatch-authorized'] as const))
      const receiptObservation = nullable(i.receiptObservation, value => member(value, ['owned', 'rejoin-needed', 'closed'] as const))
      const preparationReason = nullable(i.preparationReason, value => member(value, ['context-compaction', 'native-busy'] as const))
      const failureCode = nullable(i.failureCode, value => member(value, moteChatInputFailureCodes))
      const waitObservation = nullable(i.waitObservation, value => {
        const w = fields(value, ['phase', 'initialization'])
        const phase = nullable(w.phase, value => member(value, inputObservationPhases))
        const initialization = nullable(w.initialization, value => {
          try { return parseProviderInputInitialization(value) } catch { return fail() }
        })
        if (phase === null && initialization === null) fail()
        return { phase, initialization }
      })
      const runtime = nullable(i.runtime, value => {
        const r = fields(value, ['target', 'state', 'exitCode', 'continuity'])
        const target = member(r.target, ['original', 'changed', 'missing', 'unavailable'] as const)
        const state = member(r.state, ['running', 'exited', 'interrupted', 'unavailable'] as const)
        const continuity = member(r.continuity, ['confirmed', 'unconfirmed', 'unavailable'] as const)
        if ((target === 'missing' || target === 'unavailable') && continuity !== 'unavailable') fail()
        if (target === 'original' && continuity !== 'confirmed') fail()
        if (r.exitCode !== null && (!Number.isSafeInteger(r.exitCode) || state !== 'exited')) fail()
        return { target, state, exitCode: r.exitCode as number | null, continuity }
      })
      if (runtime !== null && status !== 'waiting' && status !== 'terminal-confirmed' && status !== 'admitted' && status !== 'launch-carried') fail()
      let waiting: ConnectionDiagnosisIntake['waiting']
      try { waiting = parseConnectionDiagnosisWaiting(i.waiting) } catch { return fail() }
      if (code !== null && !codeRecorded || status !== null && (observation !== 'observed' || preparation === 'other-route')) fail()
      if (status === null ? controlState !== null || receiptObservation !== null || waiting !== null || preparationReason !== null || failureCode !== null
        : controlState === null || receiptObservation === null) fail()
      if (status === 'waiting' && (controlState !== 'enabled' || receiptObservation === 'closed') ||
          status === 'stopped' && controlState !== 'stopped-before-dispatch' ||
          (status === 'admitted' || status === 'launch-carried' || status === 'not-applied' || status === 'terminal-confirmed') && controlState !== 'dispatch-authorized' ||
          status !== null && status !== 'waiting' && receiptObservation !== 'closed') fail()
      if ((preparationReason !== null || failureCode !== null || waitObservation !== null) && waiting === null) fail()
      if (preparationReason !== null && failureCode !== null) fail()
      return { key: key(row.key), state: member(row.state, ['received', 'refused', 'claimed'] as const), code, codeRecorded, ...(noticeCode === undefined ? {} : { noticeCode }),
        preparation, ...(reply === undefined ? {} : { reply }), ...(source === undefined ? {} : { source }),
        input: { status, observation, controlState, receiptObservation, waiting, waitObservation, preparationReason, failureCode, runtime } }
    }, moteChatDiagnosisWindowLimit)
    if (new Set(rows.map(row => row.key)).size !== rows.length) fail()
    return { rows, more: bool(page.more) }
  })
  const issues = array(p.issues, value => member(value, moteChatDiagnosisIssues), moteChatDiagnosisIssues.length)
  if (new Set(issues).size !== issues.length) fail()
  const eligible = new Set(incoming?.rows.filter(row => row.preparation !== 'other-route').map(row => row.key)), associated = new Set<string>()
  const publications = array(p.publications, value => {
    const v = fields(value, ['generationKey', 'preparedProviderId', 'intakeKeys', 'reading', 'observation', 'sourceObservation', 'effectObservation', 'coverage', 'effects', 'more'])
    const preparedProviderId = nullable(v.preparedProviderId, value => {
      if (typeof value !== 'string' || !value || /[\0\r\n]/u.test(value) || new TextEncoder().encode(value).byteLength > 4096) fail()
      return value as string
    })
    const intakeKeys = array(v.intakeKeys, key, moteChatDiagnosisWindowLimit)
    if (!intakeKeys.length || intakeKeys.some(k => !eligible.has(k) || associated.has(k))) fail()
    for (const k of intakeKeys) { if (associated.has(k)) fail(); associated.add(k) }
    const reading = member(v.reading, ['not-started', 'unavailable', 'observed'] as const), more = bool(v.more)
    const effects = nullable(v.effects, value => array(value, value => {
      const e = fields(value, ['kind', 'effect', 'state', 'receipt', 'resourceUpload'])
      const receipt = nullable(e.receipt, value => {
        const r = fields(value, ['state', 'reason']), state = member(r.state, ['confirmed', 'unknown', 'not-applied'] as const)
        const reason = nullable(r.reason, value => member(value, CONNECTION_DELIVERY_RECEIPT_REASONS))
        if ((state === 'confirmed') !== (reason === null)) fail()
        return { state, reason }
      })
      return { kind: member(e.kind, ['conversation', 'interaction', 'binding-notice', 'query-feedback', 'mote-chat-reply'] as const), effect: member(e.effect, ['upsert', 'withdraw'] as const),
        state: member(e.state, CONNECTION_DELIVERY_STATES), receipt, resourceUpload: nullable(e.resourceUpload, value => member(value, ['pending', 'dispatching', 'unknown', 'confirmed'] as const)) }
    }, moteChatDiagnosisWindowLimit))
    const coverage = nullable(v.coverage, value => {
      const c = fields(value, ['state', 'gaps', 'more', 'originCount']), state = member(c.state, ['complete', 'incomplete'] as const)
      const gaps = array(c.gaps, value => {
        const g = fields(value, ['reason', 'code', 'codeRecorded']), code = nullable(g.code, value => member(value, connectionDiagnosisSourceCodes)), codeRecorded = bool(g.codeRecorded)
        if (code !== null && !codeRecorded) fail()
        return { reason: member(g.reason, CONNECTION_DELIVERY_GAP_REASONS), code, codeRecorded }
      }, moteChatDiagnosisWindowLimit)
      if (state === 'complete' && gaps.length) fail()
      return { state, gaps, more: bool(c.more), originCount: count(c.originCount, 0) }
    })
    let observation, sourceObservation, effectObservation
    try { observation = nullable(v.observation, parseConnectionDeliveryObservation); sourceObservation = nullable(v.sourceObservation, parseConnectionDeliverySourceObservation); effectObservation = nullable(v.effectObservation, parseConnectionDeliveryObservation) } catch { return fail() }
    if (reading !== 'observed' && (observation || sourceObservation || effectObservation || coverage || effects || more) || reading === 'observed' && effects === null) fail()
    return { generationKey: key(v.generationKey), preparedProviderId, intakeKeys, reading, observation, sourceObservation, effectObservation, coverage, effects, more }
  }, moteChatDiagnosisWindowLimit)
  if (new Set(publications.map(row => row.generationKey)).size !== publications.length) fail()
  return { targetKey, limit: moteChatDiagnosisWindowLimit, configuration, readiness,
    service: nullable(p.service, service), adapterService: nullable(p.adapterService, service), connection, incoming, publications, issues,
    ...(unroutedGroupMessages ? { unroutedGroupMessages } : {}) }
}
