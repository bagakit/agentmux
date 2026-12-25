import { parseMotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { parseMoteDialogueIdentity } from '@agentmux/core/mote-dialogue'
import { parseGoalDecisionAction } from '@agentmux/demand/goals'
import { parseMobileAgentCreateIntent, type MobileAgentCreateIntent } from './agent-create-intents'
import { parseMobileAgentResumeIntent, type MobileAgentResumeIntent } from './agent-resume-intents'
import { moteQuickDraftKey, parseMoteQuickDraft, parseMoteQuickDrafts, MoteQuickDraftInvalidError, MoteQuickDraftCapacityError, type MoteQuickDraft, type MoteQuickDraftCommit } from './mote-quick-drafts'
import { parseQuestionReplyAttempt, questionReplyKey } from '@agentmux/client-ui/conversation-question-reply'
import type { MobileQuestionReplyAttempt } from '../conversation/question-replies'
import type { AgentSessionHistoryQuestionAnswer } from '@agentmux/core'
import { parseAgentInputMoteSource } from '@agentmux/core/mote-input-source'
import { sameOriginalInputWait } from '@agentmux/core/input-receipt-projection'
import { parseMobileMoteMainInput } from '../conversation/mote-main-input'
import { randomClientRequestId } from '@agentmux/core/relay-hosted'
import { deviceId as id, addressParts, draftSessionId, interactionCopyPage, isInteractionDraftKey, validAddress } from './device-draft-index'
import { isTextBucket, collectDraftGeneration, confirmDraftPublication, draftPageIndex, hasPreparedDrafts, publishDraftPages, readDraftPage, storedDraftPages, unconfirmedDraftText, type DeviceStorage, type DraftPageIndex, type TextBucket, type TextValue, type PreparedDraft } from './device-draft-pages'
import { DeviceProjectionError, withDeviceStorageLock, DEVICE_WORKFACE_KEY } from './device-storage-lock'
import { hasConversationReference, MAX_DEVICE_RECORD_BYTES as MAX_BYTES, type StartupWorkface } from './startup-workface'
import { parseMobileGoalOperationRecord as parseGoalOperation, type MobileGoalOperationRecord } from './goal-operation-record'
import { validateDeliveryLogId } from '@agentmux/core/delivery-attempt'
import { validateAgentPromptCondition, validateAgentPromptInputBinding, validateAgentPromptInputKey } from '@agentmux/core/prompt-condition'
import { isWorkfaceOrigin } from './workface-origin'
import { deliveryUpdate, sameConversationValue } from './conversation-delivery'
import type { PromptAttempt, ResponseAttempt } from '../conversation/local-drafts'
import { parseMobileFileUpload, type MobileFileUpload } from '../conversation/attachments'
import { parsePresentationRoute, type MobilePresentationRoute } from './presentation-route'
import { mobileGoalDraftKey, parseMobileGoalDraft, parseMobileGoalDrafts, parseMobileGoalDraftConflicts, sameMobileGoalDraftScope,
  MobileGoalDraftInvalidError, type MobileGoalDraft, type MobileGoalDraftCommit, type MobileGoalDraftScope } from './goal-drafts'
import { knowledgeDraftIdentity, mobileKnowledgeDraftKey, parseMobileKnowledgeDraft, parseMobileKnowledgeDrafts, parseMobileKnowledgeDraftConflicts,
  MobileKnowledgeDraftInvalidError, type MobileKnowledgeDraft, type MobileKnowledgeDraftCommit } from './knowledge-drafts'
import { moteFileDraftKey, parseMoteFileDraft, parseMoteFileDrafts, parseMoteFileDraftConflicts,
  MoteFileDraftInvalidError, MoteFileDraftCapacityError, type MoteFileDraft, type MoteFileDraftCommit } from './mote-file-drafts'
import { organizationDraftScopeKey, parseTopicOrganizationDraft, parseTopicOrganizationDrafts, type MobileTopicOrganizationDraft } from './topic-organization-drafts'
import { parseMobileModelIntent, type MobileModelIntent } from './model-intents'
import { mobilePostureIntentKey, parseMobilePostureIntent, type MobilePostureIntent } from './posture-intents'

export { DEVICE_WORKFACE_KEY } from './device-storage-lock'
export { sameConversationValue } from './conversation-delivery'
export type MobilePanel = 'conversation' | 'sessions' | 'terminal'
export type Navigation = { selectedSessionId: string | null; hostUrl: string; panel: MobilePanel }
export type DraftRecord = { version: 1; drafts: Array<[string, string]>;
  /** Exact Mote text addresses in this Device/Host record, independent of late Runtime discovery. */
  moteTextSources?: Array<[string, string]>;
  /** Immutable text pages for unsent attachment messages, separate from the live editor. */
  attachmentDrafts?: Array<[string, string]>;
  attempts: Array<[string, Omit<PromptAttempt, 'message'>]>;
  responses: Array<[string, Omit<ResponseAttempt, 'message' | 'receipt'>]>; questions?: Array<[string, MobileQuestionReplyAttempt]>;
  questionDrafts?: Array<[string, AgentSessionHistoryQuestionAnswer[]]>; conflicts?: ConversationConflict[] }
export const conversationBuckets = ['drafts', 'attempts', 'responses', 'questions', 'questionDrafts', 'moteTextSources', 'attachmentDrafts'] as const
export type ConversationBucket = typeof conversationBuckets[number]
export type ConversationValue = string | Omit<PromptAttempt, 'message'> | Omit<ResponseAttempt, 'message' | 'receipt'> | MobileQuestionReplyAttempt | AgentSessionHistoryQuestionAnswer[]
export type ConversationEdit = { bucket: ConversationBucket; key: string; expected?: ConversationValue | undefined; next?: ConversationValue | undefined
  /** This page is editing its preserved answer copy, even if it now equals the primary draft. */
  answerCopy?: number }
/** Only unsaved draft text can follow an explicit device-record replacement. */
export type UnstoredConversationDraft = { key: string; expected: string | undefined; next: string }
export type ConversationConflict = { bucket: ConversationBucket; key: string; value: ConversationValue }
/** Facts written by this transaction, excluding later optimistic edits. */
export type ConversationCommit = { recordId: string | null; conversation: DraftRecord; unconfirmed?: true }
export type ConversationSave = { failed: Map<string, ConversationEdit>; retry: boolean; baseline: DraftRecord
  answerBranch?: { index(key: string): number | undefined; retain(key: string, index: number): void } }
export function conversationStopNotice(record: DraftRecord): string | null {
  for (const [, attempt] of record.attempts) {
    const control = attempt.mainThread ?? attempt.manualInput
    if (control?.stopIntent && control.stopReceipt && sameOriginalInputWait(control.stopIntent.ref, control.stopReceipt.ref) &&
        control.stopIntent.cancelOperationId !== control.stopReceipt.cancelOperationId) {
      return '停止请求和回执的取消编号不同。两份记录都已保留，请核对原消息的等待状态。'
    }
  }
  return null
}
const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)
// Backups may reorder object fields. Only normalize the validated display route, preserving ordered sources.
function presentationKey(route: MobilePresentationRoute | undefined): string | undefined {
  return JSON.stringify(route, (_key, item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item
    return Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]))
  })
}
export type GoalWorkSelection = { runtimeId: string; deviceHostId: string | null; sessionId: string; goalId: string }
export type MobileGoalOperation = GoalWorkSelection & { operationId: string } & (
  | { kind: 'start'; intervalMs: number; alignmentRevision: number }
  | { kind: 'action'; loopId: string; action: 'pause' | 'resume' | 'stop' | 'check'; expectedRevision: number }
)
export type GoalWorkface = { selection: GoalWorkSelection | null; pending: MobileGoalOperation[] }
export type GoalIntentScope = Pick<GoalWorkSelection, 'runtimeId' | 'deviceHostId'>
type GoalCreationInput = { operationId: string; title: string; description: string; status: 'backlog'; risk: 'low'; confirmation: 'user'; projectId?: string }
export type GoalIntent = GoalIntentScope & { operationId: string; phase: 'sending' | 'unknown' | 'saved' } & (
  | { kind: 'create'; input: GoalCreationInput & { goalId?: string }; goalId?: string }
  | { kind: 'discuss'; goalId: string; mode: 'open' | 'grill' | 'grounding' }
  | { kind: 'answer'; origin: string; namespace?: string; ownerInstanceId?: string; deviceKeyFingerprint: string | null; deviceRecordId?: string; goalId: string; decisionId: string; optionId: string }
  | { kind: 'confirm'; goalId: string; expectedRevision: number }
  | { kind: 'accept'; goalId: string; expectedAlignmentRevision: number; expectedSubmissionId: string; acceptGaps: boolean; finish?: boolean; expectedWorkRound?: number }
)
export type GoalAnswerIntent = Extract<GoalIntent, { kind: 'answer' }>
function sameGoalQuestion(left: GoalAnswerIntent, right: GoalAnswerIntent): boolean {
  return sameMobileGoalDraftScope(left, right) && left.deviceKeyFingerprint === right.deviceKeyFingerprint &&
    left.deviceRecordId === right.deviceRecordId && left.goalId === right.goalId && left.decisionId === right.decisionId
}
export function sameGoalIntentScope(a: GoalIntentScope, b: GoalIntentScope): boolean {
  return a.runtimeId === b.runtimeId && a.deviceHostId === b.deviceHostId
}
function sameGoalIntent(a: GoalIntent, b: GoalIntent): boolean {
  if (!sameGoalIntentScope(a, b) || a.goalId !== b.goalId || a.operationId !== b.operationId) return false
  if (a.kind === 'create' && b.kind === 'create') {
    const keys = Object.keys(a.input) as Array<keyof typeof a.input>
    return keys.length === Object.keys(b.input).length && keys.every(key => a.input[key] === b.input[key])
  }
  if (a.kind === 'discuss' && b.kind === 'discuss') return a.mode === b.mode
  if (a.kind === 'answer' && b.kind === 'answer') return sameGoalQuestion(a, b) && a.namespace === b.namespace &&
    a.ownerInstanceId === b.ownerInstanceId && a.optionId === b.optionId
  if (a.kind === 'confirm' && b.kind === 'confirm') return a.expectedRevision === b.expectedRevision
  return a.kind === 'accept' && b.kind === 'accept' && a.expectedAlignmentRevision === b.expectedAlignmentRevision && a.expectedSubmissionId === b.expectedSubmissionId && a.acceptGaps === b.acceptGaps && a.finish === b.finish && a.expectedWorkRound === b.expectedWorkRound
}
function sameGoalOperation(a: MobileGoalOperation, b: MobileGoalOperation): boolean {
  const keys = Object.keys(a) as Array<keyof MobileGoalOperation>
  return keys.length === Object.keys(b).length && keys.every(key => a[key] === b[key])
}
export type DeviceWorkface = Navigation & { version: 1;
  agentCreates?: MobileAgentCreateIntent[]; agentResumes?: MobileAgentResumeIntent[]; recordId?: string; host: DeviceWorkfaceHost | null; conversation: DraftRecord; presentation?: MobilePresentationRoute; goalWork?: GoalWorkface; goalIntents?: GoalIntent[]; fileUploads?: MobileFileUpload[]; goalDrafts?: MobileGoalDraft[]; goalDraftConflicts?: MobileGoalDraft[]; knowledgeDrafts?: MobileKnowledgeDraft[]; knowledgeDraftConflicts?: MobileKnowledgeDraft[];
  moteFileDrafts?: MoteFileDraft[]; moteFileDraftConflicts?: MoteFileDraft[]; moteQuickDrafts?: MoteQuickDraft[]; moteQuickDraftConflicts?: MoteQuickDraft[]; goalOperationRecords?: MobileGoalOperationRecord[];
  topicOrganizationDrafts?: MobileTopicOrganizationDraft[]; postureIntents?: MobilePostureIntent[]; modelIntents?: MobileModelIntent[] }
type DeviceWorkfaceHost = { origin: string; hostId: string; runtimeId?: string; deviceKeyFingerprint?: string }
function matchesGoalSource({ host, hostUrl }: DeviceWorkface, scope: MobileGoalDraftScope): boolean {
  return (host?.hostId ?? null) === scope.deviceHostId && (host?.origin || hostUrl || globalThis.location?.origin) === scope.origin &&
    (!host?.runtimeId || host.runtimeId === scope.runtimeId)
}
function matchesAnswerDevice(record: DeviceWorkface, intent: GoalAnswerIntent): boolean {
  return intent.deviceKeyFingerprint === (record.host?.deviceKeyFingerprint ?? null) &&
    (intent.deviceKeyFingerprint !== null || intent.deviceRecordId === record.recordId)
}
type StorageGetter = () => DeviceStorage
const defaultStorage: StorageGetter = () => localStorage
/** A backup is its saved record plus a small envelope and, in earlier exports, indentation. */
export const MAX_BACKUP_BYTES = 2 * MAX_BYTES
const MAX_ENTRIES = 256
export class DeviceHostMismatchError extends Error {}
export class DeviceWorkfaceRecordChangedError extends Error {}
export class DeviceConversationCapacityError extends Error {
  constructor(bucket: ConversationBucket) {
    const name = bucket === 'questionDrafts' ? '答案草稿' : bucket === 'questions' || bucket === 'responses' ? '答复记录' : '对话记录'
    super(`这台手机上的${name}已达 ${MAX_ENTRIES} 条。这次修改还没保存，原记录仍保留。请先保留当前页面并复制未保存的内容。`)
  }
}

