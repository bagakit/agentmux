import { agentInteractionRequestDigest } from '@agentmux/core/connections'
import type { AgentMuxQuestionAnswer, AgentMuxQuestionRequest } from '@agentmux/core'
import { ClientDeliveryDiagnostics } from '@agentmux/client-ui/delivery-diagnostics'
import type { MobileQuestionReplyAttempt } from './question-replies'
import type { MobileMoteMainInput } from './mote-main-input'
import type { AgentInputMoteSource, AgentInputSubmissionReceipt, AgentInputWaitRef, AgentInputWaitStopReceipt, AgentSessionHistoryQuestionAnswer, AgentMuxAgentInteractionInput, AgentMuxInteractionOperationReceipt, AgentPromptSubmissionRecord } from '@agentmux/core'
import type { AgentPromptCondition } from '@agentmux/core/prompt-condition'
import { sessionInputGroupId } from '@agentmux/core/conversation'
import { adoptConfirmedPrompt } from '../recovery/conversation-delivery'
import { DeviceProjectionError } from '../recovery/device-storage-lock'
import { isInteractionDraftKey } from '../recovery/device-draft-index'
import { isTextBucket, type TextBucket } from '../recovery/device-draft-pages'
import { readAttachmentDraft, DeviceConversationCapacityError, DeviceWorkfaceRecordChangedError, getDeviceWorkface, conversationBuckets, conversationStopNotice, sameConversationValue, type ConversationCommit, type ConversationConflict, type ConversationEdit, type ConversationValue, type DraftRecord, type DeviceWorkface, type UnstoredConversationDraft } from '../recovery/device-workface'

export type PromptWaitControl = {
  stopIntent?: { ref: AgentInputWaitRef; cancelOperationId: string }
  stopReceipt?: AgentInputWaitStopReceipt
}

export type PromptAttempt = {
  operationId: string
  runId: string | null
  draft: string
  /** Original device text slot; the input attempt still belongs to its exact Session key. */
  textSource?: { key: string; recordId: string | null }
  /** Source declared by a new logical-Main producer, frozen before its first request. */
  admissionIntent?: { kind: 'session-conversation' }
  /** Frozen at explicit input; absence on an old operation remains unknown on retry. */
  moteSource?: AgentInputMoteSource
  /** Platform discovery frozen before first intake; old absent values remain absent. */
  agentMuxNote?: string
  /** Frozen before original logical-main intake; old generic operations stay generic. */
  moteMain?: MobileMoteMainInput
  mainThread?: Pick<MobileMoteMainInput, 'target' | 'identity'> & PromptWaitControl
  /** This attempt took custody of the last edit; identical text can be a later draft. */
  threadDraftReleased?: true
  /** Live Core inspection only. Reopening requires a fresh read before an explicit retry. */
  retryThreadRecovery?: true
  phase: 'sending' | 'unknown' | 'rejected' | 'confirmed'
  message: string
  request?: { condition: AgentPromptCondition; execution: 'default' | 'immediate'; explicit: boolean; runtimeId: string | null }
  /** A new explicit producer, frozen before its first intake. Old exact requests stay exact. */
  manualInput?: { agentSessionId: string; runtimeId: string | null } & Pick<AgentPromptCondition, 'expectedRun' | 'inputEpoch'> & PromptWaitControl
  /** Live projection only. Cold readers inspect the original Core key instead of restoring authority. */
  inputReceipt?: AgentInputSubmissionReceipt
  /** Live original Core observation; never serialized as cold authority. */
  mainRecord?: AgentPromptSubmissionRecord
  /** Missing means historical/unknown, never permission to construct another input. */
  inputRequested?: boolean
  originalRuntimeId?: string | null
  originalHostId?: string | null
  explicit?: boolean
  logId?: string
  /** The author explicitly recovered this text into the draft; original delivery remains queryable. */
  movedToDraft?: true
}
export type ResponseAttempt = { phase: PromptAttempt['phase']; message: string;
  /** Current observation only. Device drafts retain only the phase and original intent. */
  diagnostic?: string
  /** Live Core evidence. Cold readers inspect the original intent again. */
  receipt?: AgentMuxInteractionOperationReceipt;
  /** Frozen device intent only. Cold readers query Core; they never restore dispatch authority. */
  original?: { input: AgentMuxAgentInteractionInput; hostId: string; runtimeId: string | null } }

// Core binds the Session, Run, request, source evidence and full form version.
export function interactionDraftKey(request: AgentMuxQuestionRequest, runtimeId: string, hostId: string) {
  return JSON.stringify(['interaction', runtimeId, hostId, agentInteractionRequestDigest(request)])
}

