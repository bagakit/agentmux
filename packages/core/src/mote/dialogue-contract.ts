import { parseMoteHeartbeatSource, parseMoteHeartbeatReport, parseMoteHeartbeatStatement, type MoteHeartbeatSource, type MoteHeartbeatReport, type MoteHeartbeatStatement } from './heartbeat-report.js'
export * from './heartbeat-report.js'
import { parseMoteMainPeriod, parseMoteMainRolloverDecision, type MoteMainPeriod, type MoteMainRolloverReading } from './main-period.js'
import { dequal } from 'dequal'
import { parseMoteSupervisionObservations, parseMoteSupervisionArrangements, type MoteSupervisionRead, type MoteSupervisionPage } from './supervision.js'
export type { MoteSupervisionRead, MoteSupervisionPage, MoteSupervisionObservation, MoteSupervisionArrangements } from './supervision.js'
import { parseAgentInputSubmit, type AgentInputSubmit } from '../agent-input-submit.js'
import { optionalInputEpoch, validateAgentPromptInputKey, type AgentPromptInputKey } from '../agent-prompt-condition.js'
import { parseAgentInputSubmissionReceipt } from '../agent-input-receipt-codec.js'
import { parsePromptSubmissionRecord } from '../prompt-submission-record.js'
import { safeId } from '../agent-identifiers.js'
import { agentPromptSubmissionOutcome } from '../agent-input-wait.js'
import type { AgentInputSubmissionReceipt } from '../agent-input-wait.js'
import type { AgentPromptSubmissionRecord } from '../types.js'
import { AgentMuxError } from '../errors.js'
import { rpcRecord } from '../rpc-data.js'
import { parseMotePreferencesReadInput, parseMoteQuickDefaults, parseMoteDefaultConversation, sameMotePreferencesTarget, type MotePreferencesTarget } from './preferences.js'
import type { FileReadResource } from '../public-rpc-files.js'
import type { MoteDialogueIdentity, MoteMainSnapshot } from './dialogue.js'
import { normalizeAgentContinuityOperation, recoverablePromptStage, type AgentMuxContinuityOperation } from '../agent-session-recovery/continuity-contract.js'
import { parseMoteMainEntrySource, sameMoteMainEntrySource, unconfirmedMoteMainEntryOperation, type MoteMainEntrySource } from './main-entry-source.js'
export { sameMoteMainEntrySource, unconfirmedMoteMainEntryOperation } from './main-entry-source.js'
import type { AgentMuxRunRef } from '../types.js'
import { moteMainHandoverInputId, moteMainBindingDefaults, validateMoteMainBindingObservation, validateMoteMainBindingReceipt, validateMoteMainFollowUps, type AgentMuxSpatialAgentOpenRecord, type MoteMainBindingObservation, type MoteMainBindingReceipt } from '../spatial-agent-open-contract.js'
import { isMoteHandsonMethod, MOTE_HANDSON_METHODS, parseMoteHandsonParams, parseMoteHandsonResult,
  type MoteHandsonParamsMap, type MoteHandsonResultMap, type MoteHandsonPort } from './handson.js'

export type MoteDialogueLink = {
  sequence: number
  identity: MoteDialogueIdentity
  operationId: string
  associatedAt: number
} & ({ kind: 'main'; roleRevision: string; reference: import('./preferences.js').MoteDefaultConversation;
  /** No inferred message cut: this source is the complete original Session, with original coverage. */
  range: 'whole-session'; period?: MoteMainPeriod; file: { resource: FileReadResource; revision: string } }
  | { kind: 'work'; eventId: string; mainRoleRevision: string; main: { hostId: string; agentSessionId: string };
    origin: { hostId: string; messageId: string; threadId: string; senderSessionId: string; recipientSessionId: string; createdAt: number | null } } | MoteHeartbeatStatement)
export type MoteDialogueCursor = { identity: MoteDialogueIdentity; incarnation: string; selection: string; throughSequence: number; beforeSequence: number }
export type MoteDialogueRead = { target: MotePreferencesTarget; kind?: 'main' | 'work' | 'heartbeat'; eventId?: string; operationId?: string; cursor?: MoteDialogueCursor; limit?: number }
export type MoteDialoguePage = { main: MoteMainSnapshot; links: MoteDialogueLink[]; incarnation: string | null; throughSequence: number;
  next: MoteDialogueCursor | null; coverage: 'linked-sources-only'; sourceStatus: 'read' | 'unconfirmed'; sourceIssue: string | null }
export type MoteDialogueWrite = { target: MotePreferencesTarget; operationId: string; expectedRoleRevision: string;
  source: { kind: 'main' } | { kind: 'work'; messageHostId: string; messageId: string; eventId?: string } }
export type MoteHeartbeatReportRequest = { target: MotePreferencesTarget; operationId: string; source: MoteHeartbeatSource; report: MoteHeartbeatReport }
export type MoteDialogueReceipt = { operationId: string; links: MoteDialogueLink[] }
/** Frozen intake in the original Core input journal; never a current-role registry or another input. */
export type MoteDialogueInputRoute = {
  identity: MoteDialogueIdentity; operationId: string; roleRevision: string
  reference: import('./preferences.js').MoteDefaultConversation
  key: Extract<AgentPromptInputKey, { kind: 'prompt' }>
  runtimeId: string | null; intentDigest: string; admittedAt: number; rollover?:MoteMainRolloverReading
  inputEpoch?: string
  threadAuthor?: string
  /** Original native recovery operation; its actual launch input key remains with that lifecycle owner. */
  recoveryOperationId?: string
}
export type MoteDialogueInputSubmit = { target: MotePreferencesTarget; expectedRoleRevision: string; input: AgentInputSubmit;
  recovery?: { operationId: string; /** Explicit original recovery reconciliation only; ordinary repeats remain reads. */ reconcile?: true } }