export function emptyDeviceWorkface(): DeviceWorkface {
  return { version: 1, selectedSessionId: null, hostUrl: '', panel: 'conversation', host: null,
    conversation: { version: 1, drafts: [], attempts: [], responses: [] } }
}
function invalid(): Error { return new Error('这台手机上的工作面记录无法读取，记录和当前阅读保持不变。') }
function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value, key))) throw invalid()
  return value as Record<string, unknown>
}
function parseMobileGoalOperationRecord(value: unknown): MobileGoalOperationRecord {
  const item = value as MobileGoalOperationRecord
  if (item?.method !== 'goal.delete' || !Object.hasOwn(item.request ?? {}, 'expectedOwner')) return parseGoalOperation(value)
  const { expectedOwner, ...request } = item.request
  const original = parseGoalOperation({ ...item, request })
  const { runtimeId, namespace } = record(expectedOwner, ['runtimeId', 'namespace'])
  if (!id(runtimeId) || !id(namespace) || original.runtimeId !== null && original.runtimeId !== runtimeId) throw invalid()
  return { ...original, request: { ...original.request, expectedOwner: { runtimeId, namespace } } }
}
function validateHost(value: unknown): void {
  const keys = ['origin', 'hostId']
  if (Object.hasOwn(value ?? {}, 'runtimeId') || Object.hasOwn(value ?? {}, 'deviceKeyFingerprint')) keys.push('runtimeId', 'deviceKeyFingerprint')
  const host = record(value, keys)
  if (!isWorkfaceOrigin(host.origin) || !id(host.hostId) || keys.length > 2 &&
    (!id(host.runtimeId) || typeof host.deviceKeyFingerprint !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(host.deviceKeyFingerprint))) throw invalid()
}
function phase(value: unknown): value is PromptAttempt['phase'] {
  return value === 'sending' || value === 'unknown' || value === 'rejected' || value === 'confirmed'
}
// Keep historical short keys. Compound keys can exceed a single ID's limit only
// in their own bucket, with the complete original tuple and bounded components.
function conversationAddress(bucket: ConversationBucket, key: unknown, value?: unknown): boolean {
  if (id(key)) return true
  if (isTextBucket(bucket)) return validAddress(bucket, key)
  const address = addressParts(key)
  if (!address) return false
  if (bucket === 'attempts') {
    const attempt = value as PromptAttempt | undefined
    const retained = address.length === 3 && (address[0] === 'retained-prompt' || address[0] === 'refused-prompt')
    const session = retained ? address[1] : draftSessionId(address)
    return id(session) && (!retained || id(address[2]) && (!attempt || attempt.operationId === address[2])) &&
      (!attempt?.manualInput || attempt.manualInput.agentSessionId === session)
  }
  if (bucket === 'responses') return (address.length === 3 || address.length === 4) && address.every(id)
  const scoped = address.length === 4
  const parts = scoped ? addressParts(address[3]) : address
  if (!parts || parts.length !== 5 || !parts.every(id)) return false
  if (scoped && (address[0] !== parts[0] || address[1] !== null && !id(address[1]) ||
      address[2] !== null && !id(address[2]))) return false
  if (bucket === 'questionDrafts' || value === undefined) return true
  const attempt = value as MobileQuestionReplyAttempt
  return Boolean(attempt?.input?.source && questionReplyKey(parts[0]!, attempt.input) === (scoped ? address[3] : key) &&
    (!scoped || address[1] === attempt.runtimeId && address[2] === attempt.hostId))
}
function entries(value: unknown, bucket: ConversationBucket): Array<[string, unknown]> {
  if (!Array.isArray(value) || value.length > MAX_ENTRIES) throw invalid()
  const found = new Set<string>()
  for (const item of value) {
    if (!Array.isArray(item) || item.length !== 2 || !conversationAddress(bucket, item[0], item[1]) || found.has(item[0])) throw invalid()
    found.add(item[0])
  }
  return value
}
function body(value: unknown): value is string { return typeof value === 'string' && new TextEncoder().encode(value).byteLength <= 65536 }
export type AttachmentDraft = {
  sessionId: string; hostId: string; runtimeId: string; runId: string; uploadIds: string[]; body: string
}
export function readAttachmentDraft(value: unknown): AttachmentDraft {
  if (typeof value !== 'string') throw invalid()
  const draft = record(JSON.parse(value), ['sessionId', 'hostId', 'runtimeId', 'runId', 'uploadIds', 'body'])
  const ids = draft.uploadIds
  if (!id(draft.sessionId) || !id(draft.hostId) || !id(draft.runtimeId) || !id(draft.runId) || !body(draft.body) ||
      !Array.isArray(ids) || !ids.length || ids.length > MAX_ENTRIES || !ids.every(id) || new Set(ids).size !== ids.length) throw invalid()
  return draft as AttachmentDraft
}
export function parseDraftRecord(value: unknown): DraftRecord {
  const v = record(value, ['version', 'drafts', 'attempts', 'responses', ...['conflicts', 'questions', 'questionDrafts', 'moteTextSources', 'attachmentDrafts'].filter(key => Object.hasOwn(value ?? {}, key))])
  if (v.version !== 1) throw invalid()
  const drafts = entries(v.drafts, 'drafts'), attempts = entries(v.attempts, 'attempts'), responses = entries(v.responses, 'responses')
  for (const [, draft] of drafts) if (!body(draft)) throw invalid()
  if (v.attachmentDrafts !== undefined) for (const [, draft] of entries(v.attachmentDrafts, 'attachmentDrafts')) readAttachmentDraft(draft)
  if (v.moteTextSources !== undefined) for (const [, source] of entries(v.moteTextSources, 'moteTextSources')) {
    if (!id(source)) throw invalid()
    let key: unknown
    try { key = JSON.parse(source) } catch { throw invalid() }
    if (!Array.isArray(key) || key.length !== 2 || key[0] !== 'mote-main-start' || !id(key[1])) throw invalid()
  }
  for (const [, item] of attempts) {
    const keys = ['operationId', 'runId', 'draft', 'phase']
    if (item && typeof item === 'object' && Object.hasOwn(item, 'request')) keys.push('request')
    if (item && typeof item === 'object' && Object.hasOwn(item, 'logId')) keys.push('logId')
    if (item && typeof item === 'object' && Object.hasOwn(item, 'inputRequested')) keys.push('inputRequested')
    if (item && typeof item === 'object' && Object.hasOwn(item, 'originalRuntimeId')) keys.push('originalRuntimeId')
    if (item && typeof item === 'object' && Object.hasOwn(item, 'originalHostId')) keys.push('originalHostId')
    if (item && typeof item === 'object' && Object.hasOwn(item, 'explicit')) keys.push('explicit')
    if (item && typeof item === 'object' && Object.hasOwn(item, 'manualInput')) keys.push('manualInput')
    if (item && typeof item === 'object' && Object.hasOwn(item, 'moteSource')) keys.push('moteSource')
    if (item && typeof item === 'object' && Object.hasOwn(item, 'agentMuxNote')) keys.push('agentMuxNote')
    if (item && typeof item === 'object' && Object.hasOwn(item, 'mainThread')) keys.push('mainThread')
    if (item && typeof item === 'object' && Object.hasOwn(item, 'threadDraftReleased')) keys.push('threadDraftReleased')
    if (item && typeof item === 'object' && Object.hasOwn(item, 'moteMain')) keys.push('moteMain')
    if (item && typeof item === 'object' && Object.hasOwn(item, 'textSource')) keys.push('textSource')
    if (item && typeof item === 'object' && Object.hasOwn(item, 'admissionIntent')) keys.push('admissionIntent')
    if (item && typeof item === 'object' && Object.hasOwn(item, 'movedToDraft')) keys.push('movedToDraft')
    const attempt = record(item, keys)
    if (!id(attempt.operationId) || !(attempt.runId === null || id(attempt.runId))
      || !body(attempt.draft) || !phase(attempt.phase)) throw invalid()
    if (attempt.logId !== undefined) validateDeliveryLogId(attempt.logId)
    if (attempt.textSource !== undefined) {
      const source = record(attempt.textSource, ['key', 'recordId'])
      if (!validAddress('drafts', source.key) || source.recordId !== null && !id(source.recordId)) throw invalid()
    }
    if (attempt.admissionIntent !== undefined) {
      const intent = record(attempt.admissionIntent, ['kind'])
      if (intent.kind !== 'session-conversation' || attempt.explicit !== true) throw invalid()
    }
    const waitOwner = attempt.mainThread ?? attempt.manualInput
    const waitFields = ['stopIntent', 'stopReceipt'].filter(key => Object.hasOwn(waitOwner ?? {}, key))
    if (attempt.mainThread !== undefined) {
      const thread = record(attempt.mainThread, ['target', 'identity', ...waitFields])
      const target = parseMotePreferencesTarget(thread.target), identity = parseMoteDialogueIdentity(thread.identity)
      if (target.expectedResource.hostId !== identity.hostId || attempt.explicit !== true || attempt.runId !== null ||
          attempt.manualInput !== undefined || attempt.request !== undefined || attempt.moteMain !== undefined ||
          attempt.moteSource !== undefined || attempt.agentMuxNote !== undefined) throw invalid()
    }
    if (attempt.threadDraftReleased !== undefined && (attempt.threadDraftReleased !== true || !attempt.mainThread)) throw invalid()
    if (attempt.moteSource !== undefined) parseAgentInputMoteSource(attempt.moteSource)
    if (attempt.agentMuxNote !== undefined && !body(attempt.agentMuxNote)) throw invalid()
    if (attempt.moteMain !== undefined) {
      const main = parseMobileMoteMainInput(attempt.moteMain)
      if (attempt.agentMuxNote !== undefined || attempt.originalHostId && attempt.originalHostId !== main.reference.hostId) throw invalid()
    }
    if (attempt.inputRequested !== undefined && typeof attempt.inputRequested !== 'boolean') throw invalid()
    if (attempt.explicit !== undefined && typeof attempt.explicit !== 'boolean') throw invalid()
    if (attempt.movedToDraft !== undefined && (attempt.movedToDraft !== true || !attempt.manualInput ||
      attempt.moteMain !== undefined || attempt.moteSource !== undefined || attempt.agentMuxNote !== undefined ||
      attempt.textSource !== undefined || attempt.admissionIntent !== undefined)) throw invalid()
    if (attempt.originalRuntimeId !== undefined && !(attempt.originalRuntimeId === null || id(attempt.originalRuntimeId))) throw invalid()
    if (attempt.originalHostId !== undefined && !(attempt.originalHostId === null || id(attempt.originalHostId))) throw invalid()
    if (attempt.manualInput !== undefined) {
      if (attempt.request !== undefined || attempt.explicit !== true) throw invalid()
      const input = record(attempt.manualInput, ['agentSessionId', 'expectedRun', 'runtimeId', ...waitFields,
        ...Object.hasOwn(attempt.manualInput ?? {}, 'inputEpoch') ? ['inputEpoch'] : []])
      const binding = validateAgentPromptInputBinding({ expectedRun: input.expectedRun, inputEpoch: input.inputEpoch, admissionIntent: { kind: 'manual-actor' } })
      if (!id(input.agentSessionId) || binding.expectedRun.runId !== attempt.runId || !(input.runtimeId === null || id(input.runtimeId))) throw invalid()
      if (attempt.moteMain !== undefined && parseMobileMoteMainInput(attempt.moteMain).reference.sessionId !== input.agentSessionId) throw invalid()
    }
    if (waitOwner !== undefined) {
      const input = waitOwner as Record<string, unknown>
      const checkRef = (value: unknown) => {
        const ref = record(value, ['key', 'waitGeneration']), key = validateAgentPromptInputKey(ref.key)
        if (key.kind !== 'prompt' || key.submissionId !== attempt.operationId ||
            attempt.manualInput && (key.agentSessionId !== input.agentSessionId || key.expectedRun.runId !== attempt.runId) ||
            !Number.isSafeInteger(ref.waitGeneration) || Number(ref.waitGeneration) < 1) throw invalid()
      }
      if (input.stopIntent !== undefined) {
        const stop = record(input.stopIntent, ['ref', 'cancelOperationId']); checkRef(stop.ref)
        if (!id(stop.cancelOperationId)) throw invalid()
      }
      if (input.stopReceipt !== undefined) {
        const stop = record(input.stopReceipt, ['ref', 'cancelOperationId', 'outcome', 'at']); checkRef(stop.ref)
        if (!id(stop.cancelOperationId) || !['stopped-before-dispatch', 'observation-stopped', 'already-settled', 'stale-generation'].includes(String(stop.outcome)) ||
            !Number.isSafeInteger(stop.at) || Number(stop.at) < 0) throw invalid()
      }
    }
    if (attempt.request !== undefined) {
      const r = record(attempt.request, ['condition', 'execution', 'explicit', 'runtimeId'])
      const c = record(r.condition, ['expectedRun', 'afterSubmissionId', ...Object.hasOwn(r.condition ?? {}, 'inputEpoch') ? ['inputEpoch'] : []])
      record(c.expectedRun, ['runId'])
      const condition = validateAgentPromptCondition(c)
      if (!id(condition.expectedRun.runId) || condition.expectedRun.runId !== attempt.runId ||
          !(condition.afterSubmissionId === null || id(condition.afterSubmissionId)) ||
          !['default', 'immediate'].includes(r.execution as string) || typeof r.explicit !== 'boolean' ||
          !(r.runtimeId === null || id(r.runtimeId))) throw invalid()
    }
  }
  for (const [key, item] of responses) {
    const attempt = record(item, ['phase', ...Object.hasOwn(item ?? {}, 'original') ? ['original'] : []])
    if (!phase(attempt.phase) || !id(key) && attempt.original === undefined) throw invalid()
    if (attempt.original !== undefined) {
      const original = record(attempt.original, ['input', 'hostId', 'runtimeId'])
      const input = record(original.input, ['agentSessionId', 'expectedRun', 'operationId', 'expectedRequest', 'response',
        ...Object.hasOwn(original.input ?? {}, 'moteSource') ? ['moteSource'] : []])
      if (input.moteSource !== undefined) parseAgentInputMoteSource(input.moteSource)
      const run = record(input.expectedRun, ['runId'])
      // Storage validates the read reference, not Provider semantics or current permission.
      const request = input.expectedRequest as { id?: unknown; agentSessionId?: unknown; kind?: unknown }
      const response = input.response as { requestId?: unknown; kind?: unknown }
      if (!id(original.hostId) || !(original.runtimeId === null || id(original.runtimeId)) || !id(input.agentSessionId) ||
          !id(input.operationId) || !id(run.runId) || !request || !id(request.id) || request.agentSessionId !== input.agentSessionId ||
          !['question', 'permission'].includes(String(request.kind)) || !response || response.kind !== request.kind || response.requestId !== request.id ||
          (key !== JSON.stringify([input.agentSessionId, run.runId, request.id]) &&
            key !== JSON.stringify([input.agentSessionId, run.runId, request.id, input.operationId])) || !body(JSON.stringify(input))) throw invalid()
    }
  }
  if (v.questions !== undefined) for (const [, item] of entries(v.questions, 'questions')) {
    const attempt = parseQuestionReplyAttempt(item), scope = item as MobileQuestionReplyAttempt
    if (attempt.input.moteSource !== undefined) parseAgentInputMoteSource(attempt.input.moteSource)
    if (!(scope.runtimeId === null || id(scope.runtimeId)) || !id(scope.hostId) || !attempt.input.answers.length) throw invalid()
  }
  if (v.questionDrafts !== undefined) for (const [, item] of entries(v.questionDrafts, 'questionDrafts')) {
    if (!Array.isArray(item) || item.length > MAX_ENTRIES) throw invalid()
    const ids = new Set<string>()
    for (const answer of item) {
      const draft = record(answer, ['questionId', 'answer'])
      if (!id(draft.questionId) || !body(draft.answer) || ids.has(draft.questionId)) throw invalid()
      ids.add(draft.questionId)
    }
  }
  if (v.conflicts !== undefined) {
    if (!Array.isArray(v.conflicts)) throw invalid()
    for (const item of v.conflicts) {
      const c = record(item, ['bucket', 'key', 'value'])
      if (!conversationBuckets.some(bucket => bucket === c.bucket)) throw invalid()
      parseDraftRecord({ version: 1, drafts: [], attempts: [], responses: [], [String(c.bucket)]: [[c.key, c.value]] })
    }
  }
  return structuredClone(value) as DraftRecord
}
export function parseDeviceWorkface(value: unknown): DeviceWorkface {
  const keys = ['version', 'selectedSessionId', 'hostUrl', 'panel', 'host', 'conversation']
  if (value && typeof value === 'object' && Object.hasOwn(value, 'goalWork')) keys.push('goalWork')
  if (value && typeof value === 'object' && Object.hasOwn(value, 'goalIntents')) keys.push('goalIntents')
  if (value && typeof value === 'object' && Object.hasOwn(value, 'goalOperationRecords')) keys.push('goalOperationRecords')
  if (value && typeof value === 'object' && Object.hasOwn(value, 'fileUploads')) keys.push('fileUploads')
  if (value && typeof value === 'object' && Object.hasOwn(value, 'presentation')) keys.push('presentation')
  if (value && typeof value === 'object' && Object.hasOwn(value, 'recordId')) keys.push('recordId')
  if (value && typeof value === 'object' && Object.hasOwn(value, 'goalDrafts')) keys.push('goalDrafts')
  if (value && typeof value === 'object' && Object.hasOwn(value, 'goalDraftConflicts')) keys.push('goalDraftConflicts')
  if (value && typeof value === 'object' && Object.hasOwn(value, 'knowledgeDrafts')) keys.push('knowledgeDrafts')
  if (value && typeof value === 'object' && Object.hasOwn(value, 'knowledgeDraftConflicts')) keys.push('knowledgeDraftConflicts')
  if (value && typeof value === 'object' && Object.hasOwn(value, 'topicOrganizationDrafts')) keys.push('topicOrganizationDrafts')
  if (value && typeof value === 'object' && Object.hasOwn(value, 'moteFileDrafts')) keys.push('moteFileDrafts')
  if (value && typeof value === 'object' && Object.hasOwn(value, 'moteFileDraftConflicts')) keys.push('moteFileDraftConflicts')
  if (value && typeof value === 'object' && Object.hasOwn(value, 'moteQuickDrafts')) keys.push('moteQuickDrafts')
  if (value && typeof value === 'object' && Object.hasOwn(value, 'moteQuickDraftConflicts')) keys.push('moteQuickDraftConflicts')
  if (value && typeof value === 'object' && Object.hasOwn(value, 'agentResumes')) keys.push('agentResumes')
  if (value && typeof value === 'object' && Object.hasOwn(value, 'agentCreates')) keys.push('agentCreates')
  if (value && typeof value === 'object' && Object.hasOwn(value, 'postureIntents')) keys.push('postureIntents')
  if (value && typeof value === 'object' && Object.hasOwn(value, 'modelIntents')) keys.push('modelIntents')
  const v = record(value, keys)
  if (v.modelIntents !== undefined) {
    if (!Array.isArray(v.modelIntents) || v.modelIntents.length > MAX_ENTRIES) throw invalid()
    const targets = new Set<string>(), operations = new Set<string>()
    for (const raw of v.modelIntents) {
      const { runtimeId, request } = parseMobileModelIntent(raw)
      const key = JSON.stringify([runtimeId, request.target.agentSessionId])
      if (targets.has(key) || operations.has(request.operationId)) throw invalid()
      targets.add(key)
      operations.add(request.operationId)
    }
  }
  if (v.postureIntents !== undefined) {
    if (!Array.isArray(v.postureIntents)) throw invalid()
    const requests = new Set<string>()
    for (const raw of v.postureIntents) {
      const intent = parseMobilePostureIntent(raw)
      // Older documents can hold requests for the same mode with distinct captured declarations.
      const key = JSON.stringify([mobilePostureIntentKey(intent), intent.request.expectedControlDigest])
      if (requests.has(key)) throw invalid()
      requests.add(key)
    }
  }
  if (v.agentCreates !== undefined) {
    if (!Array.isArray(v.agentCreates) || v.agentCreates.length > MAX_ENTRIES) throw invalid()
    const operations = new Set<string>()
    for (const raw of v.agentCreates) { const intent = parseMobileAgentCreateIntent(raw); if (operations.has(intent.input.operationId)) throw invalid(); operations.add(intent.input.operationId) }
  }
  if (v.agentResumes !== undefined) {
    if (!Array.isArray(v.agentResumes) || v.agentResumes.length > MAX_ENTRIES) throw invalid()
    const operations = new Set<string>()
    for (const raw of v.agentResumes) { const intent = parseMobileAgentResumeIntent(raw); if (operations.has(intent.input.operationId)) throw invalid(); operations.add(intent.input.operationId) }
  }
  if (v.recordId !== undefined && !id(v.recordId)) throw invalid()
  if (v.version !== 1 || !(v.selectedSessionId === null || id(v.selectedSessionId))
    || !(v.hostUrl === '' || isWorkfaceOrigin(v.hostUrl))
    || !(v.panel === 'conversation' || v.panel === 'sessions' || v.panel === 'terminal')) throw invalid()
  if (v.host !== null) validateHost(v.host)
  parseDraftRecord(v.conversation)
  if (v.goalDrafts !== undefined) parseMobileGoalDrafts(v.goalDrafts)
  if (v.goalDraftConflicts !== undefined) parseMobileGoalDraftConflicts(v.goalDraftConflicts)
  if (v.knowledgeDrafts !== undefined) parseMobileKnowledgeDrafts(v.knowledgeDrafts)
  if (v.knowledgeDraftConflicts !== undefined) parseMobileKnowledgeDraftConflicts(v.knowledgeDraftConflicts)
  if (v.topicOrganizationDrafts !== undefined) parseTopicOrganizationDrafts(v.topicOrganizationDrafts)
  if (v.moteFileDrafts !== undefined) parseMoteFileDrafts(v.moteFileDrafts)
  if (v.moteFileDraftConflicts !== undefined) parseMoteFileDraftConflicts(v.moteFileDraftConflicts)
  if (v.moteQuickDrafts !== undefined) parseMoteQuickDrafts(v.moteQuickDrafts)
  if (v.moteQuickDraftConflicts !== undefined) parseMoteQuickDrafts(v.moteQuickDraftConflicts, true)
  if (Object.hasOwn(v, 'presentation')) parsePresentationRoute(v.presentation)
  if (v.fileUploads !== undefined) {
    if (!Array.isArray(v.fileUploads) || v.fileUploads.length > MAX_ENTRIES) throw invalid()
    const found = new Set<string>()
    for (const upload of v.fileUploads) {
      const parsed = parseMobileFileUpload(upload)
      if (found.has(parsed.identity.operationId)) throw invalid()
      found.add(parsed.identity.operationId)
    }
  }
  if (Object.hasOwn(v, 'goalWork')) parseGoalWorkface(v.goalWork)
  if (Object.hasOwn(v, 'goalIntents')) {
    if (!Array.isArray(v.goalIntents)) throw invalid()
    const found = new Set<string>()
    for (const intent of v.goalIntents) {
      parseGoalIntent(intent)
      if (found.has(intent.operationId)) throw invalid()
      found.add(intent.operationId)
    }
  }
  if (v.goalOperationRecords !== undefined) {
    if (!Array.isArray(v.goalOperationRecords) || v.goalOperationRecords.length > MAX_ENTRIES) throw invalid()
    const found = new Set<string>()
    for (const item of v.goalOperationRecords) {
      const parsed = parseMobileGoalOperationRecord(item)
      if (found.has(parsed.request.operationId)) throw invalid()
      found.add(parsed.request.operationId)
    }
  }
  return structuredClone(value) as DeviceWorkface
}