// Keep option IDs distinct from identical typed text, including an empty edit
// over a native default. One live form occupies one incremental text page.
export function readInteractionDraft(request: AgentMuxQuestionRequest, value: string | undefined) {
  const answers = new Map<string, AgentMuxQuestionAnswer>()
  if (value === undefined) return answers
  let rows: unknown
  try { rows = JSON.parse(value) } catch { return null }
  if (!Array.isArray(rows)) return null
  const questions = new Map(request.questions.map(question => [question.id, question]))
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== 3 || typeof row[0] !== 'string' || typeof row[2] !== 'string') return null
    const [questionId, kind, input] = row
    const question = questions.get(questionId)
    if (!question || answers.has(questionId)) return null
    if (kind === 'text' && question.acceptsText) answers.set(questionId, { questionId, text: input })
    else if (kind === 'option' && question.options.some(option => option.id === input)) answers.set(questionId, { questionId, optionId: input })
    else return null
  }
  return answers
}

export function draftMatchesAnswers(draft: ReadonlyMap<string, AgentMuxQuestionAnswer>, sent: ReadonlyMap<string, AgentMuxQuestionAnswer>) {
  for (const [id, answer] of draft) {
    const original = sent.get(id)
    if (!original || original.text !== answer.text || original.optionId !== answer.optionId) return false
  }
  return true
}

export function mobileManualInputKey(operationId: string, input: NonNullable<PromptAttempt['manualInput']>) {
  return { kind: 'prompt' as const, agentSessionId: input.agentSessionId, expectedRun: input.expectedRun, submissionId: operationId }
}

export function mobilePromptInputGroupId(attempt: PromptAttempt, runtimeId: string | undefined): string | undefined {
  const originalRuntimeId = attempt.manualInput?.runtimeId ?? attempt.request?.runtimeId ?? attempt.originalRuntimeId
  const key = attempt.inputReceipt?.key ?? (attempt.manualInput && mobileManualInputKey(attempt.operationId, attempt.manualInput))
  if (runtimeId && runtimeId === originalRuntimeId && attempt.originalHostId && key) return sessionInputGroupId(attempt.originalHostId, key)
}
function restoredMessage(value: PromptAttempt['phase'], interaction = false): string {
  if (interaction && value === 'confirmed') return '答复已送达。'
  if (value === 'unknown') return interaction
    ? '重启前的答复还没确认送达，不会重复发送。可以打开对话查看。'
    : '重启前的消息还没确认送达，不会自动重发。可以刷新对话查看。'
  return value === 'confirmed' ? '先前已由 Core 确认；当前连接另行核对。' : '这条消息没有发送或被拒绝。'
}