export type MoteThreadQuery = Pick<AgentInputSubmit, 'operationId' | 'prompt' | 'focusTask' | 'sourceChannel'>
/** A new human question sent to the persistent Main, before choosing any execution recipient. */
export type MoteThreadInputSubmit = { target: MotePreferencesTarget; thread: MoteThreadQuery
  /** Explicitly continue a previously rejected Thread recovery on the exact original route. */
  retryRecovery?: true
  /** An explicit current-terminal producer may retain its original authority while that exact Run remains current. */
  originalTerminal?: { expectedRoleRevision: string; hostId: string; agentSessionId: string; expectedRun: AgentMuxRunRef } }
export type MoteDialogueInputRead = { target: MotePreferencesTarget; operationId: string; thread?: true }
export type MoteThreadSetup = Pick<MoteMainSetupResult, 'operationId' | 'creation' | 'binding' | 'reference' | 'issue'> & { queryOperationId: string; target: MotePreferencesTarget; identity: MoteDialogueIdentity }
export type MoteDialogueRecoveryRequest = MoteMainEntrySource & { expectedRun: AgentMuxRunRef; operationId: string }
/** A requested receipt, or the same original Session/Run's unresolved operation.
 * A completed attachment under another key cannot establish current liveness. */
export type MoteDialogueRecoveryInspection = { operation: AgentMuxContinuityOperation | null }
export type MoteDialogueInputInspection = { route: MoteDialogueInputRoute | null; record: AgentPromptSubmissionRecord | null; input: AgentInputSubmissionReceipt | null;
  /** Only returned by a Thread inspection when Core can prove recovery never started. */
  retryRecovery?: true
  /** The exact original retained operation, not a reconstructed recovery result or acceptance. */
  recovery?: AgentMuxContinuityOperation | null; rollover?: MoteMainRolloverReading; disposition?: 'rollover-required'
  /** Creation and role binding have their own original receipt, separate from input. */
  setup?: MoteThreadSetup }
/** Exact-condition receipt reference for clients; it grants no controlled waiting or replay contract. */
export type MoteDialogueInputReference = { inputKey: Extract<AgentPromptInputKey,{kind:'prompt'}>; record: AgentPromptSubmissionRecord;
  outcome: 'admitted' | 'terminal-confirmed'; moteObservationId?: string }
/** Follow-ups on one original agent.open admission. This never authorizes creation or recovery. */
export type MoteMainSetupRequest = { target: MotePreferencesTarget; creation: { hostId: string; operationId: string } }
export type MoteMainSetupResult = {
  operationId: string; ownerHostId: string; record: AgentMuxSpatialAgentOpenRecord | null
  /** The original owner inspected an unused key. Omission does not prove absence. */
  admission?: 'absent'
  /** The creation was a Takeover. Its initial task and context stay with the original admission. */
  initialTakeover?: true
  reference: import('./preferences.js').MoteDefaultConversation | null
  creation: 'confirmed' | 'unconfirmed'; source: 'confirmed' | 'not-needed' | 'unconfirmed'
  binding: 'confirmed' | 'refused' | 'unconfirmed'; issue: string | null
  /** Next action for an unfinished initial Takeover binding. */
  bindingNext?: 'advance' | 'inspect' | 'settings'
  /** Original File receipt references; an observed writer role is deliberately separate. */
  bindingReceipt: MoteMainBindingReceipt | null; bindingObserved: MoteMainBindingObservation | null
  deferredInput?: MoteDialogueInputInspection | null; handoverInput?: MoteDialogueInputInspection | null
}
export type MoteDialogueParamsMap = MoteHandsonParamsMap & { 'space.mote.dialogue.heartbeat.report': MoteHeartbeatReportRequest; 'space.mote.dialogue.supervision.read': MoteSupervisionRead; 'space.mote.dialogue.read': MoteDialogueRead; 'space.mote.dialogue.link': MoteDialogueWrite; 'space.mote.dialogue.input.submit': MoteDialogueInputSubmit | MoteThreadInputSubmit; 'space.mote.dialogue.input.inspect': MoteDialogueInputRead;
  'space.mote.dialogue.recovery.ensure': MoteDialogueRecoveryRequest; 'space.mote.dialogue.recovery.inspect': MoteDialogueRecoveryRequest;
  'space.mote.dialogue.setup.inspect': MoteMainSetupRequest; 'space.mote.dialogue.setup.advance': MoteMainSetupRequest }
export type MoteDialogueResultMap = MoteHandsonResultMap & { 'space.mote.dialogue.heartbeat.report': MoteDialogueReceipt; 'space.mote.dialogue.supervision.read': MoteSupervisionPage; 'space.mote.dialogue.read': MoteDialoguePage; 'space.mote.dialogue.link': MoteDialogueReceipt; 'space.mote.dialogue.input.submit': MoteDialogueInputInspection; 'space.mote.dialogue.input.inspect': MoteDialogueInputInspection;
  'space.mote.dialogue.recovery.ensure': MoteDialogueRecoveryInspection; 'space.mote.dialogue.recovery.inspect': MoteDialogueRecoveryInspection;
  'space.mote.dialogue.setup.inspect': MoteMainSetupResult; 'space.mote.dialogue.setup.advance': MoteMainSetupResult }