function parseGoalIntent(value: unknown): GoalIntent {
  const kind = (value as GoalIntent)?.kind
  const goalKey = kind !== 'create' || Object.hasOwn(value ?? {}, 'goalId') ? ['goalId'] : []
  const fields = kind === 'create' ? ['input'] : kind === 'discuss' ? ['mode'] : kind === 'confirm' ? ['expectedRevision']
    : kind === 'answer' ? ['origin', 'deviceKeyFingerprint', 'decisionId', 'optionId', ...['deviceRecordId', 'namespace', 'ownerInstanceId'].filter(key => Object.hasOwn(value ?? {}, key))]
    : ['expectedAlignmentRevision', 'expectedSubmissionId', 'acceptGaps', ...(Object.hasOwn(value ?? {}, 'finish') ? ['finish'] : []), ...(Object.hasOwn(value ?? {}, 'expectedWorkRound') ? ['expectedWorkRound'] : [])]
  const intent = record(value, ['runtimeId', 'deviceHostId', ...goalKey, 'operationId', 'phase', 'kind', ...fields])
  if (!id(intent.runtimeId) || !(intent.deviceHostId === null || id(intent.deviceHostId)) || goalKey.length && !id(intent.goalId) ||
    !id(intent.operationId) || !['sending', 'unknown', 'saved'].includes(String(intent.phase))) throw invalid()
  if (kind === 'create') {
    // Previously frozen device requests may carry the old caller ID. Read them by operation.
    const input = record(intent.input, [...goalKey, 'operationId', 'title', 'description', 'status', 'risk', 'confirmation', ...(Object.hasOwn(intent.input ?? {}, 'projectId') ? ['projectId'] : [])])
    if (input.goalId !== intent.goalId || input.operationId !== intent.operationId || !body(input.title) || !input.title || !body(input.description) || input.status !== 'backlog' || input.risk !== 'low' || input.confirmation !== 'user' || input.projectId !== undefined && (typeof input.projectId !== 'string' || !input.projectId)) throw invalid()
  } else if (kind === 'discuss') {
    if ((intent.mode !== 'open' && intent.mode !== 'grill' && intent.mode !== 'grounding') || intent.phase === 'saved') throw invalid()
  } else if (kind === 'answer') {
    if (!isWorkfaceOrigin(intent.origin) || intent.phase !== 'sending' && intent.phase !== 'unknown' ||
      intent.namespace !== undefined && (!id(intent.namespace) || intent.ownerInstanceId !== undefined) ||
      intent.ownerInstanceId !== undefined && !id(intent.ownerInstanceId) ||
      intent.deviceRecordId !== undefined && (!id(intent.deviceRecordId) || intent.deviceKeyFingerprint !== null) ||
      intent.deviceKeyFingerprint !== null && (typeof intent.deviceKeyFingerprint !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(intent.deviceKeyFingerprint))) throw invalid()
    parseGoalDecisionAction({ kind, decisionId: intent.decisionId, optionId: intent.optionId })
  } else if (kind === 'confirm') {
    if (!Number.isSafeInteger(intent.expectedRevision) || Number(intent.expectedRevision) < 1 || intent.phase === 'saved') throw invalid()
  } else if (kind !== 'accept' || !Number.isSafeInteger(intent.expectedAlignmentRevision) || Number(intent.expectedAlignmentRevision) < 1 ||
    !id(intent.expectedSubmissionId) || typeof intent.acceptGaps !== 'boolean' || intent.finish !== undefined && typeof intent.finish !== 'boolean' ||
    intent.expectedWorkRound !== undefined && (!Number.isSafeInteger(intent.expectedWorkRound) || Number(intent.expectedWorkRound) < 0 || intent.finish !== true) ||
    intent.phase === 'saved') throw invalid()
  return structuredClone(value) as GoalIntent
}