/** Derived routing only; the original keyed Map remains the device intent owner. */
class SessionIntents<T> extends Map<string, T> {
  private readonly keysByScope = new Map<string, Set<string>>()
  private readonly scopesByKey = new Map<string, readonly string[]>()
  constructor(private readonly scopesOf: (key: string, attempt: T) => readonly string[] = deviceSessionScopes) { super() }
  override set(key: string, attempt: T): this {
    const scopes = this.scopesOf(key, attempt), previous = this.scopesByKey.get(key)
    if (scopes.length !== previous?.length || !scopes.every((scope, index) => scope === previous[index])) {
      this.unindex(key)
      if (scopes.length) this.scopesByKey.set(key, scopes)
      for (const scope of scopes) {
        let keys = this.keysByScope.get(scope)
        if (!keys) this.keysByScope.set(scope, keys = new Set())
        keys.add(key)
      }
    }
    return super.set(key, attempt)
  }
  private unindex(key: string): void {
    for (const scope of this.scopesByKey.get(key) ?? []) {
      const keys = this.keysByScope.get(scope)
      keys?.delete(key)
      if (keys?.size === 0) this.keysByScope.delete(scope)
    }
    this.scopesByKey.delete(key)
  }
  override delete(key: string): boolean {
    this.unindex(key)
    return super.delete(key)
  }
  override clear(): void { super.clear(); this.keysByScope.clear(); this.scopesByKey.clear() }
  hasScope(key: string): boolean { return this.scopesByKey.has(key) }
  *forSession(scope: string, candidates?: readonly string[]): IterableIterator<[string, T]> {
    const keys = this.keysByScope.get(scope)
    if (!keys) return
    for (const key of candidates ?? keys) {
      if (candidates && !keys.has(key)) continue
      const attempt = this.get(key)
      if (attempt !== undefined) yield [key, attempt]
    }
  }
}
function deviceSessionScopes(key: string): string[] {
  try { const parts: unknown = JSON.parse(key); return Array.isArray(parts) && typeof parts[0] === 'string' ? [parts[0]] : [] }
  catch { return [] }
}
export function mobileMainThreadScope(thread: NonNullable<PromptAttempt['mainThread']>, runtimeId: string): string {
  const { spaceId, zoneId, expectedResource } = thread.target
  return JSON.stringify(['main-thread', runtimeId, thread.identity.hostId, thread.identity.moteId,
    spaceId, zoneId, expectedResource.hostId, expectedResource.workspaceId, expectedResource.workspacePath])
}
function promptRuntime(attempt: Pick<PromptAttempt, 'originalRuntimeId' | 'request' | 'manualInput'>) {
  return attempt.manualInput?.runtimeId ?? attempt.request?.runtimeId ?? attempt.originalRuntimeId
}
function exactMemberPromptScope(source: AgentInputMoteSource, hostId: string, sessionId: string, runtimeId: string): string {
  return JSON.stringify(['mote-member', runtimeId, hostId, sessionId, source.spaceId, source.zoneId, source.tabId, source.regionId])
}
function promptIntentScopes(key: string, attempt: PromptAttempt): string[] {
  const runtimeId = promptRuntime(attempt)
  const main = attempt.mainThread ?? attempt.moteMain
  if (main && !runtimeId) return ['unconfirmed-main']
  if (attempt.mainThread && runtimeId) return [mobileMainThreadScope(attempt.mainThread, runtimeId)]
  if (attempt.moteMain && runtimeId) {
    const { target, reference } = attempt.moteMain
    const source = { spaceId: target.spaceId, zoneId: target.zoneId, tabId: reference.tabId, regionId: reference.regionId }
    return [mobileMainThreadScope(attempt.moteMain, runtimeId),
      exactMemberPromptScope(source, reference.hostId, reference.sessionId, runtimeId)]
  }
  try {
    const parts: unknown = JSON.parse(key)
    if (Array.isArray(parts) && parts.length === 3 && (parts[0] === 'retained-prompt' || parts[0] === 'refused-prompt')) {
      return [retainedPromptScope(parts[1])]
    }
  } catch { /* A historical opaque key remains readable by exact key. */ }
  return []
}
function retainedPromptScope(sessionId: string | null): string {
  return JSON.stringify(['session', sessionId])
}
type PromptReadScope = {
  draftKey: string; sessionId: string | null; runtimeId: string | undefined; threadScope: string | undefined
  memberSource: AgentInputMoteSource | undefined; memberHost: string | undefined
}
function exactMainAttemptVisible(attempt: Pick<PromptAttempt, 'moteMain' | 'originalRuntimeId' | 'request' | 'manualInput'>, scope: PromptReadScope): boolean {
  const main = attempt.moteMain
  if (!main) return true
  const runtimeId = promptRuntime(attempt)
  if (!runtimeId) return false
  if (scope.threadScope === mobileMainThreadScope(main, runtimeId)) return true
  const source = scope.memberSource
  return Boolean(source && runtimeId === scope.runtimeId && main.reference.hostId === scope.memberHost &&
    main.reference.sessionId === scope.sessionId && main.target.spaceId === source.spaceId && main.target.zoneId === source.zoneId &&
    main.reference.tabId === source.tabId && main.reference.regionId === source.regionId)
}
export function mobilePromptConflictVisible(conflict: ConversationConflict, keys: readonly string[], scope: PromptReadScope): boolean {
  // Answer copies are projected by the original conversation frame, never by a matching composer key.
  if (conflict.bucket === 'questionDrafts' || conflict.bucket === 'questions') return false
  const value = conflict.value
  if (conflict.bucket === 'attempts' && typeof value === 'object') {
    if ('mainThread' in value && value.mainThread) {
      return Boolean(scope.threadScope && value.originalRuntimeId && mobileMainThreadScope(value.mainThread, value.originalRuntimeId) === scope.threadScope)
    }
    if ('moteMain' in value && value.moteMain && !exactMainAttemptVisible(value, scope)) return false
  }
  return keys.includes(conflict.key)
}
export function visiblePromptAttempts(attempts: SessionIntents<PromptAttempt>, scope: PromptReadScope, submissionId?: string): Array<[string, PromptAttempt]> {
  const { draftKey, sessionId, runtimeId, threadScope } = scope
  const result = new Map<string, PromptAttempt>(threadScope ? attempts.forSession(threadScope) : [])
  const { memberSource, memberHost } = scope
  if (memberSource && memberHost && sessionId && runtimeId) {
    for (const [key, original] of attempts.forSession(exactMemberPromptScope(memberSource, memberHost, sessionId, runtimeId))) {
      result.set(key, original)
    }
  }
  if (!attempts.hasScope(draftKey)) {
    const active = attempts.get(draftKey)
    if (active) result.set(draftKey, active)
  }
  const scopedSession = draftKey !== JSON.stringify(['draft', sessionId])
  // A pushed receipt names its operation. Avoid walking unrelated retained history.
  const candidates = submissionId === undefined ? undefined : [
    JSON.stringify(['retained-prompt', sessionId, submissionId]), JSON.stringify(['refused-prompt', sessionId, submissionId])
  ]
  for (const [key, original] of attempts.forSession(retainedPromptScope(sessionId), candidates)) {
    const originalRuntime = promptRuntime(original)
    if (scopedSession && (!runtimeId || originalRuntime !== runtimeId)) continue
    if (runtimeId && originalRuntime && originalRuntime !== runtimeId) continue
    result.set(key, original)
  }
  return [...result]
}