export type MoteDialogueMethod = keyof MoteDialogueParamsMap
export const MOTE_DIALOGUE_METHODS = { ...MOTE_HANDSON_METHODS, 'space.mote.dialogue.heartbeat.report': 'long', 'space.mote.dialogue.supervision.read': 'short', 'space.mote.dialogue.read': 'short', 'space.mote.dialogue.link': 'long', 'space.mote.dialogue.input.submit': 'long', 'space.mote.dialogue.input.inspect': 'short',
  'space.mote.dialogue.recovery.ensure': 'long', 'space.mote.dialogue.recovery.inspect': 'short', 'space.mote.dialogue.setup.inspect': 'short', 'space.mote.dialogue.setup.advance': 'long' } as const
export function isMoteDialogueMethod(method: unknown): method is MoteDialogueMethod { return typeof method === 'string' && Object.hasOwn(MOTE_DIALOGUE_METHODS, method) }
export type MoteDialogueCallContext = {
  caller?: { hostId: string; agentSessionId: string; run?: AgentMuxRunRef }
  signal?: AbortSignal
  assertCurrent?(): Promise<void>
  /** Original authenticated RPC context retained by Core, including Runtime participant authority. */
  readInput?(hostId: string, key: AgentPromptInputKey): Promise<AgentPromptSubmissionRecord | null>
  readFile?(input: import('../public-rpc-files.js').FileReadParams): Promise<import('../public-rpc-files.js').FileReadResult>
  readNoteHistory?(input: import('../public-rpc-files.js').FileHistoryParams): Promise<import('../public-rpc-files.js').FileHistoryResult>
  readDispatch?(hostId: string, sourceMessageId: string): Promise<import('../agent-handoff.js').DispatchObservation>
  readSchedules?(reference: { hostId: string; agentSessionId: string }, window: import('../public-rpc-schedules.js').ScheduleListWindow): Promise<import('../public-rpc-schedules.js').ScheduleResultMap['schedule.list']>
}
export interface MoteDialoguePort {
  /** Trusted original MOTE owner for logical-main intake; not a wire-supplied snapshot. */
  mainInput?: import('./dialogue.js').MoteMainReader
  handson?: MoteHandsonPort
  heartbeatReport?(input: MoteHeartbeatReportRequest, context: MoteDialogueCallContext): Promise<MoteDialogueReceipt>
  read(input: MoteDialogueRead, context?: MoteDialogueCallContext): Promise<MoteDialoguePage>
  supervision(input: MoteSupervisionRead, context?: MoteDialogueCallContext): Promise<MoteSupervisionPage>
  link(input: MoteDialogueWrite, context?: MoteDialogueCallContext): Promise<MoteDialogueReceipt>
}
const fail = (code: string): never => { throw new AgentMuxError('The exact original Mote dialogue, source or cursor is invalid. Existing work and references are retained.', code) }
function text(value: unknown, code: string): string { if (typeof value !== 'string' || !value.trim() || /[\0\r\n]/u.test(value)) return fail(code); return value }
function count(value: unknown, code: string, min = 0): number { if (!Number.isSafeInteger(value) || Number(value) < min) return fail(code); return value as number }
export function parseMoteDialogueIdentity(value: unknown, code = 'CONTROL_PROTOCOL_ERROR'): MoteDialogueIdentity {
  const p = rpcRecord(value, ['hostId', 'moteId'], code)
  return { hostId: text(p.hostId, code), moteId: text(p.moteId, code) }
}
export function sameMoteDialogue(a: MoteDialogueIdentity, b: MoteDialogueIdentity): boolean { return a.hostId === b.hostId && a.moteId === b.moteId }
export function parseMoteDialogueLink(value: unknown, code: 'CONTROL_PROTOCOL_ERROR' | 'INVALID_CONTROL_REQUEST' = 'CONTROL_PROTOCOL_ERROR'): MoteDialogueLink {
  const p = rpcRecord(value, undefined, code)
  if (p.kind === 'heartbeat') {
    const { sequence, identity, operationId, associatedAt, ...statement } = p
    count(sequence, code, 1); count(associatedAt, code); parseMoteDialogueIdentity(identity, code); text(operationId, code)
    parseMoteHeartbeatStatement(statement, code)
    return p as MoteDialogueLink
  }
  rpcRecord(p, ['sequence','identity','operationId','associatedAt', ...(p.kind === 'main' ? ['kind','roleRevision','reference','range','file','period'] : ['kind','eventId','mainRoleRevision','main','origin'])], code)
  count(p.sequence, code, 1); count(p.associatedAt, code); parseMoteDialogueIdentity(p.identity, code); text(p.operationId, code)
  if (p.kind === 'main') {
    text(p.roleRevision, code); parseMoteDefaultConversation(p.reference, code); if(p.period!==undefined){const period=parseMoteMainPeriod(p.period);if(period.roleRevision!==p.roleRevision||!dequal(period.reference,p.reference))return fail(code)}
    if (p.range !== 'whole-session') return fail(code)
    const file = rpcRecord(p.file, ['resource','revision'], code), resource = rpcRecord(file.resource, ['hostId','workspaceId','workspacePath','zoneId','zonePath','path','logicalDirectory'], code)
    for (const key of ['hostId','workspaceId','workspacePath','zoneId','zonePath','path']) text(resource[key],code)
    if (resource.logicalDirectory !== undefined) text(resource.logicalDirectory,code)
    text(file.revision,code)
  } else if (p.kind === 'work') {
    text(p.eventId,code);text(p.mainRoleRevision,code)
    const main=rpcRecord(p.main,['hostId','agentSessionId'],code)
    text(main.hostId,code);text(main.agentSessionId,code)
    const origin=rpcRecord(p.origin,['hostId','messageId','threadId','senderSessionId','recipientSessionId','createdAt'],code)
    for(const key of ['hostId','messageId','threadId','senderSessionId','recipientSessionId'])text(origin[key],code)
    if(origin.createdAt!==null)count(origin.createdAt,code)
    if(origin.senderSessionId!==main.agentSessionId || origin.hostId!==main.hostId)return fail(code)
  } else return fail(code)
  return p as MoteDialogueLink
}
export function parseMoteDialogueParams<M extends MoteDialogueMethod>(method:M,value:unknown):MoteDialogueParamsMap[M] {
  if (isMoteHandsonMethod(method)) return parseMoteHandsonParams(method, value) as MoteDialogueParamsMap[M]
  if (method === 'space.mote.dialogue.heartbeat.report') {
    const p = rpcRecord(value, ['target', 'operationId', 'source', 'report'])
    parseMotePreferencesReadInput({ kind: 'quick', target: p.target }); text(p.operationId, 'INVALID_CONTROL_REQUEST')
    parseMoteHeartbeatSource(p.source); parseMoteHeartbeatReport(p.report)
    return p as MoteDialogueParamsMap[M]
  }
  if (method === 'space.mote.dialogue.supervision.read') {
    const p = rpcRecord(value, ['target','eventId','operationId','cursor','limit'])
    parseMoteDialogueParams('space.mote.dialogue.read', { ...p, kind: 'work' })
    return p as MoteDialogueParamsMap[M]
  }
  if (method === 'space.mote.dialogue.setup.inspect' || method === 'space.mote.dialogue.setup.advance') {
    const p = rpcRecord(value, ['target','creation'])
    parseMotePreferencesReadInput({kind:'quick', target:p.target})
    const creation = rpcRecord(p.creation, ['hostId','operationId'])
    text(creation.hostId, 'INVALID_CONTROL_REQUEST'); text(creation.operationId, 'INVALID_CONTROL_REQUEST')
    return p as MoteDialogueParamsMap[M]
  }
  if (method === 'space.mote.dialogue.recovery.ensure' || method === 'space.mote.dialogue.recovery.inspect') {
    const p = rpcRecord(value, ['target','expectedRoleRevision','reference','expectedRun','operationId'])
    parseMoteMainEntrySource({ target:p.target, expectedRoleRevision:p.expectedRoleRevision, reference:p.reference })
    text(p.operationId, 'INVALID_CONTROL_REQUEST')
    const run = rpcRecord(p.expectedRun, ['runId'])
    text(run.runId, 'INVALID_CONTROL_REQUEST')
    return p as MoteDialogueParamsMap[M]
  }
  if (method === 'space.mote.dialogue.input.submit' || method === 'space.mote.dialogue.input.inspect') {
    const p = rpcRecord(value, method === 'space.mote.dialogue.input.submit' ? ['target','expectedRoleRevision','input','recovery','thread','originalTerminal','retryRecovery'] : ['target','operationId','thread'])
    const { target } = parseMotePreferencesReadInput({kind:'quick',target:p.target})
    if (method === 'space.mote.dialogue.input.submit') {
      if (Object.hasOwn(p, 'thread')) {
        rpcRecord(p, ['target', 'thread', 'originalTerminal', 'retryRecovery'])
        if (p.retryRecovery !== undefined && p.retryRecovery !== true) return fail('INVALID_CONTROL_REQUEST')
        let originalTerminal: MoteThreadInputSubmit['originalTerminal']
        if (p.originalTerminal !== undefined) {
          const code = 'INVALID_CONTROL_REQUEST'
          const terminal = rpcRecord(p.originalTerminal, ['hostId', 'agentSessionId', 'expectedRun', 'expectedRoleRevision'], code)
          const run = rpcRecord(terminal.expectedRun, ['runId'], code)
          originalTerminal = { hostId: text(terminal.hostId, code), agentSessionId: text(terminal.agentSessionId, code),
            expectedRoleRevision: text(terminal.expectedRoleRevision, code), expectedRun: { runId: text(run.runId, code) } }
        }
        const query = rpcRecord(p.thread, ['operationId', 'prompt', 'focusTask', 'sourceChannel'])
        const { operationId, prompt, focusTask, sourceChannel } = parseAgentInputSubmit({
          ...query, agentSessionId: 'unassigned-main', expectedRun: { runId: 'unassigned-main' },
          admissionIntent: { kind: 'manual-actor' }, execution: 'immediate'
        })
        return { target, ...(p.retryRecovery ? { retryRecovery: true } : {}), ...(originalTerminal ? { originalTerminal } : {}), thread: { operationId, prompt, ...(focusTask ? { focusTask } : {}), ...(sourceChannel ? { sourceChannel } : {}) } } as MoteDialogueParamsMap[M]
      }
      if (p.originalTerminal !== undefined || p.retryRecovery !== undefined) return fail('INVALID_CONTROL_REQUEST')
      text(p.expectedRoleRevision,'INVALID_CONTROL_REQUEST'); const input = parseAgentInputSubmit(p.input)
      if (p.recovery !== undefined) {
        const recovery = rpcRecord(p.recovery,['operationId','reconcile'])
        safeId(text(recovery.operationId,'INVALID_CONTROL_REQUEST'), 'Agent continuity operation id')
        if (recovery.reconcile !== undefined && recovery.reconcile !== true) return fail('INVALID_CONTROL_REQUEST')
        if (input.admissionIntent?.kind !== 'manual-actor' || input.execution !== 'immediate') throw new AgentMuxError(
          'Native recovery accepts an explicit new manual input only. The original native source, turn or exact condition cannot be replaced by a resumed actor; keep that original request.', 'MOTE_MAIN_RECOVERY_INTENT_MISMATCH')
        if (input.inputImages?.length) throw new AgentMuxError('The original native recovery input cannot carry selected images. Keep this original text, capture and image draft; restore the same Session without input before sending the intact draft.', 'AGENT_INPUT_IMAGES_RECOVERY_UNAVAILABLE')
        if (input.preparationRetry || input.allowUncertainTurn) return fail('INVALID_CONTROL_REQUEST')
      }
    }
    else {
      text(p.operationId,'INVALID_CONTROL_REQUEST')
      if (p.thread !== undefined && p.thread !== true) return fail('INVALID_CONTROL_REQUEST')
    }
    return p as MoteDialogueParamsMap[M]
  }
  const code='INVALID_CONTROL_REQUEST',p=rpcRecord(value,method==='space.mote.dialogue.read'?['target','kind','eventId','operationId','cursor','limit']:['target','operationId','expectedRoleRevision','source'],code)
  parseMotePreferencesReadInput({kind:'quick',target:p.target})
  if(method==='space.mote.dialogue.link'){
    text(p.operationId,code);text(p.expectedRoleRevision,code)
    const source=rpcRecord(p.source,undefined,code)
    if(source.kind==='main')rpcRecord(source,['kind'],code)
    else if(source.kind==='work'){
      rpcRecord(source,['kind','messageHostId','messageId','eventId'],code);text(source.messageHostId,code);text(source.messageId,code)
      if(source.eventId!==undefined)text(source.eventId,code)
    }else return fail(code)
  }else{
    if(p.kind!==undefined&&!['main','work','heartbeat'].includes(p.kind as string))return fail(code)
    for(const key of ['eventId','operationId'])if(p[key]!==undefined)text(p[key],code)
    if(p.eventId!==undefined&&p.kind!==undefined&&p.kind!=='work')return fail(code)
    if(p.limit!==undefined&&(count(p.limit,code,1)>100))return fail(code)
    if(p.cursor!==undefined){const c=rpcRecord(p.cursor,['identity','incarnation','selection','throughSequence','beforeSequence'],code);parseMoteDialogueIdentity(c.identity,code);text(c.incarnation,code);text(c.selection,code);count(c.throughSequence,code);count(c.beforeSequence,code,1);if(Number(c.beforeSequence)>Number(c.throughSequence)+1)return fail(code)}
  }
  return p as MoteDialogueParamsMap[M]
}
export function parseMoteDialogueResult<M extends MoteDialogueMethod>(method:M,value:unknown,input:MoteDialogueParamsMap[M]):MoteDialogueResultMap[M]{
  if (isMoteHandsonMethod(method)) return parseMoteHandsonResult(method, value, input as MoteHandsonParamsMap[typeof method]) as MoteDialogueResultMap[M]
  if (method === 'space.mote.dialogue.supervision.read') {
    const { observations, arrangements, ...page } = rpcRecord(value, ['main','links','incarnation','throughSequence','next','coverage','sourceStatus','sourceIssue','observations','arrangements'], 'CONTROL_PROTOCOL_ERROR')
    const result = parseMoteDialogueResult('space.mote.dialogue.read', page, { ...input as MoteSupervisionRead, kind: 'work' })
    return { ...result, observations: parseMoteSupervisionObservations(observations, result.links),
      arrangements: parseMoteSupervisionArrangements(arrangements, result, (input as MoteSupervisionRead).limit) } as MoteDialogueResultMap[M]
  }
  if (method === 'space.mote.dialogue.setup.inspect' || method === 'space.mote.dialogue.setup.advance') {
    const code = 'CONTROL_PROTOCOL_ERROR', p = rpcRecord(value, ['operationId','ownerHostId','record','admission','initialTakeover','reference','creation','source','binding','bindingNext','issue','bindingReceipt','bindingObserved','deferredInput','handoverInput'], code), query = input as MoteMainSetupRequest
    if (p.operationId !== query.creation.operationId || p.ownerHostId !== query.creation.hostId || !['confirmed','unconfirmed'].includes(String(p.creation)) ||
      !['confirmed','not-needed','unconfirmed'].includes(String(p.source)) || !['confirmed','refused','unconfirmed'].includes(String(p.binding)) || p.issue !== null && typeof p.issue !== 'string') return fail(code)
    if (p.admission !== undefined && (method !== 'space.mote.dialogue.setup.inspect' || p.admission !== 'absent' ||
        p.record !== null || p.source !== 'unconfirmed' || p.binding !== 'unconfirmed' || p.issue !== null ||
        p.deferredInput !== undefined || p.handoverInput !== undefined)) return fail(code)
    if (p.initialTakeover !== undefined && (p.initialTakeover !== true || p.record === null)) return fail(code)
    if (p.bindingNext !== undefined && (p.initialTakeover !== true || p.binding === 'confirmed' ||
        !['advance','inspect','settings'].includes(String(p.bindingNext)))) return fail(code)
    if (p.reference !== null) parseMoteDefaultConversation(p.reference,code)
    if (p.record !== null) {
      const raw = rpcRecord(p.record,['requestId','digest','agentSessionId','executorId','address','execution','moteMain','moteMainFollowUps'],code)
      for (const key of ['requestId','digest','agentSessionId','executorId']) text(raw[key],code)
      const address = rpcRecord(raw.address,['spaceId','zoneId','workspaceId','displayWorkspaceId','groupId','tabId','regionId'],code)
      for (const key of ['spaceId','zoneId','workspaceId','displayWorkspaceId','groupId','tabId','regionId']) text(address[key],code)
      const execution = rpcRecord(raw.execution,['hostId','workspacePath','workspaceId','runtimeId','executorRevision'],code)
      for (const key of ['hostId','workspacePath','workspaceId']) text(execution[key],code)
      for (const key of ['runtimeId','executorRevision']) if (execution[key] !== undefined) text(execution[key],code)
      const record = raw as AgentMuxSpatialAgentOpenRecord
      if (record.requestId !== query.creation.operationId) return fail(code)
      validateMoteMainFollowUps(record, p.initialTakeover ? 'takeover' : undefined)
      if (!record?.moteMain || !sameMotePreferencesTarget(record.moteMain.target,query.target) || !dequal(p.reference, {hostId:record.execution.hostId,sessionId:record.agentSessionId,displayWorkspaceId:record.address.displayWorkspaceId,groupId:record.address.groupId,tabId:record.address.tabId,regionId:record.address.regionId}) && p.reference !== null) return fail(code)
      if (p.creation === 'confirmed' && p.reference === null || p.source === 'not-needed' && record?.moteMain?.baseline.defaults.conversation || p.source === 'confirmed' && !record?.moteMain?.baseline.defaults.conversation || p.binding === 'confirmed' && p.bindingObserved === null && !['saved','unchanged'].includes(String((p.bindingReceipt as MoteMainBindingReceipt | null)?.status)) || p.binding === 'refused' && !record?.moteMainFollowUps?.refusedBeforeBinding && (p.bindingReceipt as MoteMainBindingReceipt | null)?.status !== 'refused-before-write') return fail(code)
      if (record && p.bindingReceipt !== null) validateMoteMainBindingReceipt(record,p.bindingReceipt as MoteMainBindingReceipt)
      if (record && p.bindingObserved !== null) validateMoteMainBindingObservation(record,p.bindingObserved as MoteMainBindingObservation)
      for(const field of ['deferredInput','handoverInput'] as const) if(p[field]!==undefined) {
        const operationId=field==='deferredInput'?record.moteMain.deferredInput?.operationId:record.moteMain.handover?moteMainHandoverInputId(record.requestId):undefined
        if(!operationId)return fail(code)
        if(p[field]!==null){const observed=parseMoteDialogueResult('space.mote.dialogue.input.inspect',p[field],{target:query.target,operationId});if(observed.route&&(!dequal(observed.route.reference,p.reference)||observed.route.roleRevision!==moteMainBindingDefaults(record).conversationRevision))return fail(code)}
      }
    } else if (p.reference !== null || p.creation !== 'unconfirmed' || p.bindingReceipt !== null || p.bindingObserved !== null) return fail(code)
    return p as MoteDialogueResultMap[M]
  }
  if (method === 'space.mote.dialogue.recovery.ensure' || method === 'space.mote.dialogue.recovery.inspect') {
    const p = rpcRecord(value, ['operation'], 'CONTROL_PROTOCOL_ERROR'), query = input as MoteDialogueRecoveryRequest
    if (p.operation !== null) {
      const op = normalizeAgentContinuityOperation(p.operation)
      if (op.agentSessionId !== query.reference.sessionId || !dequal(op.previousRun, query.expectedRun) ||
          op.operationId !== query.operationId && (!unconfirmedMoteMainEntryOperation(op) || !sameMoteMainEntrySource(op.moteMainEntry, query)) ||
          op.moteMainEntry && op.operationId === query.operationId && !dequal(op.moteMainEntry, { target:query.target, expectedRoleRevision:query.expectedRoleRevision, reference:query.reference })) return fail('CONTROL_PROTOCOL_ERROR')
    }
    return p as MoteDialogueResultMap[M]
  }
  if (method === 'space.mote.dialogue.input.submit' || method === 'space.mote.dialogue.input.inspect') {
    const code = 'CONTROL_PROTOCOL_ERROR'
    const p = rpcRecord(value, ['route','record','input','recovery','rollover','disposition','setup','retryRecovery'], code)
    const query = input as MoteDialogueInputSubmit | MoteThreadInputSubmit | MoteDialogueInputRead
    const logical = 'thread' in query && query.thread !== undefined
    const operationId = 'input' in query ? query.input.operationId : 'operationId' in query ? query.operationId : query.thread.operationId
    if (p.retryRecovery !== undefined && (p.retryRecovery !== true || method !== 'space.mote.dialogue.input.inspect' ||
        !logical || !p.route ||
        p.record !== null || p.input !== null || p.disposition !== undefined)) return fail(code)
    if (p.setup !== undefined) {
      if (!logical || p.disposition !== undefined || p.recovery !== undefined) return fail(code)
      const setup = rpcRecord(p.setup, ['operationId','queryOperationId','target','identity','creation','binding','reference','issue'], code)
      text(setup.operationId, code)
      const target = parseMotePreferencesReadInput({ kind: 'quick', target: setup.target }).target
      const identity = parseMoteDialogueIdentity(setup.identity, code)
      if (setup.queryOperationId !== operationId || !sameMotePreferencesTarget(target, query.target) ||
          identity.hostId !== query.target.expectedResource.hostId) return fail(code)
      if (!['confirmed','unconfirmed'].includes(String(setup.creation)) ||
          !['confirmed','unconfirmed','refused'].includes(String(setup.binding)) ||
          setup.issue !== null && typeof setup.issue !== 'string') return fail(code)
      if (setup.reference !== null) parseMoteDefaultConversation(setup.reference, code)
      if (setup.binding === 'confirmed' && !setup.reference) return fail(code)
      if (p.retryRecovery && (setup.creation !== 'confirmed' || setup.binding !== 'confirmed')) return fail(code)
    }
    if(p.rollover!==undefined){const r=rpcRecord(p.rollover,['status','decision','issue'],'CONTROL_PROTOCOL_ERROR');if(!['keep-current','not-due','due','unconfirmed'].includes(String(r.status))||r.issue!==null&&typeof r.issue!=='string')return fail('CONTROL_PROTOCOL_ERROR');if(r.status==='due'){const d=parseMoteMainRolloverDecision(r.decision,'CONTROL_PROTOCOL_ERROR'),q=input as MoteDialogueInputSubmit;if(p.disposition!=='rollover-required'||!('input' in q)||d.queryOperationId!==q.input.operationId||d.expectedRoleRevision!==q.expectedRoleRevision||!sameMotePreferencesTarget(d.target,q.target)||!dequal(d.queryInputKey,{kind:'prompt',agentSessionId:q.input.agentSessionId,expectedRun:q.input.expectedRun,submissionId:q.input.operationId}))return fail('CONTROL_PROTOCOL_ERROR')}else if(r.decision!==null)return fail('CONTROL_PROTOCOL_ERROR')}
    if (p.route === null) { if (method !== 'space.mote.dialogue.input.inspect' && p.disposition!=='rollover-required' && p.setup === undefined || p.record !== null || p.input !== null || p.recovery !== undefined) return fail(code) }
    else {
      const route = parseMoteDialogueInputRoute(p.route)
      if (route.operationId !== operationId || route.identity.hostId !== query.target.expectedResource.hostId) return fail(code)
      if (p.setup && (!dequal((p.setup as MoteThreadSetup).reference, route.reference) ||
          !sameMoteDialogue((p.setup as MoteThreadSetup).identity, route.identity))) return fail(code)
      if ('input' in query && (route.roleRevision !== query.expectedRoleRevision || !dequal(route.key, { kind:'prompt',agentSessionId:query.input.agentSessionId,expectedRun:query.input.expectedRun,submissionId:query.input.operationId }))) return fail('CONTROL_PROTOCOL_ERROR')
      if ('input' in query && route.recoveryOperationId !== query.recovery?.operationId) return fail('CONTROL_PROTOCOL_ERROR')
      const recovery = p.recovery == null ? null : normalizeAgentContinuityOperation(p.recovery)
      if (recovery && (!route.recoveryOperationId || recovery.operationId !== route.recoveryOperationId || recovery.agentSessionId !== route.key.agentSessionId ||
        recovery.previousRun.runId !== route.key.expectedRun.runId || recovery.trigger !== 'input' || recovery.launchInput && recovery.launchInput.input.submissionId !== route.operationId)) return fail('CONTROL_PROTOCOL_ERROR')
      if (route.recoveryOperationId ? p.recovery === undefined : p.recovery !== undefined) return fail('CONTROL_PROTOCOL_ERROR')
      if (p.retryRecovery && !route.recoveryOperationId && !route.threadAuthor) return fail(code)
      if (p.retryRecovery && recovery && (!route.recoveryOperationId || !recoverablePromptStage(recovery,
        { key: route.key, recoveryOperationId: route.recoveryOperationId, ...optionalInputEpoch(route.inputEpoch) }))) return fail(code)
      const originalKey = recovery?.launchInput?.key ?? route.key
      const observed = p.input === null ? null : parseAgentInputSubmissionReceipt(p.input)
      if (observed && (!dequal(observed.key,originalKey) || !dequal(observed.admission,p.record))) return fail('CONTROL_PROTOCOL_ERROR')
      if (p.record !== null) {
        const record = parsePromptSubmissionRecord(p.record)
        if (!observed && (record.agentSessionId !== originalKey.agentSessionId || !dequal(record.run,originalKey.expectedRun) || (record.admission?.submissionId ?? record.launch?.input.submissionId) !== route.operationId)) return fail('CONTROL_PROTOCOL_ERROR')
      }
    }
    return p as MoteDialogueResultMap[M]
  }
  const code='CONTROL_PROTOCOL_ERROR',p=rpcRecord(value,method==='space.mote.dialogue.read'?['main','links','incarnation','throughSequence','next','coverage','sourceStatus','sourceIssue']:['operationId','links'],code)
  if(!Array.isArray(p.links))return fail(code)
  const links=p.links.map(link=>parseMoteDialogueLink(link,code))
  if(method==='space.mote.dialogue.link'||method==='space.mote.dialogue.heartbeat.report'){
    if(method==='space.mote.dialogue.heartbeat.report'&&(links.length!==1||links.some(link=>link.kind!=='heartbeat'||!dequal(link.source,(input as MoteHeartbeatReportRequest).source)||!dequal(link.report,(input as MoteHeartbeatReportRequest).report))))return fail(code)
    if(p.operationId!==(input as MoteDialogueWrite).operationId||links.some(link=>link.operationId!==p.operationId))return fail(code)
  }else{
    const query=input as MoteDialogueRead,main=rpcRecord(p.main,['target','identity','status','resource','documentRevision','roleRevision','current','issue','transition'],code)
    if(!sameMotePreferencesTarget(main.target as MotePreferencesTarget,query.target)||!['ready','unconfirmed'].includes(String(main.status)))return fail(code)
    if(main.transition!==undefined)parseMoteQuickDefaults({conversationTransition:main.transition},code)
    const identity=main.identity===null?null:parseMoteDialogueIdentity(main.identity,code)
    if(main.current!==null)parseMoteDefaultConversation(main.current,code)
    for(const key of ['documentRevision','roleRevision','issue'])if(main[key]!==null)text(main[key],code)
    count(p.throughSequence,code);if(p.incarnation!==null)text(p.incarnation,code)
    if(p.coverage!=='linked-sources-only'||links.length>(query.limit??50)||links.some(link=>!identity||!sameMoteDialogue(identity,link.identity)))return fail(code)
    if(p.sourceStatus==='read' ? p.sourceIssue!==null : p.sourceStatus!=='unconfirmed'||typeof p.sourceIssue!=='string'||!p.sourceIssue)return fail(code)
    if(query.cursor&&(p.incarnation!==query.cursor.incarnation||p.throughSequence!==query.cursor.throughSequence))return fail(code)
    let previous=query.cursor?.beforeSequence??Number.MAX_SAFE_INTEGER
    for(const link of links){if(link.sequence>=previous||link.sequence>Number(p.throughSequence)||query.kind&&link.kind!==query.kind||query.eventId&&(link.kind!=='work'||link.eventId!==query.eventId)||query.operationId&&link.operationId!==query.operationId)return fail(code);previous=link.sequence}
    if(p.next!==null){const c=rpcRecord(p.next,['identity','incarnation','selection','throughSequence','beforeSequence'],code);if(!links.length||!identity||!sameMoteDialogue(parseMoteDialogueIdentity(c.identity,code),identity)||c.incarnation!==p.incarnation||c.selection!==moteDialogueSelection(query)||c.throughSequence!==p.throughSequence||c.beforeSequence!==links.at(-1)!.sequence)return fail(code)}
  }
  return p as MoteDialogueResultMap[M]
}