function selection(value: unknown): GoalWorkSelection {
  const v = record(value, ['runtimeId', 'deviceHostId', 'sessionId', 'goalId'])
  if (!id(v.runtimeId) || !(v.deviceHostId === null || id(v.deviceHostId)) || !id(v.sessionId) || !id(v.goalId)) throw invalid()
  return structuredClone(value) as GoalWorkSelection
}
export function parseGoalWorkface(value: unknown): GoalWorkface {
  const v = record(value, ['selection', 'pending'])
  if (v.selection !== null) selection(v.selection)
  if (!Array.isArray(v.pending) || v.pending.length > MAX_ENTRIES) throw invalid()
  const found = new Set<string>()
  for (const item of v.pending) {
    const keys = ['runtimeId', 'deviceHostId', 'sessionId', 'goalId', 'operationId', 'kind']
    const op = record(item, [...keys, ...(item?.kind === 'start' ? ['intervalMs', 'alignmentRevision'] : ['loopId', 'action', 'expectedRevision'])])
    selection({ runtimeId: op.runtimeId, deviceHostId: op.deviceHostId, sessionId: op.sessionId, goalId: op.goalId })
    if (!id(op.operationId) || found.has(op.operationId)) throw invalid()
    found.add(op.operationId)
    if (op.kind === 'start') {
      if (!Number.isSafeInteger(op.intervalMs) || Number(op.intervalMs) < 60000 || !Number.isSafeInteger(op.alignmentRevision) || Number(op.alignmentRevision) < 1) throw invalid()
    } else if (op.kind !== 'action' || !id(op.loopId) || !['pause', 'resume', 'stop', 'check'].includes(String(op.action))
      || !Number.isSafeInteger(op.expectedRevision) || Number(op.expectedRevision) < 1) throw invalid()
  }
  return structuredClone(value) as GoalWorkface
}

/** One device record owns navigation, drafts and intent guards. All writers
 * serialize read/merge/set across pages; readers never own whole-record replacement. */
export class DeviceWorkfaceStore {
  private recordReplacementListeners = new Map<() => void, (() => UnstoredConversationDraft[]) | undefined>()
  private recordReplacementVersion = 0
  recordReplacementRevision = (): number => this.recordReplacementVersion
  /** Only an explicit replacement in this page can adopt a new draft owner. External record
   * changes retain the old page's unsaved data and its original record-change/export path. */
  subscribeRecordReplacement = (listener: () => void, unstoredDrafts?: () => UnstoredConversationDraft[]): (() => void) => {
    this.recordReplacementListeners.set(listener, unstoredDrafts)
    return () => this.recordReplacementListeners.delete(listener)
  }
  private goalIntentFlights = new Map<string, string | null>()
  private goalIntentListeners = new Set<() => void>()
  private goalIntentVersion = 0
  subscribeGoalIntents = (listener: () => void): (() => void) => { this.goalIntentListeners.add(listener); return () => this.goalIntentListeners.delete(listener) }
  goalIntentRevision = (): number => this.goalIntentVersion
  private notifyGoalIntents(): void { this.goalIntentVersion += 1; for (const listener of this.goalIntentListeners) listener() }
  goalIntentRunning(operationId: string): boolean { return this.goalIntentFlights.has(operationId) && this.goalIntentFlights.get(operationId) === this.recordIdentity() }
  private value = emptyDeviceWorkface()
  private readonly conversationSources = new WeakMap<DraftRecord, DraftRecord>()
  private readonly encodedRows = new WeakMap<object, string>()
  private durable: { raw: string | null; record: DeviceWorkface; base: DeviceWorkface; index?: DraftPageIndex } | undefined
  private lockedRaw: string | undefined
  private preparing: PreparedDraft | undefined
  private lastRaw: string | null | undefined
  private issue: string | null = null
  private readUnavailable = false
  private temporary = false
  private writeUnavailable: false | 'commit' | 'publication' = false
  recordIdentity(): string | null { this.refresh(); return this.value.recordId ?? null }
  /** Identity reads do not copy unrelated drafts, attachments or retained operations. */
  snapshotIdentity(): { recordId: string | null; host: DeviceWorkface['host']; hostUrl: string } {
    this.refresh(); return { recordId: this.value.recordId ?? null, host: this.value.host ? { ...this.value.host } : null, hostUrl: this.value.hostUrl }
  }
  canRetrySave(): boolean { return this.issue === null || !!this.writeUnavailable || this.readUnavailable && this.lastRaw !== undefined }
  constructor(private readonly storage: () => DeviceStorage, startup?: StartupWorkface) {
    this.refresh(startup)
    if (this.readUnavailable) return
    try {
      const target = storage()
      if (typeof Storage !== 'undefined' && target instanceof Storage && hasPreparedDrafts(target)) {
        this.tail = withDeviceStorageLock(committed => {
          if (committed === undefined) return
          const index = draftPageIndex(JSON.parse(committed))
          if (target.getItem(DEVICE_WORKFACE_KEY) !== committed) {
            target.setItem(DEVICE_WORKFACE_KEY, committed)
            this.refresh()
            if (!this.temporary && ![...this.recordReplacementListeners.values()].some(read => read?.().length)) {
              this.recordReplacementVersion++
              for (const listener of this.recordReplacementListeners.keys()) listener()
            }
            this.notifyGoalIntents()
          }
          if (index) confirmDraftPublication(target, index.publication)
        }).catch(() => { this.issue ??= '上次设备保存尚未完整读回。原工作面和待确认草稿保留，可重试读取或导出备份。' })
      }
    } catch { /* refresh retains the already readable device when optional recovery storage is unavailable. */ }
  }
  private readRecord(raw: string | null, startup?: StartupWorkface): DeviceWorkface {
    if (this.durable?.raw === raw) return this.durable.record
    if (raw !== null && new TextEncoder().encode(raw).byteLength > MAX_BYTES) throw invalid()
    // The startup hint may predate another tab's edit. Always reread storage
    // and reuse JSON decoding only for identical bytes, before all validation.
    const decode = (bytes: string): unknown => startup ? startup.decode(bytes) : JSON.parse(bytes)
    const parsed: unknown = raw === null ? null : decode(raw)
    const index = draftPageIndex(parsed)
    if (!index) {
      const record = raw === null ? emptyDeviceWorkface() : parseDeviceWorkface(parsed)
      this.durable = { raw, record, base: record }
      return record
    }
    const storage = this.storage()
    const sameBase = this.durable?.index?.base === index.base
    const base = sameBase ? this.durable!.base : parseDeviceWorkface(decode(readDraftPage(storage, index.base)))
    const adjacent = sameBase && this.durable!.index!.publication === index.parent
    let conversation = adjacent ? this.durable!.record.conversation : base.conversation
    for (const [bucket, key, token] of adjacent ? index.changes : storedDraftPages(storage, index)) {
      const copy = bucket === 'drafts' && interactionCopyPage(key)
      if (copy) {
        const slot = base.conversation.conflicts?.[copy.index]
        const value: unknown = token === null ? slot?.value : JSON.parse(readDraftPage(storage, token))
        if (slot?.bucket !== bucket || slot.key !== copy.key || !body(value)) throw invalid()
        const conflicts = conversation.conflicts!.slice()
        conflicts[copy.index] = { ...slot, value }
        conversation = { ...conversation, conflicts }
        continue
      }
      const value: unknown = token === null ? base.conversation[bucket]?.find(([id]) => id === key)?.[1] : JSON.parse(readDraftPage(storage, token))
      if (value != null && typeof value !== 'string') throw invalid()
      conversation = this.setText(conversation, bucket, key, value ?? undefined)
    }
    if (index.bytes > MAX_BYTES) throw invalid()
    const record = { ...base, conversation }
    if (!adjacent) {
      index.bytes = new TextEncoder().encode(this.encodeRecord(record)).byteLength
      if (index.bytes > MAX_BYTES) throw invalid()
    }
    this.durable = { raw, record, base, index }
    return record
  }