/** Device-owned drafts and original intent guards only. No credentials, message log or send queue. */
export function createLocalDrafts(storage?: () => Pick<Storage, 'getItem' | 'setItem'>) {
  const drafts = new Map<string, string>(), moteTextSources = new Map<string, string>(), attempts = new SessionIntents<PromptAttempt>(promptIntentScopes), responses = new SessionIntents<ResponseAttempt>(), questions = new SessionIntents<MobileQuestionReplyAttempt>(), questionDrafts = new Map<string, AgentSessionHistoryQuestionAnswer[]>()
  const attachmentDrafts = new SessionIntents<string>((_, encoded) => [readAttachmentDraft(encoded).sessionId])
  const textValues = { drafts, moteTextSources, attachmentDrafts }
  // The primary row stays authoritative for backups. The editing page keeps
  // its own retained version until it leaves the page, never adopting a peer's
  // primary text as the precondition for the next keystroke.
  const answerCopies = new Map<string, { index: number; value: AgentSessionHistoryQuestionAnswer[] }>()
  const questionDraft = (key: string) => answerCopies.get(key)?.value ?? questionDrafts.get(key)
  const liveCopies = new Map<string, { index: number; value: string }>()
  const interactionDraft = (key: string) => liveCopies.get(key)?.value ?? drafts.get(key)
  const answerBranch = {
    index: (key: string) => answerCopies.get(key)?.index ?? liveCopies.get(key)?.index,
    retain(key: string, index: number) {
      // Keep the latest edit, including typing queued behind the first conflict.
      if (isInteractionDraftKey(key)) {
        const value = interactionDraft(key)
        if (value !== undefined) liveCopies.set(key, { index, value })
        return
      }
      const value = questionDraft(key)
      if (value) answerCopies.set(key, { index, value })
    }
  }
  // A cold reader may only inspect an in-flight operation. Its display projection
  // must not become an edit during an unrelated save or an explicit backup.
  const projectedSending = new WeakSet<object>()
  function storedPhase<Phase extends string>(intent: { phase: Phase }): Phase | 'sending' {
    if (intent.phase !== 'unknown') projectedSending.delete(intent)
    return projectedSending.has(intent) ? 'sending' : intent.phase
  }
  function restoreOperation<T extends { phase: string }>(value: T): T {
    if (value.phase === 'sending') {
      value.phase = 'unknown'
      projectedSending.add(value)
    }
    return value
  }
  const owner = getDeviceWorkface(storage)
  // Reading a directory alone should not scan the delivery backlog.
  let diagnostics: ClientDeliveryDiagnostics | undefined
  const state = { get diagnostics() { return diagnostics ??= new ClientDeliveryDiagnostics() },
    // A retained operation belongs to the record opened by this page, even if
    // another page has already replaced the device record before the click.
    isOriginalRecord: () => owner.recordIdentity() === recordId,
    drafts, moteTextSources, attachmentDrafts, saveAttachmentDraft, savePrompt, saveReply, saveQuestionDraft, questionDraft, interactionDraft, saveInteractionDraft, questionDraftCopyIndex: answerBranch.index, attempts, responses, questions, questionDrafts, conflicts: [] as ConversationConflict[], canSave: true, notice: null as string | null, save, saveText, exportBackup, exportCommittedBackup: () => owner.exportCommittedBackup(exportBackup), unstoredDraftEdits, recordChanged: false,
    get saveIssue(): string | null { return owner.snapshotIssue() ?? (failed.size ? state.notice : null) },
    get hasUnconfirmedSave() { return pendingSaves > 0 || saveRevision !== durableRevision || unconfirmedFullRevision !== undefined || failed.size > 0 } }
  let baseline: DraftRecord = { version: 1, drafts: [], attempts: [], responses: [] }
  let durableBaseline = baseline
  let stopNotice: string | null = null
  const failed = new Map<string, ConversationEdit>()
  const snapshot = owner.snapshot()
  let originalRecord: DeviceWorkface = snapshot.record
  let recordId: string | null = null
  let saveRevision = 0, durableRevision = 0, pendingSaves = 0, fullReceipt = 0
  let unconfirmedFullRevision: number | undefined
  // Edit identity only: a late whole-save callback cannot replace a newer edit,
  // including an edit back to the same string. Durable data remains in the original baselines.
  const rowEdits = new Map<string, { bucket: ConversationEdit['bucket']; key: string; revision: number; acknowledged: number }>()
  try {
    if (snapshot.issue) {
      state.canSave = owner.canRetrySave()
      state.notice = '暂时读不到这台手机上的草稿，已存的记录尚未覆盖。当前草稿和未确认输入都还在，可以继续编辑和复制，恢复设备存储后再保存当前工作面。'
    }
    {
      originalRecord = snapshot.record
      const value = snapshot.record.conversation
      baseline = value
      durableBaseline = value
      recordId = snapshot.record.recordId ?? null
      state.conflicts = value.conflicts ?? []
      stopNotice = conversationStopNotice(value)
      state.notice ??= stopNotice
      const savedDrafts = value.drafts, savedAttempts = value.attempts, savedResponses = value.responses
      for (const [key, draft] of savedDrafts) drafts.set(key, draft as string)
      for (const [scope, key] of value.moteTextSources ?? []) moteTextSources.set(scope, key)
      for (const [key, encoded] of value.attachmentDrafts ?? []) attachmentDrafts.set(key, encoded)
      for (const [key, item] of savedAttempts) adoptRow('attempts', key, item)
      for (const [key, attempt] of value.questions ?? []) adoptRow('questions', key, attempt)
      for (const [key, answers] of value.questionDrafts ?? []) adoptRow('questionDrafts', key, answers)
      for (const [key, item] of savedResponses) adoptRow('responses', key, item)
    }
  } catch {
    state.canSave = false
    state.notice = '暂时读不到这台手机上的草稿，已存的记录尚未覆盖。可以继续编辑和复制，但修改只留在当前页面。请恢复设备存储后重新读取。'
  }
  function capturePrompt(intent: PromptAttempt, previous: Omit<PromptAttempt, 'message'> | undefined, key: string): Omit<PromptAttempt, 'message'> {
    const phase = storedPhase(intent)
    // Keep the comparison across a second reload only while that editor still
    // holds the same text. A completed Enter normally releases its body.
    const sameEditor = !intent.mainThread && drafts.get(intent.textSource?.key ?? key) === intent.draft
    const draft = phase === 'confirmed' && !intent.manualInput && !sameEditor ? '' : intent.draft
    if (previous) {
      const { message, inputReceipt, mainRecord, retryThreadRecovery, ...persistent } = intent
      persistent.draft = draft
      persistent.phase = phase
      if (sameConversationValue(previous, persistent)) return previous
    }
    return {
          operationId: intent.operationId, runId: intent.runId,
          draft, phase,
          ...(intent.textSource ? { textSource: structuredClone(intent.textSource) } : {}),
          ...(intent.admissionIntent ? { admissionIntent: structuredClone(intent.admissionIntent) } : {}),
          ...(intent.request ? { request: structuredClone(intent.request) } : {}), ...(intent.logId ? { logId: intent.logId } : {}),
          ...(intent.manualInput ? { manualInput: structuredClone(intent.manualInput) } : {}),
          ...(intent.moteSource ? { moteSource: structuredClone(intent.moteSource) } : {}),
          ...(intent.agentMuxNote === undefined ? {} : { agentMuxNote: intent.agentMuxNote }),
          ...(intent.mainThread ? { mainThread: structuredClone(intent.mainThread) } : {}),
          ...(intent.threadDraftReleased ? { threadDraftReleased: true as const } : {}),
          ...(intent.moteMain ? { moteMain: structuredClone(intent.moteMain) } : {}),
          ...(intent.inputRequested !== undefined ? { inputRequested: intent.inputRequested } : {}),
          ...(intent.originalRuntimeId !== undefined ? { originalRuntimeId: intent.originalRuntimeId } : {}),
          ...(intent.originalHostId !== undefined ? { originalHostId: intent.originalHostId } : {}),
          ...(intent.explicit !== undefined ? { explicit: intent.explicit } : {}),
          ...(intent.movedToDraft ? { movedToDraft: true as const } : {})
    }
  }
  function captureRows<Live, Saved>(values: Map<string, Live>, previous: Array<[string, Saved]> | undefined,
    capture: (item: Live, prior: Saved | undefined, key: string) => Saved): Array<[string, Saved]> {
    let rows: Array<[string, Saved]> | undefined, index = 0
    for (const [key, item] of values) {
      const prior = previous?.[index], value = capture(item, prior?.[0] === key ? prior[1] : undefined, key)
      if (prior?.[0] !== key || prior[1] !== value) rows ??= previous?.slice(0, index) ?? []
      rows?.push([key, value])
      index++
    }
    return rows ?? (previous?.length === index ? previous : previous?.slice(0, index) ?? [])
  }
  function captureObject<Value>(value: Value, prior?: Value): Value {
    return prior !== undefined && sameConversationValue(value, prior) ? prior : structuredClone(value)
  }
  function capturePromptRows() {
    return { drafts: captureRows(drafts, baseline.drafts, value => value),
      ...(moteTextSources.size ? { moteTextSources: [...moteTextSources] } : {}),
      ...(attachmentDrafts.size ? { attachmentDrafts: captureRows(attachmentDrafts, baseline.attachmentDrafts, value => value) } : {}),
      attempts: captureRows(attempts, baseline.attempts, capturePrompt) }
  }
  function storedQuestion(intent: MobileQuestionReplyAttempt): MobileQuestionReplyAttempt {
    const phase = storedPhase(intent)
    return phase === intent.phase ? intent : { ...intent, phase }
  }
  function serialize(): DraftRecord {
    return { version: 1, ...capturePromptRows(),
      responses: captureRows(responses, baseline.responses, (intent, prior) => captureObject({ phase: storedPhase(intent),
        ...(intent.original ? { original: intent.original } : {}) }, prior)),
      ...(questions.size ? { questions: captureRows(questions, baseline.questions, (intent, prior) => captureObject(storedQuestion(intent), prior)) } : {}),
      ...(questionDrafts.size ? { questionDrafts: captureRows(questionDrafts, baseline.questionDrafts, captureObject) } : {}) }
  }
  function unstoredDraftEdits(): UnstoredConversationDraft[] {
    const saved = new Map(durableBaseline.drafts)
    return [...drafts].flatMap(([key, next]) => next === saved.get(key) ? [] : [{ key, expected: saved.get(key), next }])
  }
  function changesSince(beforeRecord: DraftRecord, captured: Partial<DraftRecord>,
    buckets: readonly ConversationEdit['bucket'][] = conversationBuckets): ConversationEdit[] {
    const edits: ConversationEdit[] = []
    for (const bucket of buckets) {
      if (beforeRecord[bucket] === captured[bucket]) continue
      const before = new Map<string, ConversationValue>(beforeRecord[bucket] ?? []), after = new Map<string, ConversationValue>(captured[bucket] ?? [])
      for (const key of new Set([...before.keys(), ...after.keys()])) {
        const expected = before.get(key), next = after.get(key)
        if (!sameConversationValue(expected, next)) edits.push({ bucket, key, expected, next,
          ...(bucket === 'questionDrafts' && answerCopies.has(key) || bucket === 'drafts' && liveCopies.has(key) ? { answerCopy: answerBranch.index(key)! } : {}) })
      }
    }
    return edits
  }
  function exportBackup(): string {
    return owner.exportConversationBackup({ ...originalRecord, conversation: durableBaseline }, changesSince(durableBaseline, serialize()))
  }
  function save(requirement?: 'durable'): Promise<boolean> {
    const captured = serialize(), revision = ++saveRevision, expectedRecordId = recordId
    const edits = changesSince(baseline, captured)
    const retry = edits.length > 0 || pendingSaves === 0 || failed.size > 0
    baseline = captured
    unconfirmedFullRevision = revision
    let operation: Promise<ConversationCommit>
    try { operation = owner.editConversation(edits, recordId, false, { failed, retry, baseline: durableBaseline, answerBranch }) } catch (error) { operation = Promise.reject(error) }
    return acknowledge(operation, revision, expectedRecordId, saved => {
      if (revision < fullReceipt) return
      fullReceipt = revision
      const differences = changesSince(captured, saved)
      if (differences.length) {
        const current = serialize()
        for (const { bucket, key, expected, next: value } of differences) {
          const row = rowEdits.get(bucket + ':' + key)
          if (row && row.acknowledged <= revision) row.acknowledged = revision
          if (row && row.revision > revision) continue
          const local = current[bucket]?.find(([id]) => id === key)?.[1]
          if (!sameConversationValue(local, expected)) continue
          adoptRow(bucket, key, value)
        }
      }
      let durable = saved
      for (const row of rowEdits.values()) if (row.acknowledged > revision) {
        durable = withRow(durable, row.bucket, row.key, durableBaseline[row.bucket]?.find(([key]) => key === row.key)?.[1])
      }
      if (durable.attempts !== durableBaseline.attempts) stopNotice = conversationStopNotice(durable)
      durableBaseline = durable
      if (revision === unconfirmedFullRevision || revision === saveRevision) adoptFullBaseline(revision)
    }, requirement)
  }
  function adoptRow(bucket: ConversationEdit['bucket'], key: string, value: ConversationValue | undefined) {
    if (isTextBucket(bucket)) {
      if (value === undefined) textValues[bucket].delete(key)
      else textValues[bucket].set(key, value as string)
    } else if (bucket === 'attempts') {
      if (value === undefined) attempts.delete(key)
      else {
        const intent = structuredClone(value) as Omit<PromptAttempt, 'message'>, live = attempts.get(key)
        const phase = intent.phase === 'sending' ? 'unknown' : intent.phase
        const wasConfirmed = live?.phase === 'confirmed'
        if (live && intent.phase === 'confirmed' && adoptConfirmedPrompt(live, capturePrompt(live, undefined, key), intent)) {
          if (!wasConfirmed) {
            // A previously observed wait cannot remain actionable once another
            // page has confirmed this submission. Its stop reference is retained.
            delete live.inputReceipt
            live.message = restoredMessage(phase)
          }
        } else attempts.set(key, restoreOperation({ ...intent, message: restoredMessage(phase) }))
      }
    } else if (bucket === 'questions') {
      if (value === undefined) questions.delete(key)
      else questions.set(key, restoreOperation(structuredClone(value) as MobileQuestionReplyAttempt))
    } else if (bucket === 'questionDrafts') {
      if (value === undefined) questionDrafts.delete(key)
      else questionDrafts.set(key, structuredClone(value) as AgentSessionHistoryQuestionAnswer[])
    } else {
      if (value === undefined) responses.delete(key)
      else { const intent = structuredClone(value) as ResponseAttempt, phase = intent.phase === 'sending' ? 'unknown' : intent.phase; responses.set(key, restoreOperation({ ...intent, message: restoredMessage(phase, true) })) }
    }
  }
  function adoptFullBaseline(revision: number) {
    // A newer queued edit already owns its delta. An older full ACK must not
    // make a subsequent save capture that delta again, even on a failed retry.
    let next = durableBaseline
    for (const row of rowEdits.values()) if (row.revision > revision && row.acknowledged < row.revision) {
      next = withRow(next, row.bucket, row.key, baseline[row.bucket]?.find(([key]) => key === row.key)?.[1])
    }
    baseline = next
  }
  /** A text edit owns these exact keys, not a snapshot of other input intents. */
  function saveText(key: string, expected: string | undefined, source?: { key: string; expected: string | undefined; next: string }): Promise<boolean> {
    return saveRows([{ bucket: 'drafts', key, expected, next: drafts.get(key) },
      ...(source ? [{ bucket: 'moteTextSources' as const, ...source }] : [])])
  }
  function saveAttachmentDraft(key: string, expected: string | undefined, next: string | undefined) {
    if (next === undefined) attachmentDrafts.delete(key)
    else attachmentDrafts.set(key, next)
    return saveRows([{ bucket: 'attachmentDrafts', key, expected, next }], 'durable')
  }
  function replyValue(bucket: 'questions' | 'responses' | 'questionDrafts', key: string) {
    if (bucket === 'questions') {
      const intent = questions.get(key)
      return intent && storedQuestion(intent)
    }
    if (bucket === 'questionDrafts') return questionDrafts.get(key)
    const response = responses.get(key)
    return response && { phase: storedPhase(response), ...(response.original ? { original: response.original } : {}) }
  }
  // Retain exactly this operation. A failed save elsewhere is neither retried nor acknowledged.
  function saveReply(bucket: 'questions' | 'responses' | 'questionDrafts', key: string) {
    const value = replyValue(bucket, key)
    if (!value) return Promise.resolve(false)
    const expected = baseline[bucket]?.find(([id]) => id === key)?.[1]
    const edits: ConversationEdit[] = [{ bucket, key, expected, next: structuredClone(value) }]
    if (bucket === 'responses') {
      const attempt = responses.get(key)
      const released = attempt && answeredDraft(attempt)
      if (released) {
        drafts.delete(released.key)
        edits.push(released)
      }
    }
    return saveRows(edits, 'durable')
  }
  // Only a matched Core receipt confirms a write. Release the identical primary
  // draft with that response, leaving a newer edit or another page's copy intact.
  function answeredDraft(attempt: ResponseAttempt): ConversationEdit | undefined {
    if (attempt.phase !== 'confirmed' || !attempt.receipt || !attempt.original) return
    const { input, runtimeId, hostId } = attempt.original
    const { expectedRequest: request, response } = input
    if (!runtimeId || request.kind !== 'question' || response.kind !== 'question' || response.outcome !== 'answered' ||
        request.evidence.run?.runId !== input.expectedRun.runId || request.agentSessionId !== input.agentSessionId) return
    const key = interactionDraftKey(request, runtimeId, hostId), expected = drafts.get(key)
    if (expected === undefined || liveCopies.has(key)) return
    const answers = readInteractionDraft(request, expected)
    if (!answers?.size) return
    const sent = new Map(response.answers.map(answer => [answer.questionId, answer]))
    if (!draftMatchesAnswers(answers, sent)) return
    return { bucket: 'drafts', key, expected, next: undefined }
  }
  function saveInteractionDraft(key: string, next: string) {
    const expected = interactionDraft(key), copy = liveCopies.get(key)
    if (copy) copy.value = next
    drafts.set(key, next)
    return saveRows([{ bucket: 'drafts', key, expected, next, ...(copy ? { answerCopy: copy.index } : {}) }], 'durable')
  }
  function saveQuestionDraft(key: string, answers: AgentSessionHistoryQuestionAnswer[]) {
    const expected = questionDraft(key), next = structuredClone(answers)
    const copy = answerCopies.get(key)
    if (copy) copy.value = next
    questionDrafts.set(key, next)
    return saveRows([{ bucket: 'questionDrafts', key, expected, next, ...(copy ? { answerCopy: copy.index } : {}) }], 'durable')
  }
  // The outgoing intent, any retained predecessor and its text/attachments
  // move together. A failed answer edit in another bucket stays pending.
  function savePrompt(requirement?: 'durable', selected?: PromptAttempt) {
    const rows = capturePromptRows()
    const edits = changesSince(baseline, rows, ['drafts', 'attempts', 'moteTextSources', 'attachmentDrafts'])
    // An unchanged retry may still owe the original write or have a new owner
    // in another tab. Always compare its selected row under the device lock.
    if (selected) {
      const row = rows.attempts.find(([key]) => attempts.get(key) === selected)
      if (!row) return Promise.resolve(false)
      const [key, next] = row
      if (!edits.some(edit => edit.bucket === 'attempts' && edit.key === key)) {
        edits.push({ bucket: 'attempts', key, expected: next, next })
      }
    }
    return saveRows(edits, requirement)
  }
  function saveRows(edits: ConversationEdit[], requirement?: 'durable') {
    const revision = ++saveRevision, expectedRecordId = recordId
    for (const edit of edits) {
      baseline = withRow(baseline, edit.bucket, edit.key, edit.next)
      const address = edit.bucket + ':' + edit.key, previous = rowEdits.get(address)
      if (previous) previous.revision = revision
      else rowEdits.set(address, { bucket: edit.bucket, key: edit.key, revision, acknowledged: 0 })
    }
    let operation: Promise<ConversationCommit>
    try { operation = owner.editConversation(edits, recordId, true, { failed, retry: true, baseline: durableBaseline, answerBranch }) } catch (error) { operation = Promise.reject(error) }
    return acknowledge(operation, revision, expectedRecordId, saved => {
      for (const edit of edits) {
        const row = rowEdits.get(edit.bucket + ':' + edit.key)!
        if (row.acknowledged > revision || fullReceipt > revision) continue
        const value = saved[edit.bucket]?.find(([key]) => key === edit.key)?.[1]
        row.acknowledged = revision
        durableBaseline = withRow(durableBaseline, edit.bucket, edit.key, value)
        const prompt = edit.bucket === 'attempts' ? attempts.get(edit.key) : undefined
        const current = edit.bucket === 'attempts' ? prompt && capturePrompt(prompt, undefined, edit.key)
          : isTextBucket(edit.bucket) ? textValues[edit.bucket].get(edit.key) : replyValue(edit.bucket, edit.key)
        if (row.revision !== revision || !sameConversationValue(current, edit.next)) continue
        baseline = withRow(baseline, edit.bucket, edit.key, value)
        if (!sameConversationValue(value, edit.next)) adoptRow(edit.bucket, edit.key, value)
      }
    }, requirement)
  }
  function withRow(record: DraftRecord, bucket: ConversationEdit['bucket'], key: string, value: ConversationValue | undefined): DraftRecord {
    if (record[bucket]?.find(([id]) => id === key)?.[1] === value) return record
    const others = (record[bucket] ?? []).filter(([id]) => id !== key)
    return { ...record, [bucket]: value === undefined ? others : [...others, [key, value]] }
  }
  function acknowledge(operation: Promise<ConversationCommit>, revision: number, expectedRecordId: string | null,
    adopt: (saved: DraftRecord) => void, requirement?: 'durable'): Promise<boolean> {
    pendingSaves++
    return operation.then(committed => {
      if (committed.recordId !== expectedRecordId || owner.recordIdentity() !== expectedRecordId) {
        throw new DeviceWorkfaceRecordChangedError('这台手机上的工作面已被替换，这次保存结果没有写入。')
      }
      if (committed.unconfirmed) return requirement !== 'durable'
      const saved = committed.conversation
      const currentReceipt = revision >= durableRevision
      adopt(saved)
      if (currentReceipt) state.conflicts = saved.conflicts ?? []
      durableRevision = Math.max(durableRevision, revision)
      if (revision === unconfirmedFullRevision) unconfirmedFullRevision = undefined
      if (durableRevision === saveRevision && unconfirmedFullRevision === undefined && !failed.size) {
        state.canSave = true
        state.recordChanged = false
        state.notice = state.conflicts.length ? '另一个页面更新了同一条记录，两份正文都已保留。请核对保留的内容，不会自动重发。' : stopNotice
      }
      return true
    }).catch(error => {
      // Keep the exact original as the next merge baseline when only its synchronous view failed.
      if (error instanceof DeviceProjectionError) {
        const committed: ConversationCommit = error.committed
        if (committed.recordId === expectedRecordId) adopt(committed.conversation)
      }
      const issue = owner.snapshotIssue()
      if (revision < fullReceipt) return requirement !== 'durable' && !(error instanceof DeviceWorkfaceRecordChangedError)
      if (revision === unconfirmedFullRevision && !failed.size) adoptFullBaseline(revision)
      state.recordChanged = error instanceof DeviceWorkfaceRecordChangedError
      state.canSave = !state.recordChanged && owner.canRetrySave()
      state.notice = error instanceof DeviceWorkfaceRecordChangedError || error instanceof DeviceConversationCapacityError ? error.message : issue ?? '草稿暂时存不到这台手机上，先前记录仍保留。可以继续编辑和发送，但新草稿只留在当前页面。请恢复设备存储后重试保存。'
      return requirement !== 'durable' && !(error instanceof DeviceWorkfaceRecordChangedError)
    }).finally(() => {
      if (--pendingSaves === 0) rowEdits.clear()
    })
  }
  return state
}