/** Runtime launch can carry a question without creating a waiting-input receipt. */
export function moteThreadLaunchReceipt(result: MoteDialogueInputInspection, operationId: string, prompt: string) {
  const { route, recovery, record } = result
  const launch = recovery?.launchInput
  if (!route || route.operationId !== operationId || !recovery || recovery.kind !== 'resumed' || recovery.trigger !== 'input' ||
      recovery.operationId !== route.recoveryOperationId || recovery.agentSessionId !== route.key.agentSessionId ||
      recovery.previousRun.runId !== route.key.expectedRun.runId || !launch?.key || launch.key.submissionId !== operationId ||
      launch.key.agentSessionId !== route.key.agentSessionId || launch.key.expectedRun.runId !== recovery.newRun?.runId ||
      launch.input.prompt !== prompt || !launch.input.authorHuman || !record ||
      !dequal(record.run, launch.key.expectedRun) || record.agentSessionId !== launch.key.agentSessionId) return undefined
  const outcome = agentPromptSubmissionOutcome(record)
  if (launch.state === 'launch-carried' && outcome === 'launch-carried' && dequal(record.launch, launch)) return launch
  if (record.admission?.submissionId === operationId && (launch.state === 'terminal-confirmed' && outcome === 'terminal-confirmed' ||
      launch.state === 'native-admitted' && outcome === 'admitted')) return launch
  return undefined
}