  private setText(conversation: DraftRecord, bucket: TextBucket, key: string, value: string | undefined): DraftRecord {
    if (!validAddress(bucket, key)) throw invalid()
    if (value !== undefined) parseDraftRecord({ version: 1, drafts: [], attempts: [], responses: [], [bucket]: [[key, value]] })
    const previous = conversation[bucket] ?? [], at = previous.findIndex(([id]) => id === key)
    if (at < 0 && value === undefined || at >= 0 && previous[at]![1] === value) return conversation
    const rows = previous.slice()
    if (value === undefined) rows.splice(at, 1)
    else if (at < 0) rows.push([key, value])
    else rows[at] = [key, value]
    if (!rows.length && bucket !== 'drafts') {
      const { [bucket]: _removed, ...rest } = conversation
      return rest
    }
    if (rows.length > MAX_ENTRIES) throw new DeviceConversationCapacityError(bucket)
    return { ...conversation, [bucket]: rows }
  }
  private refresh(startup?: StartupWorkface): void {
    let raw: string | null
    try {
      raw = this.lockedRaw ?? this.storage().getItem(DEVICE_WORKFACE_KEY)
    } catch {
      if (!this.issue) {
        this.readUnavailable = true
        this.issue = '暂时读不到这台手机上的工作面记录，已存的记录尚未覆盖。请恢复设备存储后重试读取。'
      }
      return
    }
    if (this.readUnavailable) {
      this.readUnavailable = false
      if (!this.writeUnavailable) this.issue = null
    }
    try {
      if (raw === this.lastRaw) return
      this.lastRaw = raw
      if (this.temporary && this.pending.length > 0 && this.issue === null) {
        // Pending writes are normal concurrency, not a failed temporary record.
        const latest = this.readRecord(raw)
        this.value = this.projectPending(latest)
        return
      }
      if (this.temporary) {
        this.issue = '设备存储已恢复，或记录已在别处更新。当前仍是临时工作面，没有覆盖已存的记录。请先导出需要的内容，再选择采用当前工作面或导入备份。'
        return
      }
      this.value = this.readRecord(raw, startup)
      if (!this.writeUnavailable) this.issue = null
    } catch {
      // A retained index can become readable again when the original page returns.
      this.lastRaw = undefined
      this.issue = '暂时读不到这台手机上的工作面记录，已存的记录尚未覆盖。请恢复设备存储，或导入已保存的工作面。'
    }
  }
  snapshotIssue(): string | null { this.refresh(); return this.issue }
  snapshot(): { record: DeviceWorkface; issue: string | null } {
    this.refresh()
    const source = this.recoverUnconfirmed(this.value), record = structuredClone(source)
    this.conversationSources.set(record.conversation, source.conversation)
    return { record, issue: this.issue }
  }
  /** A prefetch hint only. The original navigation is still read at mount. */
  hasConversationWorkface(): boolean {
    this.refresh()
    return hasConversationReference(this.value)
  }
  snapshotAgentCreates(runtimeId: string | undefined): { deviceHostId: string | null; intents: MobileAgentCreateIntent[] } {
    this.refresh()
    const deviceHostId = this.value.host?.hostId ?? null
    const intents = (this.value.agentCreates ?? []).filter(item => item.runtimeId === runtimeId && item.deviceHostId === deviceHostId)
    return { deviceHostId, intents: structuredClone(intents) }
  }
  snapshotNavigation(): { workface: Navigation; presentation?: MobilePresentationRoute; issue: string | null } {
    this.refresh()
    return { workface: { selectedSessionId: this.value.selectedSessionId, hostUrl: this.value.hostUrl, panel: this.value.panel },
      ...(this.value.presentation ? { presentation: structuredClone(this.value.presentation) } : {}), issue: this.issue }
  }
  snapshotUploads(): { uploads: MobileFileUpload[]; recordId: string | null; issue: string | null } {
    this.refresh()
    return { uploads: structuredClone(this.value.fileUploads ?? []), recordId: this.value.recordId ?? null, issue: this.issue }
  }
  snapshotKnowledgeDrafts(topicId: string, entryId: string): { drafts: MobileKnowledgeDraft[]; recordId: string | null } {
    this.refresh()
    const drafts = (this.value.knowledgeDrafts ?? []).filter(item => item.topicId === topicId && item.entryId === entryId)
    return { drafts: structuredClone(drafts), recordId: this.value.recordId ?? null }
  }
  snapshotKnowledgeDraftConflicts(target: Pick<MobileKnowledgeDraft, 'topicId' | 'entryId' | 'scope' | 'expectedResource'>, recordId: string | null): MobileKnowledgeDraft[] {
    this.refresh()
    if ((this.value.recordId ?? null) !== recordId) return []
    const key = mobileKnowledgeDraftKey(target.topicId, target.entryId, target.scope, target.expectedResource)
    return structuredClone((this.value.knowledgeDraftConflicts ?? []).filter(item =>
      item.topicId === target.topicId && item.entryId === target.entryId && knowledgeDraftIdentity(item) === key))
  }
  private tail: Promise<unknown> = Promise.resolve()
  private pending: Array<(value: DeviceWorkface) => DeviceWorkface> = []
  private writeRevision = 0
  private reloadWait?: { tail: Promise<unknown>; listeners: Set<(error: unknown, failed: boolean) => void> }
  private waitForWrites(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(new DOMException('已停止等待设备保存。', 'AbortError'))
    let wait = this.reloadWait
    if (!wait || wait.tail !== this.tail) {
      wait = { tail: this.tail, listeners: new Set() }
      this.reloadWait = wait
      const current = wait
      void current.tail.then(() => {
        if (this.reloadWait === current) delete this.reloadWait
        for (const listener of current.listeners) listener(undefined, false)
      }, error => {
        if (this.reloadWait === current) delete this.reloadWait
        for (const listener of current.listeners) listener(error, true)
      })
    }
    const current = wait
    return new Promise<void>((resolve, reject) => {
      const complete = (error: unknown, failed: boolean) => {
        current.listeners.delete(complete); signal?.removeEventListener('abort', cancel)
        if (failed) reject(error); else resolve()
      }
      const cancel = () => complete(new DOMException('已停止等待设备保存。', 'AbortError'), true)
      current.listeners.add(complete); signal?.addEventListener('abort', cancel, { once: true })
    })
  }
  /** Wait for writes already requested; the returned check also catches later edits. */
  async preparePageReload(signal?: AbortSignal): Promise<() => boolean> {
    const recordId = this.recordIdentity()
    const revision = this.writeRevision
    await this.waitForWrites(signal)
    const raw = this.lastRaw
    return () => {
      try {
        return this.writeRevision === revision && this.pending.length === 0 && !this.temporary && !this.issue
          && (this.value.recordId ?? null) === recordId && this.storage().getItem(DEVICE_WORKFACE_KEY) === raw
      } catch { return false }
    }
  }
  private projectPending(latest: DeviceWorkface): DeviceWorkface {
    // A conflicting pending operation is refused when its own transaction runs;
    // its optimistic projection cannot obscure the latest canonical facts.
    return this.pending.reduce((value, apply) => {
      try { return apply(value) } catch { return value }
    }, latest)
  }
  private encodeRecord(value: DeviceWorkface): string {
    const { conversation, ...metadata } = value
    const encodeRow = (row: object) => {
      const prior = this.encodedRows.get(row)
      if (prior !== undefined) return prior
      const encoded = JSON.stringify(row)
      this.encodedRows.set(row, encoded)
      return encoded
    }
    const fields = Object.entries(conversation).filter(([, rows]) => rows !== undefined).map(([name, rows]) => {
      const encoded = Array.isArray(rows) ? `[${rows.map(encodeRow).join(',')}]` : JSON.stringify(rows)
      return `${JSON.stringify(name)}:${encoded}`
    })
    return `${JSON.stringify(metadata).slice(0, -1)},"conversation":{${fields.join(',')}}}`
  }
  private write(value: DeviceWorkface): void {
    const bytes = this.encodeRecord(value)
    const size = new TextEncoder().encode(bytes).byteLength
    if (size > MAX_BYTES) throw invalid()
    const storage = this.storage()
    // Storage implementations that expose only the original single-slot contract retain it.
    if (storage.removeItem && storage.key && storage.length !== undefined) {
      const raw = publishDraftPages(storage, this.durable?.index, bytes, size, [], this.preparing)
      this.durable = { raw, record: value, base: value, index: draftPageIndex(JSON.parse(raw))! }
      this.lastRaw = raw
    } else {
      storage.setItem(DEVICE_WORKFACE_KEY, bytes)
      this.durable = { raw: bytes, record: value, base: value }
      this.lastRaw = bytes
    }
  }