export function parseMoteDialogueInputRoute(value: unknown): MoteDialogueInputRoute {
  const code = 'CONTROL_PROTOCOL_ERROR', p = rpcRecord(value, ['identity','operationId','roleRevision','reference','key','runtimeId','intentDigest','admittedAt','recoveryOperationId','rollover','inputEpoch','threadAuthor'], code)
  parseMoteDialogueIdentity(p.identity, code); text(p.operationId,code); text(p.roleRevision,code)
  const reference = parseMoteDefaultConversation(p.reference,code), key = validateAgentPromptInputKey(p.key)
  if (key.kind !== 'prompt' || key.agentSessionId !== reference.sessionId || key.submissionId !== p.operationId || typeof p.intentDigest !== 'string' || !/^[a-f0-9]{64}$/u.test(p.intentDigest)) return fail(code)
  if (p.runtimeId !== null) text(p.runtimeId,code)
  optionalInputEpoch(p.inputEpoch)
  if (p.threadAuthor !== undefined && (typeof p.threadAuthor !== 'string' || !/^[a-f0-9]{64}$/u.test(p.threadAuthor))) return fail(code)
  if (p.recoveryOperationId !== undefined) text(p.recoveryOperationId,code)
  if(p.rollover!==undefined){const r=rpcRecord(p.rollover,['status','decision','issue'],code);if(!['keep-current','not-due','unconfirmed'].includes(String(r.status))||r.decision!==null||r.issue!==null&&typeof r.issue!=='string')return fail(code)}
  count(p.admittedAt,code)
  return p as MoteDialogueInputRoute
}
export function moteDialogueInputScope(identity: MoteDialogueIdentity): string { return JSON.stringify([identity.hostId,identity.moteId]) }

export function moteDialogueSelection(query: Pick<MoteDialogueRead,'kind'|'eventId'|'operationId'>): string { return JSON.stringify([query.kind ?? null,query.eventId ?? null,query.operationId ?? null]) }