  private writeText(latest: DeviceWorkface, next: DeviceWorkface, edits: readonly ConversationEdit[]): void {
    if (latest.conversation === next.conversation) return
    const storage = this.storage(), original = this.durable
    if (this.preparing) this.preparing.text = edits.map(edit => ({ bucket: edit.bucket as TextBucket, key: edit.key, value: edit.next as string ?? null }))
    const beforeCopies = latest.conversation.conflicts, afterCopies = next.conversation.conflicts
    const copy = beforeCopies !== afterCopies && edits.length === 1 && edits[0]!.bucket === 'drafts' &&
      isInteractionDraftKey(edits[0]!.key) ? beforeCopies?.findIndex((slot, i) => slot !== afterCopies?.[i]) ?? -1 : -1
    if (!storage.removeItem || !storage.key || storage.length === undefined || !original ||
        beforeCopies !== afterCopies && copy < 0) { this.write(next); return }
    const base = original.index ? undefined : this.encodeRecord(original.base)
    const size = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength
    let bytes = original.index?.bytes ?? new TextEncoder().encode(base!).byteLength
    const changes: TextValue[] = []
    for (const edit of edits) {
      const bucket = edit.bucket as TextBucket, key = edit.key
      // The first conflict publishes the new slot in a full transaction. Later
      // edits only replace that slot's string, preserving the primary draft.
      if (copy >= 0) {
        const before = beforeCopies![copy]!, after = afterCopies![copy]!
        if (before.key !== key || after.key !== key || after.bucket !== bucket || typeof after.value !== 'string') throw invalid()
        bytes += size(after.value) - size(before.value)
        changes.push({ bucket, key: JSON.stringify(['interaction-copy', key, copy]), value: after.value,
          restoreBase: after.value === original.base.conversation.conflicts?.[copy]?.value })
        continue
      }
      const from = latest.conversation[bucket], to = next.conversation[bucket]
      const before = from?.find(([id]) => id === key), after = to?.find(([id]) => id === key)
      if (!from && to) bytes += size(bucket) + 4 // comma, colon, empty array
      if (from && !to) bytes -= size(bucket) + 4
      if (before) bytes -= size(before) + (!after && from!.length > 1 ? 1 : 0)
      if (after) bytes += size(after) + (!before && to!.length > 1 ? 1 : 0)
      const saved = original.base.conversation[bucket]?.find(([id]) => id === key)?.[1]
      changes.push({ bucket, key, value: after?.[1] ?? null, added: !before, restoreBase: after?.[1] === saved })
    }
    if (bytes > MAX_BYTES) throw invalid()
    const raw = publishDraftPages(storage, original.index, base, bytes, changes, this.preparing)
    this.durable = { raw, record: next, base: original.base, index: draftPageIndex(JSON.parse(raw))! }
    this.lastRaw = raw
  }
  private confirmStorage() {
    this.issue = null; this.readUnavailable = false; this.writeUnavailable = false
  }
  private exclusive<T>(action: () => T, signal?: AbortSignal, replace = false): Promise<T> {
    const storage = this.storage()
    const native = typeof Storage !== 'undefined' && storage instanceof Storage
    const preparing: PreparedDraft = { recordId: this.value.recordId ?? null }
    return withDeviceStorageLock(committed => {
      this.lockedRaw = native && !replace ? committed : undefined
      if (native && committed) {
        const prior = draftPageIndex(JSON.parse(committed))
        if (prior) confirmDraftPublication(storage, prior.publication)
      }
      this.preparing = native ? preparing : undefined
      try { return action() } finally { this.preparing = undefined; this.lockedRaw = undefined }
    }, signal, native ? { prepared: () => preparing.raw, publish: raw => {
      const previous = storage.getItem(DEVICE_WORKFACE_KEY)
      if (previous !== raw) storage.setItem(DEVICE_WORKFACE_KEY, raw)
      const index = draftPageIndex(JSON.parse(raw))!
      confirmDraftPublication(storage, index.publication)
      if (!index.changes.length && (raw === preparing.raw || previous !== raw)) collectDraftGeneration(storage, index)
    } } : undefined).then(result => {
      preparing.confirmed?.()
      return result
    })
  }
  retainGoalRequest(item: MobileGoalOperationRecord, expectedRecordId: string | null, signal?: AbortSignal): Promise<void> {
    const captured = parseMobileGoalOperationRecord(item)
    return this.update(record => {
      const current = record.goalOperationRecords ?? []
      const existing = current.find(value => value.request.operationId === captured.request.operationId)
      if (existing) {
        const { confirmation: _confirmation, ...original } = existing
        if (!sameValue(original, captured)) throw new Error('这个操作标识已用于另一个请求，记录没有被覆盖。')
      }
      if (!existing && current.length >= MAX_ENTRIES) throw new Error('这台手机上的操作记录已满，这次没有记录。')
      return existing ? record : { ...record, goalOperationRecords: [...current, captured] }
    }, expectedRecordId, undefined, signal).finally(() => this.notifyGoalIntents())
  }
  async readGoalRequest(item: MobileGoalOperationRecord, expectedRecordId: string | null): Promise<'saved' | 'confirmed' | 'absent' | 'changed' | 'unknown'> {
    try { return await this.readCommitted(() => {
      const value = this.readRecord(this.lockedRaw ?? this.storage().getItem(DEVICE_WORKFACE_KEY))
      if ((value.recordId ?? null) !== expectedRecordId) return 'changed'
      const existing = value.goalOperationRecords?.find(record => record.request.operationId === item.request.operationId)
      if (!existing) return 'absent'
      const { confirmation: _confirmation, ...original } = existing
      return !sameValue(original, item) ? 'changed' : _confirmation === 'confirmed' ? 'confirmed' : 'saved'
    }) } catch { return 'unknown' }
  }
  confirmGoalRequest(item: MobileGoalOperationRecord, expectedRecordId: string | null): Promise<void> {
    const captured = parseMobileGoalOperationRecord(item)
    return this.update(record => {
      const current = record.goalOperationRecords ?? []
      const existing = current.find(value => value.request.operationId === captured.request.operationId)
      if (!existing) return record
      const { confirmation, ...original } = existing
      if (!sameValue(original, captured)) throw new Error('操作记录已在别处更新，这次结果没有覆盖它。')
      if (confirmation === 'confirmed') return record
      return { ...record, goalOperationRecords: current.filter(value => value !== existing) }
    }, expectedRecordId).finally(() => this.notifyGoalIntents())
  }
  markGoalRequestConfirmed(item: MobileGoalOperationRecord, expectedRecordId: string | null, signal?: AbortSignal): Promise<void> {
    const captured = parseMobileGoalOperationRecord(item)
    return this.update(record => {
      const current = record.goalOperationRecords ?? []
      const existing = current.find(value => value.request.operationId === captured.request.operationId)
      if (!existing) {
        if (current.length >= MAX_ENTRIES) throw new Error('这台手机上的操作记录已满，这次没有记录。')
        return { ...record, goalOperationRecords: [...current, { ...captured, confirmation: 'confirmed' }] }
      }
      const { confirmation: _confirmation, ...original } = existing
      if (!sameValue(original, captured)) throw new Error('操作记录已在别处更新，这次结果没有覆盖它。')
      return { ...record, goalOperationRecords: current.map(value => value === existing ? { ...existing, confirmation: 'confirmed' } : value) }
    }, expectedRecordId, undefined, signal).finally(() => this.notifyGoalIntents())
  }
  // Recheck unchanged projections under the lock. Only an explicit save retries an earlier write failure.
  private unchangedProjection(value: DeviceWorkface): DeviceWorkface | null {
    return this.writeUnavailable === 'commit' ? value : null
  }
  private update<T = void>(change: (value: DeviceWorkface) => DeviceWorkface | null, expectedRecordId?: string | null,
    acknowledge?: (committed: DeviceWorkface) => T, signal?: AbortSignal, publishOptimistic = true, conversation?: () => readonly ConversationEdit[] | undefined): Promise<T> {
    this.writeRevision++
    this.refresh()
    const recordId = expectedRecordId === undefined ? this.value.recordId ?? null : expectedRecordId
    if ((this.value.recordId ?? null) !== recordId) throw new DeviceWorkfaceRecordChangedError('这台手机上的工作面已被替换，这次结果没有写入。请核对这次操作。')
    const apply = (value: DeviceWorkface) => {
      if ((value.recordId ?? null) !== recordId) throw new DeviceWorkfaceRecordChangedError('记录已被替换。')
      const next = change(value)
      return next === null || conversation ? next : parseDeviceWorkface(next)
    }
    const project = (value: DeviceWorkface) => apply(value) ?? value
    if (publishOptimistic) {
      this.value = project(this.value)
      this.temporary = true
      this.pending.push(project)
    }
    const releasePending = () => { const index = this.pending.indexOf(project); if (index >= 0) this.pending.splice(index, 1) }
    let domainFailure = false, failedLatest: DeviceWorkface | undefined, failedRaw: string | null | undefined
    const previous = this.tail
    let cancelWait: (() => void) | undefined
    const cancelled = signal && new Promise<never>((_, reject) => {
      cancelWait = () => reject(new DOMException('设备记录等待已取消。', 'AbortError'))
      if (signal.aborted) cancelWait()
      else signal.addEventListener('abort', cancelWait, { once: true })
    })
    let readOnly = false
    const execution = previous.then(() => this.exclusive(() => {
      if (this.issue && !this.writeUnavailable) throw new Error(this.issue)
      const raw = this.lockedRaw ?? this.storage().getItem(DEVICE_WORKFACE_KEY)
      const latest = this.readRecord(raw)
      let changed: DeviceWorkface | null
      failedLatest = latest; failedRaw = raw
      if ((latest.recordId ?? null) !== recordId) { domainFailure = true; throw new DeviceWorkfaceRecordChangedError('这台手机上的工作面已被替换，这次结果没有写入。请核对这次操作。') }
      try { changed = apply(latest) } catch (error) { domainFailure = true; throw error }
      const next = changed ?? latest
      const pages = conversation?.()
      const modified = conversation ? latest.conversation !== next.conversation : changed !== null
      const retry = conversation && this.writeUnavailable === 'commit' && pages?.length !== 0
      // A synchronous copy still needs its first IndexedDB commit, even without edits.
      readOnly = !modified && !retry && !(this.preparing && this.lockedRaw === undefined)
      if (pages && modified) this.writeText(latest, next, pages)
      else if (readOnly) this.lastRaw = raw
      else this.write(next)
      const acknowledged = acknowledge?.(next) as T
      releasePending()
      this.value = this.projectPending(next)
      this.temporary = this.pending.length > 0
      return acknowledged
    }, signal)).then(result => {
      // A locked read republishes the committed head, but cannot confirm a failed write.
      if (!readOnly || this.writeUnavailable === 'publication') this.confirmStorage()
      return result
    })
    const work = (cancelled ? Promise.race([execution, cancelled]) : execution).catch(error => {
      releasePending()
      if (error instanceof DOMException && error.name === 'AbortError') {
        try {
          const raw = this.storage().getItem(DEVICE_WORKFACE_KEY)
          const latest = this.readRecord(raw)
          this.lastRaw = raw; this.value = this.projectPending(latest); this.temporary = this.pending.length > 0
        } catch { /* Keep the original issue and temporary workface. */ }
        throw error
      }
      if (domainFailure && failedLatest) {
        this.lastRaw = failedRaw
        this.value = this.projectPending(failedLatest)
        this.temporary = this.pending.length > 0
      }
      if (!domainFailure && (!this.issue || this.writeUnavailable)) {
        this.writeUnavailable = error instanceof DeviceProjectionError && !(readOnly && this.writeUnavailable === 'commit') ? 'publication' : 'commit'
        this.issue = error instanceof DeviceProjectionError ? error.message : '操作尚未持久保存在这台手机上，先前记录仍保留。可以继续使用，但刷新保障不足，请导出备份，存储恢复后重试保存。'
      }
      throw error
    }).finally(() => { if (signal && cancelWait) signal.removeEventListener('abort', cancelWait) })
    // Cancelling this one wait must not let later writes overtake an earlier write.
    this.tail = previous.then(() => work.catch(() => {}))
    return work
  }
  /** One unresolved selection per original Host and Session, even after replacing the Run. */
  modelIntent(runtimeId: string, sessionId: string): MobileModelIntent | undefined {
    this.refresh()
    const found = this.value.modelIntents?.find(item => item.runtimeId === runtimeId && item.request.target.agentSessionId === sessionId)
    return found && parseMobileModelIntent(found)
  }
  retainModelIntent(intent: MobileModelIntent, expectedRecordId: string | null) {
    const captured = parseMobileModelIntent(intent)
    const find = (record: DeviceWorkface) => record.modelIntents?.find(item => item.runtimeId === captured.runtimeId &&
      item.request.target.agentSessionId === captured.request.target.agentSessionId)
    return this.update(record => find(record) ? record : { ...record, modelIntents: [...record.modelIntents ?? [], captured] }, expectedRecordId,
      record => ({ intent: find(record)!, recordId: record.recordId ?? null }), undefined, false)
  }
  forgetModelIntent(operationId: string, expectedRecordId: string | null): Promise<void> {
    return this.update(record => ({ ...record,
      modelIntents: record.modelIntents?.filter(item => item.request.operationId !== operationId) ?? [] }), expectedRecordId, undefined, undefined, false)
  }
  snapshotPostureIntents(runtimeId: string, sessionId: string, runId: string, providerId: string) {
    this.refresh()
    const intents = this.value.postureIntents?.filter(({ runtimeId: owner, request: { target } }) =>
      owner === runtimeId && target.hostId === 'local' && target.agentSessionId === sessionId &&
      target.expectedRun.runId === runId && target.providerId === providerId)
    return { recordId: this.value.recordId ?? null, intents: intents?.map(parseMobilePostureIntent) ?? [] }
  }
  retainPostureIntent(intent: MobilePostureIntent, expectedRecordId: string | null) {
    const captured = parseMobilePostureIntent(intent), key = mobilePostureIntentKey(captured)
    const find = (record: DeviceWorkface) => record.postureIntents?.find(item => mobilePostureIntentKey(item) === key)
    return this.update(record => find(record) ? record : { ...record, postureIntents: [...record.postureIntents ?? [], captured] }, expectedRecordId,
      record => ({ intent: find(record)!, recordId: record.recordId ?? null }))
  }
  forgetPostureIntent(operationId: string, expectedRecordId: string | null): Promise<void> {
    // A concurrent selection must still see the original query until the write settles.
    return this.update(record => ({ ...record,
      postureIntents: record.postureIntents?.filter(item => item.request.operationId !== operationId) ?? [] }), expectedRecordId, undefined, undefined, false)
  }
  /** Preserve other tabs and refuse a replacement device record or changed original packet. */
  retainAgentResume(intent: MobileAgentResumeIntent, expectedRecordId: string | null): Promise<void> {
    const captured = parseMobileAgentResumeIntent(intent)
    return this.update(record => {
      const all = record.agentResumes ?? []
      const retainedConfirmed = new Set(all.filter(item => item.phase === 'confirmed' || item.phase === 'superseded').slice(-31))
      const current = all.filter(item => item.phase !== 'confirmed' && item.phase !== 'superseded' || retainedConfirmed.has(item)), prior = current.find(item => item.input.operationId === captured.input.operationId)
      if (prior && !sameValue({ ...prior, phase: captured.phase }, captured)) throw new Error('这个恢复操作已用于另一个目标，记录没有被覆盖。')
      if (!prior && current.some(item => item.phase !== 'confirmed' && item.phase !== 'superseded' && item.runtimeId === captured.runtimeId && item.deviceHostId === captured.deviceHostId && item.input.agentSessionId === captured.input.agentSessionId)) throw new Error('这个 Agent 有一次恢复还没确认结果，请先核对。')
      if (prior?.phase === 'confirmed' || prior?.phase === 'superseded') return record
      return { ...record, agentResumes: prior ? current.map(item => item === prior ? captured : item) : [...current, captured] }
    }, expectedRecordId)
  }
  retainAgentCreate(intent: MobileAgentCreateIntent, expectedRecordId: string | null): Promise<void> {
    const captured = parseMobileAgentCreateIntent(intent)
    return this.update(record => {
      const all = record.agentCreates ?? []
      const retainedConfirmed = new Set(all.filter(item => item.phase === 'confirmed').slice(-31))
      const current = all.filter(item => item.phase !== 'confirmed' || retainedConfirmed.has(item)), prior = current.find(item => item.input.operationId === captured.input.operationId)
      if (prior && (!sameValue(prior.input, captured.input) || prior.runtimeId !== captured.runtimeId || prior.deviceHostId !== captured.deviceHostId || prior.agentSessionId && prior.agentSessionId !== captured.agentSessionId)) throw new Error('这个创建操作已用于另一个目标，记录没有被覆盖。')
      if (prior?.phase === 'confirmed') return record
      return { ...record, agentCreates: prior ? current.map(item => item === prior ? captured : item) : [...current, captured] }
    }, expectedRecordId)
  }
  updateNavigation(navigation: Navigation): Promise<void> {
    const captured = structuredClone(navigation)
    return this.update(value => ({ ...value, ...captured }))
  }
  updatePresentation(navigation: Navigation, presentation: MobilePresentationRoute, expectedRecordId?: string | null): Promise<void> {
    const parsed = parsePresentationRoute(presentation), captured = structuredClone(navigation)
    const key = presentationKey(parsed)
    return this.update(value => {
      if (value.selectedSessionId === captured.selectedSessionId && value.hostUrl === captured.hostUrl &&
        value.panel === captured.panel && presentationKey(value.presentation) === key) return this.unchangedProjection(value)
      return { ...value, ...captured, presentation: parsed }
    }, expectedRecordId)
  }
  /** Whole-record recovery/fixtures only. Draft readers use editConversation. */
  updateConversation(conversation: DraftRecord): Promise<void> {
    const parsed = parseDraftRecord(conversation)
    return this.update(value => ({ ...value, conversation: parsed }))
  }
  /** One scoped Goal key, using the original record/lock and actual durable ack. */
  editGoalDraft(expected: MobileGoalDraft | null, next: MobileGoalDraft, recordId: string | null): Promise<MobileGoalDraftCommit> {
    const captured = parseMobileGoalDraft(next), previous = expected === null ? null : parseMobileGoalDraft(expected)
    const key = mobileGoalDraftKey(captured.goalId, captured.scope)
    if (previous && mobileGoalDraftKey(previous.goalId, previous.scope) !== key) throw new MobileGoalDraftInvalidError('目标草稿属于另一个目标或另一台 Mac，这次没有保存。')
    return this.update(value => {
      const drafts = value.goalDrafts ?? [], current = drafts.find(item => mobileGoalDraftKey(item.goalId, item.scope) === key) ?? null
      let result: DeviceWorkface
      if (!sameValue(current, previous) && !sameValue(current, captured)) {
        const conflicts = value.goalDraftConflicts ?? []
        result = { ...value, goalDraftConflicts: conflicts.some(item => sameValue(item, captured)) ? conflicts : [...conflicts, captured] }
      } else result = { ...value, goalDrafts: [...drafts.filter(item => mobileGoalDraftKey(item.goalId, item.scope) !== key), captured] }
      // This is the same record budget, checked before the I/O boundary so a
      // rejected oversized intent cannot be mistaken for a failed durable save.
      if (new TextEncoder().encode(JSON.stringify(result)).byteLength > MAX_BYTES) throw new MobileGoalDraftInvalidError('这台手机上的工作面已超出保存上限，这次请求没有发送。请先导出内容。')
      return result
    }, recordId, committed => {
      const draft = committed.goalDrafts?.find(item => mobileGoalDraftKey(item.goalId, item.scope) === key) ?? null
      const applied = sameValue(draft, captured)
      const conflict = applied ? null : committed.goalDraftConflicts?.find(item => sameValue(item, captured)) ?? null
      return { recordId: committed.recordId ?? null, applied, draft: structuredClone(draft), conflict: structuredClone(conflict) }
    })
  }
  /** One original Knowledge entry, preserving other fields under the existing transaction. */
  editKnowledgeDraft(expected: MobileKnowledgeDraft | null, next: MobileKnowledgeDraft, recordId: string | null): Promise<MobileKnowledgeDraftCommit> {
    const captured = parseMobileKnowledgeDraft(next), previous = expected === null ? null : parseMobileKnowledgeDraft(expected)
    const key = knowledgeDraftIdentity(captured)
    if (previous && knowledgeDraftIdentity(previous) !== key) throw new MobileKnowledgeDraftInvalidError('知识草稿属于另一个来源，这次没有保存。')
    return this.update(value => {
      const drafts = value.knowledgeDrafts ?? [], current = drafts.find(item => knowledgeDraftIdentity(item) === key) ?? null
      let result: DeviceWorkface
      if (!sameValue(current, previous) && !sameValue(current, captured)) {
        const conflicts = value.knowledgeDraftConflicts ?? []
        result = { ...value, knowledgeDraftConflicts: conflicts.some(item => sameValue(item, captured)) ? conflicts : [...conflicts, captured] }
      } else result = { ...value, knowledgeDrafts: [...drafts.filter(item => knowledgeDraftIdentity(item) !== key), captured] }
      if (new TextEncoder().encode(JSON.stringify(result)).byteLength > MAX_BYTES) throw new MobileKnowledgeDraftInvalidError('这台手机上的工作面已超出保存上限，这次请求没有发送。请先导出内容。')
      return result
    }, recordId, committed => {
      const draft = committed.knowledgeDrafts?.find(item => knowledgeDraftIdentity(item) === key) ?? null
      const applied = sameValue(draft, captured)
      const conflict = applied ? null : committed.knowledgeDraftConflicts?.find(item => sameValue(item, captured)) ?? null
      return { recordId: committed.recordId ?? null, applied, draft: structuredClone(draft), conflict: structuredClone(conflict) }
    })
  }
  /** Publish only the acknowledged management row. A failed write must not
   * leave an unsent attempt visible to a remounted editor on this page. */
  editTopicOrganizationDraft(expected: MobileTopicOrganizationDraft | null, next: MobileTopicOrganizationDraft | null, recordId: string | null) {
    const previous = expected && parseTopicOrganizationDraft(expected), captured = next && parseTopicOrganizationDraft(next)
    const target = captured ?? previous
    if (!target) return Promise.resolve({ applied: true, draft: null })
    const key = organizationDraftScopeKey(target.scope)
    if (previous && organizationDraftScopeKey(previous.scope) !== key) throw new DeviceWorkfaceRecordChangedError('管理草稿属于另一台 Mac。')
    const find = (value: DeviceWorkface) => value.topicOrganizationDrafts?.find(draft => organizationDraftScopeKey(draft.scope) === key) ?? null
    return this.update(value => {
      if (!sameValue(find(value), previous)) return value
      return { ...value, topicOrganizationDrafts: [...(value.topicOrganizationDrafts ?? []).filter(draft => organizationDraftScopeKey(draft.scope) !== key),
        ...(captured ? [captured] : [])] }
    }, recordId, value => {
      const draft = structuredClone(find(value))
      return { applied: sameValue(draft, captured), draft }
    }, undefined, false)
  }
  /** One exact Mote file draft; business writes still belong to the public Files owner. */
  editMoteFileDraft(expected: MoteFileDraft | null, next: MoteFileDraft, recordId: string | null): Promise<MoteFileDraftCommit> {
    const captured = parseMoteFileDraft(next), previous = expected === null ? null : parseMoteFileDraft(expected)
    const key = moteFileDraftKey(captured.scope)
    if (previous && moteFileDraftKey(previous.scope) !== key) throw new MoteFileDraftInvalidError('草稿属于另一个文件、Mote 或另一台 Mac，这次没有保存。')
    return this.update(value => {
      const drafts = value.moteFileDrafts ?? [], current = drafts.find(item => moteFileDraftKey(item.scope) === key) ?? null
      let result: DeviceWorkface
      if (!sameValue(current, previous) && !sameValue(current, captured)) {
        const conflicts = value.moteFileDraftConflicts ?? []
        result = { ...value, moteFileDraftConflicts: conflicts.some(item => sameValue(item, captured)) ? conflicts : [...conflicts, captured] }
      } else result = { ...value, moteFileDrafts: [...drafts.filter(item => moteFileDraftKey(item.scope) !== key), captured] }
      if (new TextEncoder().encode(JSON.stringify(result)).byteLength > MAX_BYTES) throw new MoteFileDraftCapacityError('这台手机上的工作面已超出备份上限，这次没有存到手机上。')
      return result
    }, recordId, committed => {
      const draft = committed.moteFileDrafts?.find(item => moteFileDraftKey(item.scope) === key) ?? null
      const applied = sameValue(draft, captured)
      const conflict = applied ? null : committed.moteFileDraftConflicts?.find(item => sameValue(item, captured)) ?? null
      return { recordId: committed.recordId ?? null, applied, draft: structuredClone(draft), conflict: structuredClone(conflict) }
    })
  }
  /** One exact typed Quick draft; the original Desktop helper remains the configuration writer. */
  editMoteQuickDraft(expected: MoteQuickDraft | null, next: MoteQuickDraft, recordId: string | null): Promise<MoteQuickDraftCommit> {
    const captured = parseMoteQuickDraft(next), previous = expected === null ? null : parseMoteQuickDraft(expected)
    const key = moteQuickDraftKey(captured.scope)
    if (previous && moteQuickDraftKey(previous.scope) !== key) throw new MoteQuickDraftInvalidError('配置属于另一个 Mote 或另一台 Mac，这次没有保存。')
    let conflicting = false
    return this.update(value => {
      const drafts = value.moteQuickDrafts ?? [], current = drafts.find(item => moteQuickDraftKey(item.scope) === key) ?? null
      let result: DeviceWorkface
      conflicting = !sameValue(current, previous) && !sameValue(current, captured)
      if (conflicting) {
        const conflicts = value.moteQuickDraftConflicts ?? []
        result = { ...value, moteQuickDraftConflicts: conflicts.some(item => sameValue(item, captured)) ? conflicts : [...conflicts, captured] }
      } else result = { ...value, moteQuickDrafts: [...drafts.filter(item => moteQuickDraftKey(item.scope) !== key), captured] }
      if (new TextEncoder().encode(JSON.stringify(result)).byteLength > MAX_BYTES) {
        const error = new MoteQuickDraftCapacityError('这台手机上的工作面已超出备份上限，这次没有存到手机上。')
        if (conflicting) throw new MoteQuickDraftInvalidError(`另一个页面已改了这份配置，冲突的副本没有存到手机上。${error.message}`, { cause: error })
        throw error
      }
      return result
    }, recordId, committed => {
      const draft = committed.moteQuickDrafts?.find(item => moteQuickDraftKey(item.scope) === key) ?? null
      const applied = sameValue(draft, captured)
      const conflict = applied ? null : committed.moteQuickDraftConflicts?.find(item => sameValue(item, captured)) ?? null
      return { recordId: committed.recordId ?? null, applied, draft: structuredClone(draft), conflict: structuredClone(conflict) }
    }).catch(error => {
      // A failed conflict-copy write is not permission to forward the stale business request.
      if (conflicting && !(error instanceof DeviceWorkfaceRecordChangedError || error instanceof MoteQuickDraftInvalidError)) {
        throw new MoteQuickDraftInvalidError(`另一个页面已改了这份配置，冲突的副本没有存到手机上。${error instanceof Error ? error.message : String(error)}`, { cause: error })
      }
      throw error
    })
  }
  private applyConversationEdits(value: DeviceWorkface, captured: readonly ConversationEdit[], recordId: string | null,
    copies?: Map<string, number>, branch?: ConversationSave['answerBranch']): DeviceWorkface {
    const conversation = { ...value.conversation }
    const buckets = conversation as Record<ConversationBucket, Array<[string, ConversationValue]>>
    let changed = false
    for (const edit of captured) {
      if (!conversationBuckets.includes(edit.bucket) || edit.next === undefined && !conversationAddress(edit.bucket, edit.key)) throw invalid()
      const items = buckets[edit.bucket] ?? []
      const at = items.findIndex(([key]) => key === edit.key), current = at < 0 ? undefined : items[at]![1]
      // A queued keystroke may have been captured before its predecessor's receipt.
      // Recheck branch ownership under the same lock as the primary row.
      const answer = edit.bucket === 'questionDrafts' || edit.bucket === 'drafts' && isInteractionDraftKey(edit.key)
      const copy = answer ? branch?.index(edit.key) ?? edit.answerCopy : undefined
      if (copy === undefined && sameConversationValue(current, edit.next) &&
          (!answer || sameConversationValue(current, edit.expected))) continue
      if (edit.next !== undefined) parseDraftRecord({ version: 1, drafts: [], attempts: [], responses: [], [edit.bucket]: [[edit.key, edit.next]] })
      const sameRecord = (value.recordId ?? null) === recordId
      const delivery = sameRecord ? deliveryUpdate(edit, current) : undefined
      if (copy !== undefined || !sameRecord || delivery?.conflict || !delivery && !sameConversationValue(current, edit.expected)) {
        if (edit.next !== undefined) {
          const conflicts = conversation.conflicts ?? []
          const conflict = { bucket: edit.bucket, key: edit.key, value: edit.next }
          // Indices never shift within one record. Equal text on two pages is
          // two drafts. Only a previously acknowledged slot can be updated.
          if (answer) {
            const prior = sameRecord && copy !== undefined ? conflicts[copy] : undefined
            const index = copy !== undefined && prior?.bucket === edit.bucket && prior.key === edit.key &&
              sameConversationValue(prior.value, edit.expected) ? copy : conflicts.length
            copies?.set(edit.key, index)
            if (sameConversationValue(conflicts[index], conflict)) continue
            conversation.conflicts = conflicts.slice()
            conversation.conflicts[index] = conflict
            changed = true
          } else if (!conflicts.some(item => sameConversationValue(item, conflict))) {
            conversation.conflicts = [...conflicts, conflict]
            changed = true
          }
        }
        // A competing stop is retained separately. Its matching input
        // receipt can still advance the original row.
        if (!delivery) continue
      }
      const next = delivery?.value ?? edit.next
      if (delivery && sameConversationValue(current, next)) continue
      if (buckets[edit.bucket] === value.conversation[edit.bucket]) buckets[edit.bucket] = items.slice()
      const rows = buckets[edit.bucket]
      if (next === undefined) rows.splice(at, 1)
      else rows[at < 0 ? rows.length : at] = [edit.key, next]
      changed = true
    }
    const full = conversationBuckets.find(bucket => (conversation[bucket]?.length ?? 0) > MAX_ENTRIES)
    if (full) throw new DeviceConversationCapacityError(full)
    return changed ? { ...value, conversation } : value
  }
  private conversationReceipt(source: DraftRecord, baseline?: DraftRecord): DraftRecord {
    const original = baseline && this.conversationSources.get(baseline)
    if (baseline && source === original) return baseline
    const copy = { ...source }
    const buckets = copy as Record<ConversationBucket, Array<[string, ConversationValue]>>
    for (const bucket of conversationBuckets) {
      const rows = buckets[bucket]
      if (!rows) continue
      const previous = baseline?.[bucket]
      if (!previous) buckets[bucket] = structuredClone(rows)
      else if (rows === original?.[bucket]) buckets[bucket] = previous
      else {
        const known = new Map<string, ConversationValue>(previous)
        buckets[bucket] = rows.map(([key, item]) => [key,
          sameConversationValue(item, known.get(key)) ? known.get(key)! : structuredClone(item)])
      }
    }
    if (source.conflicts) copy.conflicts = structuredClone(source.conflicts)
    this.conversationSources.set(copy, source)
    return copy
  }
  editConversation(edits: ConversationEdit[], recordId: string | null, focused = false, save?: ConversationSave): Promise<ConversationCommit> {
    const captured = structuredClone(edits)
    const address = (edit: ConversationEdit) => edit.bucket + ':' + edit.key
    const pendingEdits = () => {
      if (!save?.retry || !save.failed.size) return captured
      const pending = new Map(focused ? [] : save.failed)
      for (const edit of captured) {
        const key = address(edit), previous = save.failed.get(key)
        pending.set(key, previous ? { ...edit, expected: previous.expected } : edit)
      }
      return [...pending.values()]
    }
    let pageEdits: ConversationEdit[] | undefined
    const copies = new Map<string, number>()
    const change = (value: DeviceWorkface) => {
      copies.clear()
      const pending = pendingEdits()
      pageEdits = pending.length <= 2 && new Set(pending.map(edit => edit.bucket)).size === pending.length &&
        pending.every(edit => isTextBucket(edit.bucket) && (edit.next === undefined || typeof edit.next === 'string')) ? pending : undefined
      if (!pageEdits) return this.applyConversationEdits(value, pending, recordId, copies, save?.answerBranch)
      let conversation = value.conversation
      for (const edit of pageEdits) {
        const bucket = edit.bucket as TextBucket, current = conversation[bucket]?.find(([id]) => id === edit.key)?.[1]
        // A live form uses a text page until another editor owns the primary row.
        // Its retained copy then follows the same branch rules as other answer drafts.
        const answer = bucket === 'drafts' && isInteractionDraftKey(edit.key)
        if (current !== edit.expected && (current !== edit.next || answer) ||
            answer && (save?.answerBranch?.index(edit.key) ?? edit.answerCopy) !== undefined) {
          return this.applyConversationEdits(value, pending, recordId, copies, save?.answerBranch)
        }
        conversation = this.setText(conversation, bucket, edit.key, edit.next as string | undefined)
      }
      return { ...value, conversation }
    }
    const receipt = (committed: DeviceWorkface): ConversationCommit => {
      if (save && !save.retry && save.failed.size) return { recordId, conversation: save.baseline, unconfirmed: true }
      for (const [key, index] of copies) save?.answerBranch?.retain(key, index)
      if (!focused) {
        return { recordId, conversation: this.conversationReceipt(committed.conversation, save?.baseline) }
      }
      const partial: DraftRecord = { version: 1, drafts: [], attempts: [], responses: [] }
      // Replacing an active operation can retain its predecessor in the
      // same bucket. Return all affected rows in a single pass per bucket.
      const keys = new Map<ConversationBucket, Set<string>>()
      for (const { bucket, key } of captured) {
        const group = keys.get(bucket) ?? new Set<string>()
        group.add(key)
        keys.set(bucket, group)
      }
      for (const [bucket, group] of keys) {
        const rows = committed.conversation[bucket]?.filter(([id]) => group.has(id)) ?? []
        Object.assign(partial, { [bucket]: structuredClone(rows) })
      }
      if (committed.conversation.conflicts) partial.conflicts = structuredClone(committed.conversation.conflicts)
      return { recordId: committed.recordId ?? null, conversation: partial }
    }
    const settled = (committed: ConversationCommit) => {
      if (save && !committed.unconfirmed) {
        if (focused) for (const edit of captured) save.failed.delete(address(edit))
        else save.failed.clear()
      }
      return committed
    }
    const failed = (error: unknown): never => {
      if (error instanceof DeviceProjectionError) settled(error.committed)
      else if (save) for (const edit of pendingEdits()) save.failed.set(address(edit), edit)
      throw error
    }
    try {
      return this.update(change, recordId, receipt, undefined, true, () => pageEdits).then(settled, failed)
    } catch (error) {
      if (!save) throw error
      return this.tail.then(() => failed(error))
    }
  }
  retainFileUpload(input: MobileFileUpload, expectedRecordId = this.recordIdentity(), expectedUpload?: MobileFileUpload): Promise<void> {
    const upload = parseMobileFileUpload(input)
    return this.update(value => {
      const current = value.fileUploads ?? []
      const previous = current.find(item => item.identity.operationId === upload.identity.operationId)
      if (expectedUpload && !sameValue(previous, expectedUpload)) throw new Error('附件记录已更新，较晚到达的结果不会覆盖它。')
      if (previous && (previous.runtimeId !== upload.runtimeId || JSON.stringify(previous.identity) !== JSON.stringify(upload.identity))) throw new Error('附件的目标或内容不同，已有记录不会被覆盖。')
      return { ...value, fileUploads: previous ? current.map(item => item === previous ? upload : item) : [...current, upload] }
    }, expectedRecordId)
  }
  removeFileUpload(operationId: string, expectedRecordId = this.recordIdentity()): Promise<void> {
    return this.update(value => {
      const current = value.fileUploads ?? []
      const original = current.find(item => item.identity.operationId === operationId)
      if (original?.phase === 'sending' || original?.phase === 'unknown') throw new Error('这次上传尚未确认，可以核对这次上传。')
      return { ...value, fileUploads: current.filter(item => item !== original) }
    }, expectedRecordId)
  }
  selectGoal(next: GoalWorkSelection | null): Promise<void> {
    return this.update(value => {
      return { ...value, goalWork: { selection: next === null ? null : selection(next), pending: value.goalWork?.pending ?? [] } }
    })
  }
  retainGoalOperation(operation: MobileGoalOperation): Promise<void> {
    return this.update(value => {
      const current = value.goalWork ?? { selection: null, pending: [] }
      const existing = current.pending.find(op => op.operationId === operation.operationId)
      if (existing && !sameGoalOperation(existing, operation)) throw new Error('这个目标操作的内容不同，不能换目标重试。')
      if (!existing && current.pending.some(op => op.runtimeId === operation.runtimeId && op.sessionId === operation.sessionId && op.goalId === operation.goalId
        && (op.deviceHostId === null || operation.deviceHostId === null || op.deviceHostId === operation.deviceHostId))) throw new Error('这个目标有一次操作还没确认，请先核对这次操作。')
      const pending = existing ? current.pending : [...current.pending, operation]
      return { ...value, goalWork: parseGoalWorkface({ ...current, pending }) }
    })
  }
  confirmGoalOperation(operation: MobileGoalOperation, expectedRecordId = this.recordIdentity()): Promise<void> {
    return this.update(value => {
      const current = value.goalWork
      if (!current) return value
      const existing = current.pending.find(op => op.operationId === operation.operationId)
      if (!existing || !sameGoalOperation(existing, operation)) return value
      return { ...value, goalWork: { ...current, pending: current.pending.filter(op => op !== existing) } }
    }, expectedRecordId)
  }
  snapshotGoalAnswers(scope: MobileGoalDraftScope, goalId?: string): GoalAnswerIntent[] {
    this.refresh()
    if (!this.value.goalIntents?.length || !matchesGoalSource(this.value, scope)) return []
    return structuredClone(this.value.goalIntents.filter((item): item is GoalAnswerIntent =>
      item.kind === 'answer' && (goalId === undefined || item.goalId === goalId) && sameMobileGoalDraftScope(item, scope) &&
      matchesAnswerDevice(this.value, item)))
  }
  retainGoalIntent(intent: GoalIntent, expectedRecordId = this.recordIdentity()): Promise<void> {
    const work = this.update(record => {
      const value = parseGoalIntent(intent), current = record.goalIntents ?? []
      const existing = current.find(item => item.operationId === value.operationId)
      if (value.kind === 'answer' && (!matchesGoalSource(record, value) || !matchesAnswerDevice(record, value)))
        throw new DeviceWorkfaceRecordChangedError('目标的设备或连接已变化，请连回原来的 Mac 再核对。')
      if (existing && sameGoalIntent(existing, value)) {
        if (value.kind === 'answer') return null
        if (value.kind === 'discuss') return record
      }
      const conflict = current.some(item => {
        if (!sameGoalIntentScope(item, value)) return false
        if (item.kind === 'create' || value.kind === 'create') return item.kind === value.kind
        if (item.goalId !== value.goalId) return false
        if (item.kind === 'answer' || value.kind === 'answer')
          return item.kind === 'answer' && value.kind === 'answer' && sameGoalQuestion(item, value) &&
            (!item.namespace || !value.namespace || item.namespace === value.namespace)
        if (item.kind === 'discuss' || value.kind === 'discuss')
          return item.kind === 'discuss' && value.kind === 'discuss' && item.mode === value.mode
        return true
      })
      if (existing || conflict) throw new Error('这个目标有一次操作还没确认，请先读取目标，不会重复提交。')
      return { ...record, goalIntents: [...current, value] }
    }, expectedRecordId, undefined, undefined, intent.kind !== 'answer').catch(error => {
      if (intent.kind === 'answer' || error instanceof DeviceWorkfaceRecordChangedError || !this.issue) throw error
    }).finally(() => this.notifyGoalIntents())
    this.goalIntentFlights.set(intent.operationId, expectedRecordId)
    return work
  }
  releaseGoalIntent(intent: GoalIntent, expectedRecordId = this.recordIdentity()): void {
    if (this.goalIntentFlights.get(intent.operationId) === expectedRecordId) this.goalIntentFlights.delete(intent.operationId)
    this.notifyGoalIntents()
  }
  settleGoalIntent(intent: GoalIntent, phase: 'unknown' | 'saved' | 'confirmed', expectedRecordId = this.recordIdentity(), expectedIntent = this.snapshot().record.goalIntents?.find(item => item.operationId === intent.operationId)): Promise<void> {
    if (this.goalIntentRunning(intent.operationId)) throw new Error('这次操作还在等待确认，读取结果不能代替确认。')
    return this.update(value => {
      const current = value.goalIntents ?? [], existing = current.find(item => item.operationId === intent.operationId)
      if (!existing || !sameGoalIntent(existing, intent)) return value
      if (!sameValue(existing, expectedIntent)) throw new Error('目标操作已更新，较晚到达的结果不会覆盖它。')
      const next = phase === 'confirmed' ? current.filter(item => item !== existing) : current.map(item => item === existing ? { ...item, phase } : item)
      return { ...value, goalIntents: next }
    }, expectedRecordId, undefined, undefined, intent.kind !== 'answer')
      .catch(error => { if (error instanceof DeviceWorkfaceRecordChangedError || !this.issue) throw error })
      .finally(() => this.notifyGoalIntents())
  }
  confirmHost(host: DeviceWorkfaceHost, expectedRecordId?: string | null, signal?: AbortSignal): Promise<void> {
    return this.update(value => {
      validateHost(host)
      const previous = value.host
      if (previous && previous.hostId !== host.hostId) {
        throw new DeviceHostMismatchError('当前连接的 Mac 和保存工作面的 Mac 不同。请连回之前那台 Mac，或另建一份工作面。')
      }
      if (previous?.origin === host.origin && previous.runtimeId) {
        if (host.runtimeId && (host.runtimeId !== previous.runtimeId || host.deviceKeyFingerprint !== previous.deviceKeyFingerprint)) {
          throw new DeviceHostMismatchError('当前连接与已保存的 Runtime 或设备身份不同。原工作面仍保留。')
        }
        return this.unchangedProjection(value)
      }
      return { ...value, host: { ...host } }
    }, expectedRecordId, undefined, signal)
  }
  private recoverUnconfirmed(record: DeviceWorkface): DeviceWorkface {
    let conversation = record.conversation
    let retained: TextValue[]
    try { retained = unconfirmedDraftText(this.storage(), record.recordId ?? null, this.durable?.index?.publication) }
    catch { return record }
    for (const edit of retained) {
      if (conversation[edit.bucket]?.some(([key, value]) => key === edit.key && value === edit.value)) continue
      const conflict = { bucket: edit.bucket, key: edit.key, value: edit.value! }
      if (!conversation.conflicts?.some(candidate => sameValue(candidate, conflict))) conversation = {
        ...conversation, conflicts: [...(conversation.conflicts ?? []), conflict] }
    }
    return conversation === record.conversation ? record : { ...record, conversation }
  }
  private async readCommitted<T>(read: () => T): Promise<T> {
    if (typeof Storage === 'undefined' || !(this.storage() instanceof Storage)) return read()
    // A missing IDB callback must leave the explicit copy/recovery action available.
    const observation = new AbortController()
    const deadline = setTimeout(() => observation.abort(), 1000)
    try {
      return await withDeviceStorageLock(committed => {
        this.lockedRaw = committed
        try { return read() } finally { this.lockedRaw = undefined }
      }, observation.signal)
    } finally { clearTimeout(deadline) }
  }
  /** A user-initiated backup reads the confirmed head even when another renderer's storage event is late. */
  async exportCommittedBackup(read = () => this.exportBackup()): Promise<string> {
    try { return await this.readCommitted(read) }
    catch { return read() } // Unavailable storage still permits exporting the original local working copy.
  }
  exportConversationBackup(original: DeviceWorkface, edits: ConversationEdit[]): string {
    this.refresh()
    const record = this.value.recordId === original.recordId ? this.value : original
    const workface = this.applyConversationEdits(this.recoverUnconfirmed(record), edits, original.recordId ?? null)
    return JSON.stringify({ schema: 'agentmux.mobile-workface.v1', workface }, null, 2)
  }
  exportBackup(): string {
    this.refresh()
    return JSON.stringify({ schema: 'agentmux.mobile-workface.v1', workface: this.recoverUnconfirmed(this.value) })
  }
  /** Accepts every workface this device can save: the limit applies to the record, as in write(). */
  parseBackup(bytes: string): DeviceWorkface {
    if (new TextEncoder().encode(bytes).byteLength > MAX_BACKUP_BYTES) throw invalid()
    const backup = record(JSON.parse(bytes), ['schema', 'workface'])
    if (backup.schema !== 'agentmux.mobile-workface.v1') throw invalid()
    const workface = parseDeviceWorkface(backup.workface)
    if (new TextEncoder().encode(JSON.stringify(workface)).byteLength > MAX_BYTES) throw invalid()
    return workface
  }
  replaceBackup(next: DeviceWorkface): Promise<void> {
    this.writeRevision++
    const parsed = parseDeviceWorkface(next)
    const work = this.tail.then(() => this.exclusive(() => {
      const replacement = { ...parsed, recordId: randomClientRequestId() }
      // Preserve only unsaved text through the original merge/backup owner. Input packets and
      // their dispatch authority remain with the original record and are never reconstructed here.
      const drafts = [...this.recordReplacementListeners.values()].flatMap(read => read?.() ?? [])
      const adopted = this.applyConversationEdits(replacement, drafts.map(draft => ({ bucket: 'drafts', ...draft })), replacement.recordId)
      this.write(adopted)
      return adopted
    }, undefined, true)).then(adopted => {
      this.confirmStorage()
      this.value = adopted; this.temporary = false
      this.refresh()
      this.recordReplacementVersion++
      for (const listener of this.recordReplacementListeners.keys()) listener()
      this.notifyGoalIntents()
    })
    this.tail = work.catch(() => {})
    return work
  }
  replaceUnreadableWithCurrent(navigation?: Navigation): Promise<void> {
    const next = navigation ? { ...this.value, ...navigation } : this.value
    return this.replaceBackup(next)
  }

}

const stores = new WeakMap<object, DeviceWorkfaceStore>()
const getterStores = new WeakMap<StorageGetter, DeviceWorkfaceStore>()
export function getDeviceWorkface(storage: StorageGetter = defaultStorage, startup?: StartupWorkface): DeviceWorkfaceStore {
  const known = getterStores.get(storage)
  if (known) return known
  let target: DeviceStorage
  try { target = storage() } catch {
    const owner = new DeviceWorkfaceStore(storage)
    getterStores.set(storage, owner)
    return owner
  }
  let owner = stores.get(target)
  if (!owner) { owner = new DeviceWorkfaceStore(storage, startup); stores.set(target, owner) }
  getterStores.set(storage, owner)
  return owner
}
