import { MOTE_INPUT_GUIDANCE } from '@agentmux/core/mote-input-source'
import { useEffect, useMemo, useRef, useState } from 'react'
import { mobileCapability, type MobileConversationClient } from './mobile-conversation-client'
import { isHostedAgentSessionSummary } from '@agentmux/core/hosted'
import { classifyInputFailure, type EnterRefusal, type InputFailureOutcome } from '@agentmux/core/input-outcome'
import { sessionInputGroupId } from '@agentmux/core/conversation'
import type { AgentInputMoteSource, AgentInputSubmissionReceipt, AgentMuxAgentSession, AgentTimelineSnapshot } from '@agentmux/core'
import { randomClientRequestId } from '@agentmux/core/relay-hosted'
import { agentPromptCondition, agentPromptNotApplied, optionalInputEpoch, validateAgentPromptCondition } from '@agentmux/core/prompt-condition'
import { parseAgentInputSubmissionReceipt } from '@agentmux/core/agent-input-receipt'
import { expandSemanticReferences } from '@agentmux/client-ui/composer-semantic-reference'
import { pendingMainInputMessage } from '@agentmux/client-ui/message-delivery-presentation'
import { canWakeOwnedInput, isOriginalInputWaitStopped, originalInputAcceptance, originalInputCanRejoin, originalInputDeliveryConfirmed, projectInputReceipt, sameOriginalInputWait } from '@agentmux/core/input-receipt-projection'
import { mobileDiagnosticOwner, syncMobileDeliveryDiagnostics } from './mobile-delivery-diagnostics'
import { startDeliveryAttempt, type DeliveryAttemptSeed } from '@agentmux/client-ui/delivery-diagnostics'
import { errorMessage } from './delivery'
import { mobileMainThreadScope, mobileManualInputKey, mobilePromptConflictVisible, visiblePromptAttempts, type createLocalDrafts, type PromptAttempt } from './local-drafts'
import type { MobileConnection } from './use-hosted-conversation'
import { readMobileConversationSession, type MobileConversationMetadata } from './mobile-conversation-session'
import type { ConfirmedAttachmentPrompt } from './attachments'
import type { MobileTextDraft } from './mote-composer'
import { useMobileWebDispatchedOperations, useMobileWebUpdatePendingAction } from '../mobile-web/update-safety'
import { getDeviceWorkface, sameConversationValue, type AttachmentDraft } from '../recovery/device-workface'
import { sameMotePreferencesTarget, sameMoteQuickDefaults } from '@agentmux/core/mote-preferences'
import { agentPromptSubmissionOutcome, moteThreadLaunchReceipt, parseMoteDialogueResult, sameMoteDialogue, type MoteDialogueInputInspection, type MoteDialogueInputRoute } from '@agentmux/core/mote-dialogue'
import { inspectMobileMoteMain, promptWaitControl, submitMobileMoteMain, type MobileMoteMainInput, type MobileMoteRolloverQuery } from './mote-main-input'

class MainPromptNotApplied extends Error {}

// This belongs to a live, exact attempt. A restored draft or a diagnostic
// alone cannot authorize replacement of a dispatched operation.
const refusedEnter = new WeakMap<PromptAttempt, EnterRefusal>()
const enterReaders = new WeakMap<PromptAttempt, Set<() => void>>()

/** Decide from the original attempt and Core receipt whether only a read is justified. */
export function originalMainQuestionNotStarted(original: PromptAttempt): boolean {
  return original.retryThreadRecovery === true && Boolean(original.mainThread) || original.inputRequested === false && Boolean(original.mainThread || original.moteMain && original.explicit === true &&
    original.runId === null && !original.request && !original.manualInput && !original.inputReceipt)
}

export function originalPromptNeedsCheck(original: PromptAttempt): boolean {
  if (!original.manualInput || original.phase === 'confirmed') return false
  const receipt = original.inputReceipt
  return receipt ? receipt.persistence !== 'confirmed' || receipt.status === 'unknown' && !originalInputCanRejoin(receipt)
    : original.phase === 'unknown' && original.inputRequested !== false
}

// The composer previews the same first matching operation that Submit will
// select again from live attempts, including an older retained draft.
function unresolvedPrompt(entries: [string, PromptAttempt][], body: string, ownsThreadTextEdit?: (value: PromptAttempt) => boolean) {
  let expanded: string | undefined
  return entries.find(([, value]) =>
    (ownsThreadTextEdit ? Boolean(value.mainThread || value.moteMain) && ownsThreadTextEdit(value) : !value.mainThread) &&
    !value.movedToDraft && value.phase === 'unknown' &&
    (value.draft === body || expandSemanticReferences(value.draft) === (expanded ??= expandSemanticReferences(body))))
}

function originalWaitStatus(original: PromptAttempt) {
  const receipt = original.inputReceipt
  if (receipt?.status === 'waiting' && isOriginalInputWaitStopped(receipt, promptWaitControl(original).stopReceipt)) return 'stopped'
  return receipt?.status
}

function promptSelection(original: PromptAttempt) {
  const receipt = original.inputReceipt, status = originalWaitStatus(original)
  return JSON.stringify([original.operationId, original.originalHostId, receipt?.key.agentSessionId, receipt?.key.expectedRun.runId,
    receipt?.key.attemptId, receipt?.ref.waitGeneration, status, receipt?.persistence,
    status === 'stopped' ? null : receipt?.continuation, originalInputAcceptance(receipt)])
}

function matchesThreadExecution(execution: MobileConversationClient, runtimeId: string | null, hostId: string, sessionId: string) {
  const owner = execution.runtimeOwnerIdentity?.()
  if (!owner || owner.availability === 'unverified' || runtimeId !== null && owner.runtimeId !== runtimeId) return false
  let cached: AgentMuxAgentSession | undefined, nativeHost = owner.ctxmux?.hostId
  try { cached = execution.agentSession?.(sessionId) } catch {}
  try { nativeHost ??= execution.runtimeIdentity?.().hostId } catch {}
  if (cached && (cached.agentSessionId !== sessionId || cached.hostId !== hostId)) return false
  if (nativeHost && hostId !== 'local' && nativeHost !== hostId) return false
  return runtimeId !== null || nativeHost === hostId || cached?.hostId === hostId
}

function dispatchedPromptIdentity(original: PromptAttempt): string {
  const input = original.manualInput
  return JSON.stringify([original.operationId, original.runId, original.draft, original.originalRuntimeId,
    original.originalHostId, original.explicit, original.request, original.moteSource, original.agentMuxNote, original.moteMain,
    original.mainThread && [original.mainThread.identity, original.mainThread.target],
    input && [input.agentSessionId, input.expectedRun, input.inputEpoch, input.runtimeId], original.textSource, original.admissionIntent])
}

function originalPromptRequest(session: AgentMuxAgentSession | null | undefined, agentSessionId: string | null,
  attempt: PromptAttempt | undefined) {
  if (attempt?.request && attempt.phase !== 'sending' && attempt.phase !== 'confirmed' && attempt.operationId && attempt.draft.trim()) {
    const saved = attempt.request
    if (!session || session.agentSessionId !== agentSessionId || session.run.runId !== attempt.runId ||
      attempt.originalHostId && session.hostId !== attempt.originalHostId) return undefined
    const condition = validateAgentPromptCondition(saved.condition)
    return { agentSessionId: session.agentSessionId, operationId: attempt.operationId, ...condition,
      prompt: expandSemanticReferences(attempt.draft), authorHuman: true as const, execution: saved.execution,
      ...(attempt.moteSource ? { moteSource: structuredClone(attempt.moteSource) } : {}),
      ...(attempt.agentMuxNote === undefined ? {} : { agentMuxNote: attempt.agentMuxNote }),
      ...(saved.explicit ? { allowUncertainTurn: true as const } : {}) }
  }
  const admission = session?.promptCompletionAdmission, intent = admission?.intent, message = intent?.message
  // The frozen wire is owned by Core; compare the original producer facts separately.
  if (!session || session.agentSessionId !== agentSessionId || !attempt || attempt.phase !== 'unknown'
    || !attempt.operationId || !attempt.runId || session.run.runId !== attempt.runId
    || admission?.submissionId !== attempt.operationId || admission.notApplied === true
    || intent?.run.runId !== attempt.runId || !attempt.draft.trim()
    || message?.userContent !== expandSemanticReferences(attempt.draft)
    || message.authorHuman !== true || message.authorAgentSessionId !== undefined
    || message.systemContext !== (attempt.agentMuxNote?.trim() ? attempt.agentMuxNote : undefined)
    || (intent.execution !== 'default' && intent.execution !== 'immediate')) return undefined
  // The Host supplies this call's authenticated device; Core checks it against the original message.
  return { agentSessionId: session.agentSessionId, operationId: attempt.operationId, expectedRun: { ...intent.run },
    afterSubmissionId: attempt.operationId, prompt: message.userContent, authorHuman: true as const, execution: intent.execution,
    ...(attempt.moteSource ? { moteSource: structuredClone(attempt.moteSource) } : {}),
    ...(attempt.agentMuxNote === undefined ? {} : { agentMuxNote: attempt.agentMuxNote }),
    ...(intent.execution === 'immediate' ? { allowUncertainTurn: true } : {}) }
}
function isRegularEnter(attempt: PromptAttempt) {
  return !attempt.moteMain && !attempt.mainThread && attempt.request?.execution === 'default' && !attempt.request.explicit
}

function freezeManualInput(session: AgentMuxAgentSession, source: MobileConversationClient): NonNullable<PromptAttempt['manualInput']> {
  return { agentSessionId: session.agentSessionId, expectedRun: { ...session.run }, ...optionalInputEpoch(session.inputEpoch),
    runtimeId: source.runtimeOwnerIdentity?.()?.runtimeId ?? null }
}

function sameUnclaimedTarget(original: PromptAttempt, selected: AgentMuxAgentSession | null, target: AgentMuxAgentSession) {
  return selected?.agentSessionId === target.agentSessionId && selected.hostId === target.hostId &&
    selected.run.runId === target.run.runId && original.originalHostId === target.hostId && original.runId === target.run.runId &&
    original.request?.condition.inputEpoch === target.inputEpoch &&
    target.promptCompletionAdmission?.submissionId !== original.operationId && target.terminalPromptSubmission?.submissionId !== original.operationId
}

function originalPromptRefused(session: AgentMuxAgentSession | null | undefined, agentSessionId: string | null,
  attempt: PromptAttempt | undefined, runtimeId: string | null | undefined): boolean {
  if (attempt?.moteMain && attempt.mainRecord) return agentPromptSubmissionOutcome(attempt.mainRecord) === 'not-applied'
  if (attempt?.manualInput && attempt.inputReceipt?.persistence === 'confirmed' && attempt.inputReceipt.status === 'not-applied') return session?.agentSessionId === agentSessionId &&
    session.run.runId === attempt.manualInput.expectedRun.runId && session.hostId === attempt.originalHostId &&
    Boolean(runtimeId && runtimeId === attempt.manualInput.runtimeId)
  const request = attempt?.request, originalRuntime = request?.runtimeId ?? attempt?.originalRuntimeId
  if (!session || !attempt || attempt.inputRequested !== true || !request || !originalRuntime || originalRuntime !== runtimeId
    || session.agentSessionId !== agentSessionId || !attempt.originalHostId || session.hostId !== attempt.originalHostId
    || request.condition.expectedRun.runId !== attempt.runId || session.run.runId !== attempt.runId) return false
  const fact = agentPromptNotApplied(session)
  return fact?.submissionId === attempt.operationId && fact.run.runId === attempt.runId
}
function retainedPromptKey(sessionId: string | null, operationId: string): string {
  return JSON.stringify(['retained-prompt', sessionId, operationId])
}
type MobilePromptControllerOptions = {
  local: ReturnType<typeof createLocalDrafts>
  textDraft?: MobileTextDraft | undefined
  isTextTargetCurrent?: (() => boolean) | undefined
  client: MobileConversationClient | null
  agentSessionId: string | null
  draftScope?: string | undefined
  moteSource?: AgentInputMoteSource | undefined
  moteThreadClient?: MobileConversationClient | null
  moteMain?: MobileMoteMainInput | undefined
  moteMainIssue?: string | undefined
  moteDirectAgent?: boolean | undefined
  threadNavigationRevision?: (() => number) | undefined
  onThreadSetup?: (reference: import('@agentmux/core/mote-preferences').MoteDefaultConversation) => void
  onRolloverRequired?: ((query: MobileMoteRolloverQuery) => void) | undefined
  session: AgentMuxAgentSession | null
  sessionState?: MobileConversationMetadata['state']
  timeline: AgentTimelineSnapshot | null
  connection: MobileConnection
  disconnected: boolean
  visible: boolean
  refresh: (includeMetadata?: boolean) => Promise<unknown>
}
export type MobilePromptPreparation = {
  selection?: Omit<AttachmentDraft, 'body'>
  prepare(body: string): Promise<string>
  /** Stop only this undispatched preparation; an original upload already requested is retained. */
  cancel?(): void
  /** Called only after the complete original message has been retained. */
  commit(): Promise<void>
}

const actionNames = { check: '核对', wake: '接回', resume: '恢复', stop: '停止', retry: '重试' }
type PendingInputAction = { kind: keyof typeof actionNames; selection: string; cancelled: boolean; dispatched: boolean; saving: boolean; allowUpdate: () => void }

/** Coordinates original device intents with Core; local-drafts remains the durable owner. */
export function useMobilePromptController({ local, textDraft, isTextTargetCurrent, client, agentSessionId, draftScope, moteSource, moteThreadClient, moteMain, moteMainIssue, moteDirectAgent, onRolloverRequired, onThreadSetup, threadNavigationRevision, session, sessionState, timeline, connection,
  disconnected, visible, refresh }: MobilePromptControllerOptions) {
  const draftKey = JSON.stringify(['draft', draftScope ?? agentSessionId])
  const textDraftKey = textDraft?.key ?? draftKey, textDrafts = textDraft?.local.drafts ?? local.drafts
  // Each asynchronous producer retains the maps of its original device record.
  const drafts = useMemo(() => ({ current: local.drafts }), [local])
  const attempts = useMemo(() => ({ current: local.attempts }), [local])
  const diagnostics = local.diagnostics
  const [revision, redraw] = useState(0)
  const protectUpdate = useMobileWebUpdatePendingAction()
  const dispatched = useMobileWebDispatchedOperations()
  const preparingKeys = useRef(new Map<string, { cancelled: boolean; retaining: boolean; cancel?: (() => void) | undefined }>())
  const pendingActions = useRef({ retry: new WeakMap<PromptAttempt, PendingInputAction>(), stop: new WeakMap<PromptAttempt, PendingInputAction>() })
  // A read can leave the receipt unchanged. Acknowledge the tap locally,
  // without recording a new delivery state or persisting check history.
  const lastCheck = useRef<{ visit: object; selection: string; label: string } | null>(null)
  const threadExecutions = useRef(new WeakMap<PromptAttempt, string | null>())
  const pendingThreadEvents = useRef(new WeakMap<PromptAttempt, Map<string, Set<MobileConversationClient>>>())
  const onThreadRoute = useRef<((original: PromptAttempt, route: MoteDialogueInputRoute) => void) | null>(null)
  const [preparationIssue, setPreparationIssue] = useState<{ client: MobileConversationClient | null; sessionId: string | null; message: string; detail?: string } | null>(null)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const threadClient = moteThreadClient ?? client
  const thread = moteDirectAgent === false && moteMain ? { target: moteMain.target, identity: moteMain.identity } : undefined
  const threadRuntimeId = threadClient?.runtimeOwnerIdentity?.()?.runtimeId
  const threadScope = thread && threadRuntimeId ? mobileMainThreadScope(thread, threadRuntimeId) : undefined
  const runtimeId = client?.runtimeOwnerIdentity?.()?.runtimeId
  const available = Boolean(client && agentSessionId && connection.state === 'connected' && !disconnected && sessionState !== 'retired' && sessionState !== 'deleted')
  const visit = useMemo(() => ({}), [threadClient, threadScope, agentSessionId, visible, local])
  const current = useRef({ client, threadClient, agentSessionId, visible, available, onRolloverRequired, onThreadSetup, visit, moteSource })
  current.current = { client, threadClient, agentSessionId, visible, available, onRolloverRequired, onThreadSetup, visit, moteSource }
  const captureThreadVisit = () => {
    const revision = threadNavigationRevision?.(), recordId = getDeviceWorkface().recordIdentity()
    return () => current.current.visit === visit && current.current.visible &&
      threadNavigationRevision?.() === revision && getDeviceWorkface().recordIdentity() === recordId
  }
  const memberSource = useMemo(() => moteSource, [moteSource?.spaceId, moteSource?.zoneId, moteSource?.tabId, moteSource?.regionId])
  const memberHost = memberSource ? session?.hostId : undefined
  const scope = { draftKey, sessionId: agentSessionId, runtimeId, threadScope, memberSource, memberHost }
  // A replaced Enter is still readable in the mailbox, never a second write
  // alongside the new operation, including after the device reopens.
  const actionable = ([key, original]: [string, PromptAttempt]) =>
    !isRegularEnter(original) || key !== JSON.stringify(['refused-prompt', agentSessionId, original.operationId])
  const scopedAttempts = (submissionId?: string) => visiblePromptAttempts(attempts.current, scope, submissionId).filter(actionable)
  const scopedAttempt = (key: string) => scopedAttempts().find(([candidate]) => candidate === key)?.[1]
  // The same mounted editor can visit several Sessions while an earlier receipt is pending.
  // Only edits in its own draft slot invalidate the producer, including edits back to identical text.
  const revisions = useMemo(() => new Map<string, number>(), [local])
  const draftEdits = textDraft?.edits ?? {
    get current() { return revisions.get(draftKey) ?? 0 },
    set current(value: number) { revisions.set(draftKey, value) }
  }
  const producers = useRef(new WeakMap<PromptAttempt, { key: string; revision: number; visit: object; cleared?: boolean }>())
  const draft = textDrafts.get(textDraftKey) ?? ''
  const sessionAttempts = visiblePromptAttempts(attempts.current, scope)
  const allAttempts = sessionAttempts.filter(actionable)
  const draftAttempt = allAttempts.find(([key]) => key === draftKey)
  const exactAttempt = draftAttempt?.[1]
  const visibleThreads = useRef(new Map<string, [string, PromptAttempt]>())
  const pendingThreads = new Map<string, [string, PromptAttempt]>()
  let latestThreadAttempt: [string, PromptAttempt] | undefined
  for (const entry of allAttempts) {
    const original = entry[1]
    if (!original.mainThread) continue
    latestThreadAttempt = entry
    if (original.phase !== 'confirmed' && !originalMainQuestionNotStarted(original))
      pendingThreads.set(original.operationId, entry)
  }
  visibleThreads.current = pendingThreads
  const [attemptKey, attempt] = draftAttempt ?? latestThreadAttempt ?? [draftKey, undefined]
  async function readSession(source: MobileConversationClient, id: string) {
    const observed = await readMobileConversationSession(source, id)
    if (!observed.session || observed.metadata.state !== 'active') throw Object.assign(new Error(observed.metadata.issue ??
      (observed.metadata.state === 'retired' ? '这段对话已退役，草稿仍保留。' : observed.metadata.state === 'deleted' ? '这段对话的记录已删除，草稿仍保留。' : '对话信息还没确认，可以重新核对。')), { code: 'AGENT_PROMPT_INPUT_UNCONFIRMED' })
    return observed.session
  }
  const automaticPause = useRef<{ target: import('@agentmux/core/agent-automation').AgentAutomationTarget; client: MobileConversationClient } | null>(null)
  const pauseForExplicitInput = () => {
    if (!client || !session || session.agentSessionId !== agentSessionId) return
    const owner = client.runtimeOwnerIdentity?.()
    if (!owner || owner.availability !== 'connected') {
      setPreparationIssue({ client, sessionId: agentSessionId, message: '暂时无法确认 Mac 身份和自动输入让路结果。你可以继续输入。' }); return
    }
    const prior = automaticPause.current
    if (prior?.client === client && prior.target.agentSessionId === session.agentSessionId && prior.target.expectedRun.runId === session.run.runId && prior.target.ownerInstanceId === owner.ownerInstanceId) return
    const target = { agentSessionId: session.agentSessionId, expectedRun: { runId: session.run.runId }, ownerInstanceId: owner.ownerInstanceId, operationId: randomClientRequestId() }
    automaticPause.current = { target, client }
    void Promise.resolve().then(() => {
      if (!client.forwardRpc) throw new Error('Mac 暂时无法处理自动输入让路请求。')
      return client.forwardRpc('agent.automation.pause', target)
    }).then(result => {
      if (result.receipt?.status !== 'confirmed') throw new Error('还没确认当次自动输入是否让路。')
    }).catch(error => { if (mounted.current) setPreparationIssue({ client, sessionId: target.agentSessionId,
      message: '自动输入让路未确认 · 你可以继续输入',
      detail: `为避免同一会话的输入冲突，手机请求当次自动输入让路，但还没有收到确认。\n操作 ${target.operationId} · Mac 实例 ${target.ownerInstanceId || '未记录'}\n核对：agent automation inspect\n${errorMessage(error)}` }) })
  }
  const setDraft = (value: string, key = draftKey) => {
    const map = key === draftKey ? textDrafts : drafts.current, textKey = key === draftKey ? textDraftKey : key
    const expected = map.get(textKey), binding = key === draftKey && value !== expected ? textDraft?.bind() : undefined
    if (key === draftKey && value !== expected) draftEdits.current++
    const occupied = Boolean(map.get(textKey)?.trim())
    map.set(textKey, value); if (key === draftKey) textDraft?.notify()
    if (key === draftKey && value.trim() && !occupied) pauseForExplicitInput()
    if (key === draftKey && !value.trim()) automaticPause.current = null
    const textOwner = key === draftKey ? textDraft?.local ?? local : local
    void textOwner.saveText(textKey, expected, binding).then(() => { if (mounted.current) redraw(value => value + 1) }); redraw(value => value + 1)
  }
  const observedEdits = useRef(draftEdits.current)
  useEffect(() => {
    if (!textDraft || !visible || observedEdits.current === draftEdits.current) return
    observedEdits.current = draftEdits.current
    if (draft.trim()) pauseForExplicitInput()
  }, [textDraft, draft, draftEdits.current, visible])
  const cancelPreparation = (key = draftKey) => {
    const original = preparingKeys.current.get(key)
    if (!original) return
    original.cancelled = true; original.cancel?.()
    if (!original.retaining && preparingKeys.current.get(key) === original) preparingKeys.current.delete(key)
    setPreparationIssue({ client, sessionId: agentSessionId, message: original.retaining
      ? '发送准备已取消，还没确认存到这台手机上。'
      : '发送准备已取消。' })
    redraw(value => value + 1)
  }
  const heldPrompt = (key: string, original: PromptAttempt) => attempts.current.get(key) === original ||
    attempts.current.get(retainedPromptKey(agentSessionId, original.operationId)) === original
  const ownsPromptResult = (key: string, original: PromptAttempt) => heldPrompt(key, original) &&
    (isRegularEnter(original) ? local.isOriginalRecord() : mounted.current)
  const cancelPendingAction = (original: PromptAttempt, kind: 'retry' | 'stop', action: PendingInputAction) => {
    if (pendingActions.current[kind].get(original) !== action || action.dispatched) return
    action.cancelled = true; action.allowUpdate()
    setPreparationIssue({ client, sessionId: agentSessionId, message: action.kind === 'check' ? '已取消核对。' : `已取消未发起的${actionNames[action.kind]}。` })
    redraw(value => value + 1)
  }
  const protectPendingAction = (original: PromptAttempt, kind: PendingInputAction['kind'], run: (action: PendingInputAction) => Promise<void>) => {
    const owner = pendingActions.current[kind === 'stop' ? 'stop' : 'retry'], prior = owner.get(original), selection = promptSelection(original)
    if (prior && (prior.saving || !prior.cancelled && prior.selection === selection)) {
      setPreparationIssue({ client, sessionId: agentSessionId, message: '上一次操作还没确认保存，请等它结束后再试。' })
      return Promise.resolve()
    }
    return protectUpdate(`这条消息的${actionNames[kind]}操作还在进行，请等确认后再更新网页。`, async allowUpdate => {
      const action: PendingInputAction = { kind, selection, cancelled: false, dispatched: false, saving: false, allowUpdate }
      owner.set(original, action); if (mounted.current) redraw(value => value + 1)
      try { await run(action) } finally {
        if (owner.get(original) === action) owner.delete(original)
        if (mounted.current) redraw(value => value + 1)
      }
    })
  }
  const inputConfirmed = (original: PromptAttempt) => original.phase === 'confirmed'
  const savePendingAction = async (action: PendingInputAction, original: PromptAttempt, requirement?: 'durable') => {
    action.saving = true
    try {
      // A peer may have confirmed this exact operation while we waited for
      // the device lock. The live object is retained for any in-flight ACK.
      const saved = await local.savePrompt(requirement, original)
      if (inputConfirmed(original)) return false
      if (!saved && !requirement) throw new Error('这台手机上的工作面或消息记录已被替换，这次没有发送。')
      return saved
    } finally { action.saving = false }
  }
  // A remounted conversation may see the same live device attempt before its
  // producer settles. Subscribe only to that operation, including a racing ACK.
  const waitingEnter = exactAttempt?.phase === 'sending' && isRegularEnter(exactAttempt) && !producers.current.has(exactAttempt)
    ? exactAttempt : undefined
  useEffect(() => {
    if (!waitingEnter) return
    const update = () => redraw(value => value + 1)
    if (waitingEnter.phase !== 'sending') { update(); return }
    const readers = enterReaders.get(waitingEnter) ?? new Set<() => void>()
    readers.add(update)
    enterReaders.set(waitingEnter, readers)
    return () => { readers.delete(update) }
  }, [waitingEnter])
  const trackDispatchedPrompt = (originalKey: string, original: PromptAttempt) => {
    const identity = dispatchedPromptIdentity(original), recordId = getDeviceWorkface().recordIdentity()
    const release = dispatched.track(originalKey, candidate => candidate === original &&
      getDeviceWorkface().recordIdentity() === recordId && dispatchedPromptIdentity(original) === identity)
    return () => {
      if (original.phase === 'sending' && heldPrompt(originalKey, original)) {
        original.phase = 'unknown'
        original.message = '原消息已保留，送达结果仍待核对。'
      }
      release()
      for (const update of enterReaders.get(original) ?? []) update()
    }
  }
  const clearOriginalText = (original: PromptAttempt) => {
    const producer = producers.current.get(original)
    if (!mounted.current || !producer || draftEdits.current !== producer.revision) return
    const source = original.textSource, map = source && textDraft?.key === source.key ? textDraft.local.drafts : drafts.current
    if (source && getDeviceWorkface().recordIdentity() !== source.recordId) return
    const textKey = source?.key ?? producer.key
    if (map.get(textKey) !== original.draft) return
    producer.cleared = true
    map.set(textKey, ''); textDraft?.notify()
    return true
  }
  const confirmPrompt = (key: string, original: PromptAttempt, message?: string) => {
    if (!ownsPromptResult(key, original)) return
    original.phase = 'confirmed'
    original.message = message ?? (original.inputReceipt ? '' : 'Core 已确认输入。')
    delete original.logId
    // A receipt belongs to its captured operation, including after navigating elsewhere.
    clearOriginalText(original)
    local.savePrompt()
    if (mounted.current) redraw(value => value + 1)
  }
  function observeInputReceipt(key: string, original: PromptAttempt, next: AgentInputSubmissionReceipt,
    save = () => { void local.savePrompt() }) {
    const input = original.mainThread ? original.inputReceipt?.key : original.manualInput, target = next.key
    if (!mounted.current || !heldPrompt(key, original) || !input || target.kind !== 'prompt' ||
        target.agentSessionId !== input.agentSessionId || target.expectedRun.runId !== input.expectedRun.runId ||
        target.submissionId !== original.operationId) return false
    if (original.phase === 'confirmed' && !original.inputReceipt) {
      if (next.persistence === 'observed') return true
      if (next.status !== 'terminal-confirmed' && next.status !== 'admitted') {
        throw Object.assign(new Error('当前读到的结果和这条消息之前的确认记录冲突，请核对发送结果。'), { code: 'CONTROL_REQUEST_CONFLICT' })
      }
    }
    const receipt = projectInputReceipt(original.inputReceipt, next)
    if (receipt === original.inputReceipt && original.inputRequested === true) return true
    const changed = original.inputRequested !== true, previousPhase = original.phase
    original.inputRequested = true
    original.inputReceipt = receipt
    if (receipt.persistence === 'confirmed' && (receipt.status === 'terminal-confirmed' || receipt.status === 'admitted' ||
        original.mainThread && receipt.status === 'launch-carried')) {
      confirmPrompt(key, original)
      return true
    }
    original.phase = receipt.persistence === 'confirmed' && receipt.status === 'not-applied' ? 'rejected' : 'unknown'
    // The live receipt supplies the explanation in both conversation and history.
    original.message = ''
    if (changed || previousPhase !== original.phase) save()
    if (mounted.current) redraw(value => value + 1)
    return true
  }
  function originalManualClient(original: PromptAttempt) {
    const input = original.manualInput, originalClient = client
    if (!input || !originalClient) throw Object.assign(new Error('这条消息还没连上 Mac。'), { code: 'CONTROL_UNAVAILABLE' })
    const currentRuntimeId = originalClient.runtimeOwnerIdentity?.()?.runtimeId
    if (input.runtimeId && currentRuntimeId && currentRuntimeId !== input.runtimeId) throw Object.assign(
      new Error('当前连接的不是这条消息所在的 Mac，不会改发到别处。'), { code: 'STALE_AGENT_SESSION' })
    return originalClient
  }
  function inputSeed(original: PromptAttempt) {
    const target = original.inputReceipt?.key ?? original.manualInput
    return Object.freeze({ ...startDeliveryAttempt({ agentSessionId: target?.agentSessionId ?? null, operationId: original.operationId,
      hostId: original.originalHostId ?? null, prompt: expandSemanticReferences(original.draft) }), expectedRunId: target?.expectedRun.runId ?? original.runId, execution: 'immediate' as const })
  }
  async function observeThreadQuestion(source: MobileConversationClient, key: string, original: PromptAttempt, send: boolean,
    stillCurrent: () => boolean, originalVisit: () => boolean) {
    const address = original.mainThread!
    if (!source.forwardRpc || original.originalRuntimeId && original.originalRuntimeId !== source.runtimeOwnerIdentity?.()?.runtimeId)
      throw new Error('这条主对话消息的原 Mac 连接还没确认。')
    let result: MoteDialogueInputInspection
    if (send) {
      const params = { target: address.target, ...(original.retryThreadRecovery ? { retryRecovery: true as const } : {}),
        thread: { operationId: original.operationId, prompt: expandSemanticReferences(original.draft) } }
      delete original.retryThreadRecovery
      visibleThreads.current.set(original.operationId, [key, original])
      result = parseMoteDialogueResult('space.mote.dialogue.input.submit', await source.forwardRpc('space.mote.dialogue.input.submit', params), params)
    } else {
      const params = { target: address.target, operationId: original.operationId, thread: true as const }
      // A check after binding covers any earlier notices, including a submit
      // reply received while hidden. New events during this read still queue.
      if (original.inputReceipt) pendingThreadEvents.current.delete(original)
      result = parseMoteDialogueResult('space.mote.dialogue.input.inspect', await source.forwardRpc('space.mote.dialogue.input.inspect', params), params)
    }
    if (!stillCurrent() || !mounted.current || !heldPrompt(key, original) ||
        source.runtimeOwnerIdentity?.()?.runtimeId !== original.originalRuntimeId) return
    const route = result.route
    if (result.setup && !sameMoteDialogue(result.setup.identity, address.identity) ||
        route && (!sameMoteDialogue(route.identity, address.identity) || route.operationId !== original.operationId))
      throw new Error('收到的是另一条主对话消息的确认。')
    const receipt = result.input, previousHost = original.originalHostId, previousPhase = original.phase
    if (receipt && route) {
      const execution = threadExecutions.current.get(original)
      if ((original.inputReceipt || original.threadDraftReleased || address.stopIntent || address.stopReceipt) &&
          previousHost && previousHost !== route.reference.hostId || execution !== undefined && execution !== route.runtimeId)
        throw new Error('主对话回执的原执行端已改变，未采用本次结果。')
      original.inputReceipt = projectInputReceipt(original.inputReceipt, receipt)
      threadExecutions.current.set(original, route.runtimeId)
      original.originalHostId = route.reference.hostId
      delete original.retryThreadRecovery
    }
    if (route) onThreadRoute.current?.(original, route)
    const carried = moteThreadLaunchReceipt(result, original.operationId, expandSemanticReferences(original.draft))
    if (carried || originalInputDeliveryConfirmed(original.inputReceipt)) {
      confirmPrompt(key, original, carried?.state === 'launch-carried' ? '恢复启动已携带原消息，Agent 是否接受尚未确认。' : undefined)
    } else if (result.retryRecovery && !original.movedToDraft && !original.inputReceipt) {
      // Checking a saved question never sends it. The user can now explicitly continue this same route.
      original.retryThreadRecovery = true
      original.message = pendingMainInputMessage(result)
      redraw(value => value + 1)
    } else {
      original.phase = original.inputReceipt?.persistence === 'confirmed' && original.inputReceipt.status === 'not-applied' ? 'rejected' : 'unknown'
      const released = original.inputReceipt?.persistence === 'confirmed' && original.inputReceipt.status === 'waiting' &&
        !original.threadDraftReleased && clearOriginalText(original)
      if (released) original.threadDraftReleased = true
      original.message = original.inputReceipt ? result.setup?.issue ?? '' : pendingMainInputMessage(result)
      if (released || previousPhase !== original.phase || previousHost !== original.originalHostId) await local.savePrompt()
      if (mounted.current) redraw(value => value + 1)
    }
    if (send && mounted.current && result.setup?.binding === 'confirmed' && result.setup.reference && stillCurrent() && originalVisit() &&
        current.current.threadClient === source)
      current.current.onThreadSetup?.(result.setup.reference)
    return result
  }

  async function sendOriginalPrompt(source: MobileConversationClient, original: PromptAttempt, input: Parameters<NonNullable<MobileConversationClient['submitAgentPrompt']>>[0]) {
    if (!original.moteMain) return mobileCapability(source, 'submitAgentPrompt')(input)
    const result = await submitMobileMoteMain(source, original.moteMain, input)
    if (result.disposition === 'rollover-required' && result.rollover?.status === 'due' && result.rollover.decision) {
      original.inputRequested = false
      await local.savePrompt()
      const producer = producers.current.get(original), decision = result.rollover.decision
      if (producer && draftEdits.current === producer.revision && textDrafts.get(original.textSource?.key ?? producer.key) === original.draft && mounted.current && current.current.visible && current.current.client === source && current.current.agentSessionId === input.agentSessionId) {
        current.current.onRolloverRequired?.({ decision, prompt: input.prompt, draft: original.draft,
          ...(original.textSource ? { textSource: structuredClone(original.textSource) } : {}), confirm: async setup => {
          const linked = setup.record?.moteMain?.rollover, deferred = setup.record?.moteMain?.deferredInput, status = agentPromptSubmissionOutcome(setup.deferredInput?.record ?? null)
          if (!linked || !original.moteMain || setup.record?.requestId !== decision.creationOperationId || linked.creationOperationId !== decision.creationOperationId ||
            linked.queryOperationId !== original.operationId || deferred?.operationId !== original.operationId || deferred.prompt !== input.prompt ||
            linked.expectedRoleRevision !== original.moteMain.expectedRoleRevision || !sameMotePreferencesTarget(linked.target, original.moteMain.target) ||
            !sameMoteQuickDefaults({ conversation: linked.reference }, { conversation: original.moteMain.reference }) ||
            (status !== 'admitted' && status !== 'terminal-confirmed') || current.current.client !== source || current.current.agentSessionId !== input.agentSessionId ||
            source.runtimeOwnerIdentity?.()?.runtimeId !== original.originalRuntimeId || attempts.current.get(producer.key) !== original) return
          attempts.current.set(retainedPromptKey(input.agentSessionId, original.operationId), { ...original, phase: 'confirmed', message: '这条消息已在新一轮对话送达，之前的 Agent 没有重复收到。' })
          attempts.current.delete(producer.key)
          // The welcome's original custody/receipt clears a shared Mote text slot.
          // A separate ordinary Session slot remains this controller's responsibility.
          if (!original.textSource && draftEdits.current === producer.revision) clearOriginalText(original)
          await local.savePrompt(); if (mounted.current) redraw(value => value + 1)
        } })
      }
      throw new MainPromptNotApplied('设置要求开始新一轮，这条消息没有发给之前的主 Agent。')
    }
    if (original.manualInput) {
      if (!result.input) throw Object.assign(new Error('主对话消息还没确认送达。'), { code: 'AGENT_PROMPT_INPUT_UNCONFIRMED' })
      return result.input
    }
    if (result.record) original.mainRecord = result.record
    const outcome = agentPromptSubmissionOutcome(result.record)
    if (outcome === 'not-applied') throw new MainPromptNotApplied('这条主对话消息没有送达。')
    if (outcome !== 'admitted' && outcome !== 'terminal-confirmed') throw Object.assign(
      new Error('主对话消息还没确认送达，不会重复发送。'), { code: 'AGENT_PROMPT_INPUT_UNCONFIRMED' })
  }
  async function inspectOriginalManual(source: MobileConversationClient, original: PromptAttempt) {
    return original.moteMain ? (await inspectMobileMoteMain(source, original.moteMain, { operationId: original.operationId,
      agentSessionId: original.manualInput!.agentSessionId, expectedRun: original.manualInput!.expectedRun })).input
      : mobileCapability(source, 'inspectAgentInput')({ key: mobileManualInputKey(original.operationId, original.manualInput!) })
  }
  async function retryManualInput(key: string, original: PromptAttempt, action: PendingInputAction, intent: 'check' | 'retry' | 'resume' = 'retry') {
    const readOnly = intent === 'check'
    if (readOnly) action.allowUpdate()
    const previousPhase = original.phase
    const previousRequested = original.inputRequested
    let pendingWrite = false
    try {
      const source = originalManualClient(original), input = original.manualInput!
      const selected = original.inputReceipt
      const selectedStatus = originalWaitStatus(original)
      const observed = await inspectOriginalManual(source, original)
      if (action.cancelled) return
      // A newly observed wait and the first retry check share one device
      // transaction. Cancelling the retry still retains the Core observation.
      let observationSave: Promise<boolean> | undefined
      const saveObserved = () => { observationSave = savePendingAction(action, original) }
      if (observed && !observeInputReceipt(key, original, observed, readOnly ? undefined : saveObserved)) throw Object.assign(
        new Error('返回的是另一条消息的结果，没有采用。'), { code: 'CONTROL_PROTOCOL_ERROR' })
      if (observationSave && !await observationSave || action.cancelled || !heldPrompt(key, original)) return
      if (readOnly) {
        if (!observed) throw new Error('暂未读到原输入回执，投递结果仍待核实。')
        if (current.current.visit === visit) lastCheck.current = { visit, selection: promptSelection(original), label: '已核对，仍待确认' }
        return
      }
      // A click authorizes the displayed wait, not a newer generation or a
      // concurrent Stop. An empty refresh cannot turn a saved input into intake.
      const stillSelected = () => {
        const current = original.inputReceipt
        if (!observed) return !selected && !current
        if (!current || current.ref.waitGeneration !== observed.ref.waitGeneration || current.persistence !== 'confirmed' ||
            originalInputAcceptance(current) || originalWaitStatus(original) !== observed.status || current.continuation !== observed.continuation) return false
        return selected ? selected.ref.waitGeneration === observed.ref.waitGeneration && selectedStatus === observed.status
          : observed.status === 'waiting' && observed.ref.waitGeneration === 1
      }
      if (!stillSelected() || original.movedToDraft) return
      if (observed && !(originalInputCanRejoin(observed) || canWakeOwnedInput(observed) ||
          observed.status === 'stopped' && intent === 'resume')) return
      if (!observed && original.moteMain && original.inputRequested !== false) { original.message = '已核对，主对话消息仍没确认送达，不会重复发送。'; await local.savePrompt(); return }
      if (!observationSave && !await savePendingAction(action, original) || !heldPrompt(key, original)) return
      if (action.cancelled) return
      const target = await readSession(source, input.agentSessionId)
      if (!mounted.current || action.cancelled || !heldPrompt(key, original)) return
      if (originalManualClient(original) !== source || target.agentSessionId !== input.agentSessionId ||
          original.originalHostId && target.hostId !== original.originalHostId) throw Object.assign(
        new Error('这条消息所在的对话或 Mac 已改变，这次没有发送。'), { code: 'STALE_AGENT_SESSION' })
      if (!stillSelected() || original.movedToDraft) return
      // Persist the uncertainty before releasing the write. A reload or a
      // different draft during the ACK gap must keep this input read-only.
      if (!observed) {
        pendingWrite = true
        original.inputRequested = true
        original.phase = 'unknown'
      }
      if (!await savePendingAction(action, original) || action.cancelled || !mounted.current ||
          !heldPrompt(key, original) || !stillSelected() || original.movedToDraft) return
      const pending = observed ? mobileCapability(source, 'rejoinAgentInputWaiting')({ ref: observed.ref,
        ...(intent === 'resume' && observed.status === 'stopped' ? {} : { scope: 'wake-only' as const }) })
        : sendOriginalPrompt(source, original, { agentSessionId: input.agentSessionId, operationId: original.operationId,
          expectedRun: input.expectedRun, ...optionalInputEpoch(input.inputEpoch),
          admissionIntent: original.admissionIntent ?? { kind: 'manual-actor' }, prompt: expandSemanticReferences(original.draft),
          ...(original.moteSource ? { moteSource: structuredClone(original.moteSource) } : {}),
          ...(original.agentMuxNote === undefined ? {} : { agentMuxNote: original.agentMuxNote }),
          execution: 'immediate', authorHuman: true })
      action.dispatched = true; action.allowUpdate(); if (mounted.current) redraw(value => value + 1)
      const receipt = await pending
      if (!receipt || 'inputKey' in receipt) throw Object.assign(new Error('还没收到这条消息的送达确认。'), { code: 'AGENT_PROMPT_INPUT_UNCONFIRMED' })
      if (!observeInputReceipt(key, original, receipt)) throw Object.assign(
        new Error('返回的是另一条消息的确认，没有采用。'), { code: 'CONTROL_PROTOCOL_ERROR' })
    } catch (error) {
      if (action.cancelled) return
      if (readOnly && current.current.visit === visit) lastCheck.current = { visit, selection: action.selection, label: '核对未果，待确认' }
      await retainFailure(original, inputSeed(original), error, action.dispatched ? 'core-submit' : 'input-observation',
        client, key, previousPhase)
    } finally {
      if (pendingWrite && !inputConfirmed(original) && !action.dispatched && !original.inputReceipt && heldPrompt(key, original)) {
        original.phase = previousPhase
        if (previousRequested === undefined) delete original.inputRequested
        else original.inputRequested = previousRequested
        await local.savePrompt()
        if (mounted.current) redraw(value => value + 1)
      }
    }
  }
  async function controlThreadWait(key: string, original: PromptAttempt, action: PendingInputAction, intent: 'check' | 'wake' | 'resume' | 'stop') {
    const source = threadClient, selected = original.inputReceipt, visit = captureThreadVisit()
    if (!source || !selected || !original.mainThread) return
    const sourceInstance = source.runtimeOwnerIdentity?.()?.ownerInstanceId
    const currentSelection = () => !action.cancelled && mounted.current && visit() && current.current.threadClient === source &&
      source.runtimeOwnerIdentity?.()?.runtimeId === original.originalRuntimeId && source.runtimeOwnerIdentity?.()?.ownerInstanceId === sourceInstance &&
      heldPrompt(key, original) &&
      promptSelection(original) === action.selection
    try {
      if (intent === 'check') action.allowUpdate()
      const result = await observeThreadQuestion(source, key, original, false, currentSelection, () => false)
      if (!currentSelection()) return
      const observed = result?.input, route = result?.route
      if (!route || !observed) throw new Error('暂未读到原主对话输入回执，请稍后核对。')
      if (intent === 'check') return
      if (!sameOriginalInputWait(observed.ref, selected.ref) || observed.persistence !== 'confirmed' ||
          observed.status !== originalWaitStatus(original) || originalInputAcceptance(original.inputReceipt)) return
      if (intent === 'stop' && observed.status !== 'waiting') return
      if (intent === 'resume' && observed.status !== 'stopped' && !(observed.status === 'not-applied' && originalInputCanRejoin(observed))) return
      if (intent === 'wake' && !originalInputCanRejoin(observed) && !canWakeOwnedInput(observed)) return
      const recipient = observed.key.agentSessionId
      const execution = client !== source && recipient === agentSessionId ? client : source
      const owner = execution?.runtimeOwnerIdentity?.()
      if (!execution || !owner || !matchesThreadExecution(execution, route.runtimeId, route.reference.hostId, recipient))
        throw new Error('还没连上这条主对话消息的原执行端。')
      const stillSelected = () => currentSelection() && (execution === source || current.current.client === execution) &&
        execution.runtimeOwnerIdentity?.()?.runtimeId === owner.runtimeId &&
        execution.runtimeOwnerIdentity?.()?.ownerInstanceId === owner.ownerInstanceId
      if (intent === 'stop') {
        mobileCapability(execution, 'stopAgentInputWaiting')
        await stopOriginalWait(key, original, action, execution, observed,
          () => stillSelected() && matchesThreadExecution(execution, route.runtimeId, route.reference.hostId, recipient))
        return
      }
      const target = await readSession(execution, recipient)
      if (!stillSelected()) return
      if (target.hostId !== route.reference.hostId || target.agentSessionId !== recipient)
        throw new Error('这条主对话消息的原执行端不匹配，没有操作其他对话。')
      if (!await savePendingAction(action, original, 'durable') || !stillSelected()) return
      const pending = mobileCapability(execution, 'rejoinAgentInputWaiting')({ ref: selected.ref,
        ...(intent === 'resume' ? {} : { scope: 'wake-only' as const }) })
      action.dispatched = true
      action.allowUpdate()
      redraw(value => value + 1)
      const receipt = parseAgentInputSubmissionReceipt(await pending)
      if (!observeInputReceipt(key, original, receipt)) throw new Error('接回结果不属于这条主对话消息，没有采用。')
    } catch (error) {
      if (!action.cancelled) await retainFailure(original, inputSeed(original), error, intent === 'stop' ? 'input-stop' : 'input-observation', source, key, original.phase)
    }
  }
  function promptActions(key: string, original: PromptAttempt) {
    const selection = promptSelection(original), status = originalWaitStatus(original)
    const current = () => attempts.current.get(key) === original && promptSelection(original) === selection
    const threadReceipt = original.mainThread && original.inputReceipt
    const control = (intent: 'check' | 'wake' | 'resume' | 'stop') => protectPendingAction(original, intent,
      action => controlThreadWait(key, original, action, intent))
    const cancel = (kind: 'retry' | 'stop') => {
      const action = pendingActions.current[kind].get(original)
      if (!action || action.cancelled || action.dispatched) return
      return { label: action.kind === 'check' ? '取消核对' : `取消未发起的${actionNames[action.kind]}`,
        run: () => cancelPendingAction(original, kind, action) }
    }
    const pending = pendingActions.current.retry.get(original)
    const checked = lastCheck.current
    return {
      selection,
      checkLabel: pending?.kind === 'check' && !pending.cancelled ? '核对中…'
        : checked?.visit === visit && checked.selection === selection ? checked.label : undefined,
      cancelRetry: cancel('retry'),
      cancelStop: cancel('stop'),
      stopped: status === 'stopped',
      canContinue: !threadReceipt || originalInputCanRejoin(threadReceipt) || canWakeOwnedInput(threadReceipt) ||
        status === 'stopped' && threadReceipt.persistence === 'confirmed',
      retry: () => current() && (threadReceipt ? control(status === 'stopped' ? 'resume' : 'wake')
        : retryOriginalPrompt(key, status === 'stopped' ? 'resume' : 'retry')),
      check: () => current() && (threadReceipt ? control('check') : checkOriginalPrompt(key)),
      resend: () => current() && (threadReceipt ? control('resume') : submit(true, original, key)),
      stop: () => current() && status === 'waiting' && scopedAttempt(key) === original &&
        (threadReceipt ? control('stop') : protectPendingAction(original, 'stop', action => stopManualInputOriginal(key, original, action)))
    }
  }
  async function stopManualInputOriginal(key: string, original: PromptAttempt, action: PendingInputAction) {
    try {
      const source = originalManualClient(original)
      const receipt = original.inputReceipt ?? await inspectOriginalManual(source, original)
      if (action.cancelled) return
      if (!receipt) throw Object.assign(new Error('还没确认等待状态，没有发起停止。'), { code: 'AGENT_PROMPT_INPUT_UNCONFIRMED' })
      if (!observeInputReceipt(key, original, receipt)) throw Object.assign(
        new Error('返回的是另一次等待的结果，没有采用。'), { code: 'CONTROL_PROTOCOL_ERROR' })
      await stopOriginalWait(key, original, action, source, receipt, () => promptSelection(original) === action.selection)
    } catch (error) { if (!action.cancelled) await retainFailure(original, inputSeed(original), error, 'input-stop', client, key, original.phase) }
  }
  async function stopOriginalWait(key: string, original: PromptAttempt, action: PendingInputAction, source: MobileConversationClient,
    receipt: AgentInputSubmissionReceipt, stillSelected: () => boolean) {
    const input = promptWaitControl(original), ref = receipt.ref
    const previousStop = input.stopIntent
    const stop = previousStop && sameOriginalInputWait(previousStop.ref, ref) ? previousStop
      : { ref: structuredClone(ref), cancelOperationId: randomClientRequestId() }
    input.stopIntent = stop
    const retained = await savePendingAction(action, original, original.mainThread ? 'durable' : undefined)
    if (action.cancelled || !retained || original.phase === 'confirmed' || !heldPrompt(key, original) || !stillSelected()) {
      if (action.cancelled) {
        if (heldPrompt(key, original) && input.stopIntent === stop) {
          if (previousStop === undefined) delete input.stopIntent; else input.stopIntent = previousStop
          await local.savePrompt()
        }
      }
      return
    }
    const pending = mobileCapability(source, 'stopAgentInputWaiting')(stop)
    action.dispatched = true; action.allowUpdate(); if (mounted.current) redraw(value => value + 1)
    const stopped = await pending
    if (!heldPrompt(key, original) || input.stopIntent !== stop) return
    if (stopped.cancelOperationId !== stop.cancelOperationId || !sameOriginalInputWait(stopped.ref, ref)) {
      throw Object.assign(new Error('停止结果不属于这条消息，没有采用。'), { code: 'CONTROL_PROTOCOL_ERROR' })
    }
    input.stopReceipt = stopped
    void local.savePrompt(); if (mounted.current) redraw(value => value + 1)
    if (original.mainThread) {
      if (threadClient) await observeThreadQuestion(threadClient, key, original, false, () => true, () => false)
      return
    }
    const after = await inspectOriginalManual(source, original)
    if (after) observeInputReceipt(key, original, after)
  }
  useEffect(() => {
    if (!threadScope || !threadClient || !visible || connection.state !== 'connected') return
    let live = true
    const queued = new Set<PromptAttempt>(), reading = new Set<PromptAttempt>()
    const schedule = ([key, original]: [string, PromptAttempt]) => {
      queued.add(original)
      if (reading.has(original)) return
      reading.add(original)
      void Promise.resolve().then(async () => {
        try {
          while (queued.delete(original)) {
            const visit = captureThreadVisit(), owner = threadClient.runtimeOwnerIdentity?.()
            const currentRead = () => live && visit() && heldPrompt(key, original) && original.phase !== 'confirmed' &&
              threadClient.runtimeOwnerIdentity?.()?.ownerInstanceId === owner?.ownerInstanceId &&
              threadClient.runtimeOwnerIdentity?.()?.runtimeId === original.originalRuntimeId
            if (!currentRead()) return
            try { await observeThreadQuestion(threadClient, key, original, false, currentRead, () => false) }
            catch (error) {
              if (currentRead()) setPreparationIssue({ client, sessionId: agentSessionId,
                message: '主对话消息状态还没更新，可以核对原消息。', detail: errorMessage(error) })
            }
          }
        } finally { reading.delete(original) }
      })
    }
    const earlyEvents = pendingThreadEvents.current
    onThreadRoute.current = (original, route) => {
      const pending = earlyEvents.get(original)
      if (!pending) return
      earlyEvents.delete(original)
      const entry = visibleThreads.current.get(original.operationId)
      if (entry?.[1] !== original) return
      const input = original.inputReceipt?.key ?? route.key
      for (const emitter of pending.get(sessionInputGroupId(route.identity.hostId, input)) ?? []) {
        if (matchesThreadExecution(emitter, route.runtimeId, route.reference.hostId, input.agentSessionId)) return schedule(entry)
      }
    }
    const listen = (emitter: MobileConversationClient) => emitter.onEvent?.(event => {
      if (!live) return
      if (event.type === 'connection-state' && event.state === 'restored') {
        for (const entry of visibleThreads.current.values()) {
          if (entry[1].phase !== 'sending' && (emitter === threadClient || entry[1].inputReceipt?.key.agentSessionId === agentSessionId)) schedule(entry)
        }
        return
      }
      if (event.type !== 'agent-input' || event.receipt.key.kind !== 'prompt') return
      const input = event.receipt.key, entry = visibleThreads.current.get(input.submissionId)
      if (!entry) return
      const original = entry[1], receipt = original.inputReceipt, hostId = original.originalHostId
      const execution = threadExecutions.current.get(original)
      if (!receipt || !hostId || execution === undefined) {
        const group = sessionInputGroupId(original.mainThread!.identity.hostId, input)
        let pending = earlyEvents.get(original)
        if (!pending) earlyEvents.set(original, pending = new Map())
        let emitters = pending.get(group)
        if (!emitters) pending.set(group, emitters = new Set())
        emitters.add(emitter)
        return
      }
      if (sessionInputGroupId(hostId, input) !== sessionInputGroupId(hostId, receipt.key) ||
          !matchesThreadExecution(emitter, execution, hostId, input.agentSessionId)) return
      schedule(entry)
    })
    const unlisten = listen(threadClient)
    const unlistenMember = client && client !== threadClient ? listen(client) : undefined
    for (const entry of visibleThreads.current.values()) if (entry[1].inputReceipt) schedule(entry)
    return () => { live = false; onThreadRoute.current = null; unlisten?.(); unlistenMember?.() }
  }, [client, threadClient, threadScope, agentSessionId, local, visible, connection.state])
  useEffect(() => {
    if (!client || !agentSessionId || !visible || connection.state !== 'connected') return
    let live = true
    const reading = new Set<PromptAttempt>(), trailing = new Set<PromptAttempt>()
    const sameOwner = (original: PromptAttempt) => {
      const owner = client.runtimeOwnerIdentity?.()?.runtimeId
      return original.manualInput && (!original.manualInput.runtimeId || !owner || original.manualInput.runtimeId === owner)
    }
    // Reconnect notifications overlap. Keep at most one follow-up per input so
    // a slow inspection cannot block another message or miss a newer restore.
    const read = async (key: string, original: PromptAttempt) => {
      if (reading.has(original)) { trailing.add(original); return }
      reading.add(original)
      const input = original.manualInput
      const currentRead = () => live && heldPrompt(key, original) && input === original.manualInput && sameOwner(original)
      try {
        do {
          trailing.delete(original)
          const previous = original.inputReceipt
          try {
            const receipt = await inspectOriginalManual(client, original)
            if (currentRead() && receipt) observeInputReceipt(key, original, receipt)
          } catch (error) {
            if (currentRead() && previous === original.inputReceipt && !trailing.has(original)) {
              void retainFailure(original, inputSeed(original), error, 'input-observation', client, key, original.phase)
            }
          }
        } while (trailing.has(original) && currentRead() && original.phase !== 'confirmed')
      } finally { reading.delete(original); trailing.delete(original) }
    }
    let scheduled = false
    const inspect = () => {
      if (scheduled || !client.inspectAgentInput) return
      scheduled = true
      queueMicrotask(() => {
        scheduled = false
        if (!live) return
        for (const [key, original] of scopedAttempts()) if (sameOwner(original)) void read(key, original)
      })
    }
    const unlisten = client.onEvent?.(event => {
      if (!live) return
      if (event.type === 'connection-state' && event.state === 'restored') inspect()
      if (event.type !== 'agent-input' || event.receipt.key.agentSessionId !== agentSessionId || event.receipt.key.kind !== 'prompt') return
      for (const [key, original] of scopedAttempts(event.receipt.key.submissionId)) {
        if (!sameOwner(original) || original.operationId !== event.receipt.key.submissionId) continue
        try { observeInputReceipt(key, original, event.receipt) }
        catch (error) { void retainFailure(original, inputSeed(original), error, 'input-observation', client, key, original.phase) }
      }
    })
    inspect()
    return () => { live = false; unlisten?.() }
  }, [client, agentSessionId, draftKey, runtimeId, threadScope, memberSource, memberHost, visible, connection.state])
  useEffect(() => {
    for (const [key, pending] of scopedAttempts()) {
      if (pending.phase !== 'unknown' || pending.manualInput || pending.moteMain || pending.mainThread) continue
      if (originalPromptRefused(session, agentSessionId, pending, client?.runtimeOwnerIdentity?.()?.runtimeId)) {
        pending.phase = 'rejected'
        pending.message = '这条消息没有送达，可以重新发送。'
        local.savePrompt()
        redraw(value => value + 1)
        continue
      }
      const receipt = timeline?.items.find(item => item.agentSessionId === agentSessionId
        && item.id === `prompt:${pending.operationId}` && item.kind === 'user_message' && item.status === 'complete')
      if (receipt) confirmPrompt(key, pending)
    }
  }, [timeline, session, agentSessionId, draftKey, runtimeId, threadScope, memberSource, revision])

  useEffect(() => diagnostics.subscribe(() => redraw(value => value + 1)), [diagnostics])
  useEffect(() => { if (connection.state === 'connected') syncMobileDeliveryDiagnostics(diagnostics, client) }, [diagnostics, client, connection.state])
  async function retainFailure(original: PromptAttempt, seed: DeliveryAttemptSeed, error: unknown, stage: string,
    originalClient: MobileConversationClient | null, key: string, previousPhase?: PromptAttempt['phase']) {
    const ownerId = original.manualInput?.runtimeId ?? original.request?.runtimeId
    const owner = ownerId ? `runtime:${ownerId}` : mobileDiagnosticOwner(originalClient)
    if (original.phase !== 'confirmed' && ownsPromptResult(key, original)) {
      // A failed receipt check cannot change a proven refusal into a
      // possible write. A new refusal cannot settle an earlier unknown write.
      const keepRefusal = previousPhase === 'rejected' && (
        stage === 'retry-validation' || stage === 'input-observation' && original.manualInput && original.phase === 'rejected'
      )
      const outcome: InputFailureOutcome = keepRefusal || error instanceof MainPromptNotApplied ? { phase: 'rejected' }
        : classifyInputFailure('prompt', error, { previous: previousPhase, dispatched: original.inputRequested !== false })
      original.phase = outcome.phase
      if (isRegularEnter(original) && stage === 'core-submit') {
        const reason = outcome.phase === 'rejected' && original.inputRequested === true && outcome.enterRefusal
        if (reason) refusedEnter.set(original, reason)
        else refusedEnter.delete(original)
      }
      original.message = errorMessage(error)
      local.savePrompt()
      if (mounted.current) redraw(value => value + 1)
    }
    const log = await diagnostics.failed(seed, error, stage, owner)
    syncMobileDeliveryDiagnostics(diagnostics, originalClient)
    if (!ownsPromptResult(key, original)) return
    // The original may already have a newer receipt while diagnostics save.
    original.logId = log.record.logId
    local.savePrompt()
    if (mounted.current) redraw(value => value + 1)
  }
  // After a reload the delivery receipt survives, but the editor revision does
  // not. Equal text can be a newer draft: neither erase it nor silently send it.
  const [repeat, setRepeat] = useState<{ original: PromptAttempt; visit: object; explicit: boolean; bodyOnly: boolean } | null>(null)
  function restoredDelivery(original = scopedAttempt(draftKey)) {
    if (!original || original.phase !== 'confirmed' || original.movedToDraft || !original.draft) return
    const owner = original.manualInput?.runtimeId ?? original.request?.runtimeId ?? original.originalRuntimeId
    if (owner && runtimeId && owner !== runtimeId) return
    if (original.manualInput && original.manualInput.agentSessionId !== agentSessionId) return
    if ((original.textSource?.key ?? draftKey) !== textDraftKey || original.textSource?.recordId !== textDraft?.recordId) return
    const producer = producers.current.get(original)
    if (producer?.cleared || (producer?.revision ?? 0) !== draftEdits.current) return
    return original.draft === textDrafts.get(textDraftKey) ? original : undefined
  }
  async function submitDraft(explicit = true, preparation?: MobilePromptPreparation | null, bodyOnly = false) {
    const original = !preparation && restoredDelivery()
    if (original) {
      setRepeat({ original, visit, explicit, bodyOnly })
      return
    }
    setRepeat(null)
    await submit(explicit, undefined, draftKey, preparation, bodyOnly)
  }
  const deliveredDraft = exactAttempt && restoredDelivery(exactAttempt)
  const checkTarget = draft && !deliveredDraft && !moteMain && !moteMainIssue ? unresolvedPrompt(allAttempts, draft) : undefined
  const checkDraft = checkTarget && !checkTarget[1].moteMain && originalPromptNeedsCheck(checkTarget[1])
    ? () => {
        const [key, original] = checkTarget
        if (current.current.visit !== visit || !mounted.current || textDrafts.get(textDraftKey) !== draft ||
            scopedAttempt(key) !== original || !originalPromptNeedsCheck(original)) return
        return checkOriginalPrompt(key)
      }
    : undefined
  const repeatDraft = repeat && repeat.visit === visit && repeat.original === deliveredDraft && visible && !preparingKeys.current.has(draftKey) ? {
    bodyOnly: repeat.bodyOnly, explicit: repeat.explicit,
    send() {
      if (!mounted.current || current.current.visit !== visit || !current.current.visible || !current.current.available ||
          !local.isOriginalRecord() || isTextTargetCurrent?.() === false || repeat.original !== restoredDelivery()) return
      setRepeat(null)
      return submit(repeat.explicit, undefined, draftKey, undefined, repeat.bodyOnly)
    }
  } : null
  async function submit(explicit = true, originalBody?: PromptAttempt, selectedKey = draftKey, preparation?: MobilePromptPreparation | null, bodyOnly = false): Promise<void> {
    const selectedSource = moteSource && structuredClone(moteSource)
    const exact = scopedAttempt(selectedKey)
    const originalVisit = captureThreadVisit()
    const editRevision = draftEdits.current
    const initialBody = originalBody?.draft ?? (selectedKey === draftKey ? textDrafts.get(textDraftKey) : drafts.current.get(selectedKey)) ?? ''
    if (!originalBody && !moteDirectAgent && moteMainIssue && !(exact?.moteMain && exact.phase === 'unknown' && exact.draft === initialBody)) {
      setPreparationIssue({ client, sessionId: agentSessionId, message: moteMainIssue })
      return
    }
    const frozenMain = originalBody ? originalBody.moteMain : !moteDirectAgent && exact?.moteMain && exact.draft === initialBody ? exact.moteMain : moteMain
    const originalMain = frozenMain ? structuredClone(frozenMain) : undefined
    const originalAdmission = originalBody ? originalBody.admissionIntent
      : explicit && originalMain ? { kind: 'session-conversation' as const } : undefined
    const logicalQuestion = explicit && !preparation && !bodyOnly && !originalBody && moteDirectAgent === false && originalMain && !moteMainIssue
      ? { target: originalMain.target, identity: originalMain.identity } : undefined
    if (logicalQuestion && !threadScope) {
      setPreparationIssue({ client, sessionId: agentSessionId, message: '还没确认这条主对话所在的 Mac，草稿已保留。' })
      return
    }
    const activeKey = logicalQuestion ? latestThreadAttempt?.[0] ?? selectedKey : selectedKey
    const existing = logicalQuestion ? latestThreadAttempt?.[1] : exact?.mainThread ? undefined : exact
    const ownsThreadTextEdit = (original: PromptAttempt) => {
      if (original.threadDraftReleased) return false
      if (original.textSource && (original.textSource.key !== textDraftKey || original.textSource.recordId !== textDraft?.recordId)) return false
      const producer = producers.current.get(original)
      return (producer?.revision ?? 0) === draftEdits.current
    }
    let body = initialBody
    const priorPreparation = preparingKeys.current.get(selectedKey)
    if (priorPreparation?.cancelled && priorPreparation.retaining) {
      setPreparationIssue({ client, sessionId: agentSessionId, message: '取消的发送还在确认保存，请等它结束后再发送。' })
      return
    }
    if (preparingKeys.current.has(selectedKey) && !bodyOnly || existing?.phase === 'sending' || !body.trim() && !preparation || originalBody && originalBody !== existing) return
    if (bodyOnly) {
      const previous = preparingKeys.current.get(selectedKey)
      if (previous) { previous.cancelled = true; previous.cancel?.() }
      preparingKeys.current.delete(selectedKey)
    }
    if (!originalBody && selectedKey === draftKey) pauseForExplicitInput()
    const preparing = { cancelled: false, retaining: false, cancel: preparation?.cancel }
    const endPreparation = () => {
      if (preparingKeys.current.get(selectedKey) !== preparing) return
      preparingKeys.current.delete(selectedKey)
      if (mounted.current) redraw(value => value + 1)
    }
    setPreparationIssue(null)
    let preparedTarget = preparation && client && session ? {
      client, sessionId: session.agentSessionId, hostId: session.hostId, runId: session.run.runId,
      runtimeId: client.runtimeOwnerIdentity?.()?.runtimeId ?? null
    } : null
    const assertPreparedTarget = async () => {
      if (!mounted.current || preparing.cancelled) throw new Error('发送准备已取消。')
      if (!originalBody && isTextTargetCurrent && !isTextTargetCurrent()) throw new Error('原编辑目标已改变；这条消息没有发送，原问题仍保留。')
      if (!preparation) return
      const selected = preparedTarget ? await readSession(preparedTarget.client, preparedTarget.sessionId) : null
      if (!mounted.current || preparing.cancelled) throw new Error('发送准备已取消。')
      if (!preparedTarget || current.current.client !== preparedTarget.client || current.current.agentSessionId !== preparedTarget.sessionId ||
          selected?.hostId !== preparedTarget.hostId || selected.run.runId !== preparedTarget.runId ||
          preparedTarget.client.runtimeOwnerIdentity?.()?.runtimeId !== preparedTarget.runtimeId) {
        throw new Error('这条带附件的消息所在的页面、对话、Mac 或工作面已改变，这次没有发送。')
      }
    }
    preparingKeys.current.set(selectedKey, preparing); redraw(value => value + 1)
    let frozenKey: string | undefined
    if (preparation) {
      try {
        if (!client || !agentSessionId) throw new Error('对话连接还没确认，这次没有发送。')
        const source = client, id = agentSessionId, runtimeId = source.runtimeOwnerIdentity?.()?.runtimeId ?? null
        // Keep a device draft only. No Core input exists until the complete message takes custody.
        if (preparation.selection && initialBody) {
          const frozen = JSON.stringify({ ...preparation.selection, body: initialBody })
          const prior = [...local.attachmentDrafts.forSession(id)].find(([, value]) => value === frozen)
          frozenKey = prior?.[0] ?? randomClientRequestId()
          if (!await local.saveAttachmentDraft(frozenKey, undefined, frozen) || local.attachmentDrafts.get(frozenKey) !== frozen)
            throw new Error('附件正文还没存好，这次没有发送。请保留当前页面，重试保存后再发送。')
          if (preparing.cancelled || !mounted.current) { endPreparation(); return }
        }
        const selected = await readSession(source, id)
        if (!mounted.current || preparing.cancelled || current.current.client !== source || current.current.agentSessionId !== id || source.runtimeOwnerIdentity?.()?.runtimeId !== runtimeId ||
            session && (session.hostId !== selected.hostId || session.run.runId !== selected.run.runId)) throw new Error('这条带附件的消息所在的页面、对话或 Mac 已改变，这次没有发送。')
        preparedTarget = { client: source, sessionId: id, hostId: selected.hostId, runId: selected.run.runId, runtimeId }
        body = await preparation.prepare(initialBody); await assertPreparedTarget()
      }
      catch (error) {
        if (mounted.current && !preparing.cancelled) setPreparationIssue({ client, sessionId: agentSessionId, message: errorMessage(error) })
        endPreparation()
        return
      }
      if (!body.trim()) { endPreparation(); return }
    }
    preparing.retaining = true
    try { await protectUpdate(() => preparing.cancelled
      ? '发送准备已取消；设备保存仍未确认，请保留当前页面，恢复设备存储后再更新。'
      : '消息仍在发送，请等确认后再更新网页。', async allowUpdate => {
      const refusal = existing?.phase === 'rejected' && existing.draft === body && !preparation && !bodyOnly &&
        !originalMain && refusedEnter.get(existing)
      // A repeated Enter still uses its original intent while a turn is pending.
      // A stale predecessor, in contrast, needs a fresh condition on user action.
      const replaceEnter = refusal === 'condition-changed' || refusal === 'turn-pending' && explicit && !originalBody
      const refused = replaceEnter || (existing?.manualInput ? existing.inputReceipt?.persistence === 'confirmed' && existing.inputReceipt.status === 'not-applied'
        : originalPromptRefused(session, agentSessionId, existing, client?.runtimeOwnerIdentity?.()?.runtimeId))
      if (originalBody && !refused) return
      // An identical unresolved input keeps its original identity, even after another
      // draft became active. A distinct explicit body is a new intent for Core to qualify.
      const unresolved = !originalBody && unresolvedPrompt(scopedAttempts(), body, logicalQuestion ? ownsThreadTextEdit : undefined)
      if (unresolved) {
        const pending = unresolved[1]
        // Switching the active draft from Enter to Send is not a retry of an
        // uncertain write. Retained inputs still have their exact retry path.
        if (bodyOnly || explicit && existing === pending && isRegularEnter(pending) && pending.inputRequested !== false) {
          setPreparationIssue({ client, sessionId: agentSessionId, message: '同一正文已有一次还没确认的发送。请先核对那条消息的结果，这次不会重发。' })
          return
        }
        endPreparation()
        const retry = retryOriginalPrompt(unresolved[0]); allowUpdate()
        await retry; return
      }
      if (!refused && existing?.phase === 'rejected' && existing.draft === body && (!logicalQuestion || ownsThreadTextEdit(existing))) {
        endPreparation(); const retry = retryOriginalPrompt(activeKey); allowUpdate()
        await retry; return
      }
      // Reuse the ordinary point read, but verify it before replacing the refused
      // draft. A failed check must not leave a new manual retry behind.
      let checkedSession: AgentMuxAgentSession | undefined
      if (replaceEnter && existing) {
        const owner = existing.request?.runtimeId
        const read = available && client && agentSessionId && owner && owner === client.runtimeOwnerIdentity?.()?.runtimeId
          ? await readMobileConversationSession(client, agentSessionId) : null
        if (!mounted.current || preparing.cancelled || current.current.visit !== visit) return
        const target = read?.metadata.state === 'active' ? read.session : null
        if (!sameConversationValue(existing.moteSource, selectedSource) || !sameConversationValue(existing.moteSource, current.current.moteSource)) {
          setPreparationIssue({ client, sessionId: agentSessionId, message: '发送来源已改变，请回到原位置后重试。' })
          return
        }
        if (!target || owner !== client?.runtimeOwnerIdentity?.()?.runtimeId || !sameUnclaimedTarget(existing, session, target) ||
          attempts.current.get(activeKey) !== existing || pendingActions.current.retry.has(existing) ||
          existing.phase !== 'rejected' || refusedEnter.get(existing) !== refusal) {
          setPreparationIssue({ client, sessionId: agentSessionId, message: read?.metadata.issue ?? '原输入或对话目标还没核实，这次没有发送。' })
          return
        }
        checkedSession = target
      }
      const originalClient = logicalQuestion ? threadClient : client, originalId = agentSessionId
      const frozen = replaceEnter ? existing : originalBody
      const originalMoteSource = frozen ? frozen.moteSource : selectedSource
      const originalGuide = frozen ? frozen.agentMuxNote : originalMain ? undefined : originalMoteSource ? MOTE_INPUT_GUIDANCE : undefined
      const original: PromptAttempt = { operationId: randomClientRequestId(), runId: originalMain ? null : session?.run.runId ?? null,
        draft: body, phase: 'sending', message: '正在发送输入…', inputRequested: false,
        ...(originalAdmission ? { admissionIntent: structuredClone(originalAdmission) } : {}),
        ...((originalBody?.textSource ?? textDraft) ? { textSource: originalBody?.textSource ?? { key: textDraft!.key, recordId: textDraft!.recordId } } : {}),
        ...(!logicalQuestion && originalMoteSource ? { moteSource: structuredClone(originalMoteSource) } : {}),
        ...(originalGuide === undefined ? {} : { agentMuxNote: originalGuide }),
        ...(logicalQuestion ? { mainThread: logicalQuestion } : originalMain ? { moteMain: originalMain } : {}),
        originalRuntimeId: (logicalQuestion ? threadRuntimeId : originalClient?.runtimeOwnerIdentity?.()?.runtimeId) ?? null,
        originalHostId: originalMain?.reference.hostId ?? session?.hostId ?? null, explicit }
      let seed = startDeliveryAttempt({ agentSessionId: originalId, operationId: original.operationId,
        hostId: session?.hostId ?? null, prompt: expandSemanticReferences(body) })
      const originalKey = logicalQuestion ? JSON.stringify(['mote-main-prompt', original.operationId])
        : originalBody && selectedKey !== draftKey ? retainedPromptKey(originalId, original.operationId) : draftKey
      if (logicalQuestion) {
        // Completed inputs stay in Core history. Keep device slots for the new
        // intent and every unresolved operation in this exact Thread.
        for (const [key, previous] of attempts.current.forSession(threadScope!)) {
          if (previous.phase === 'confirmed') attempts.current.delete(key)
        }
      }
      const replaced = attempts.current.get(originalKey)
      if (replaced && (replaced.mainThread || replaced.moteMain || refused || replaced.phase === 'unknown')) {
        if (refused) replaced.phase = 'rejected'
        // Preserve the complete old intent in the same CAS-backed owner before replacing
        // the active draft slot. No save, navigation or retry dispatches this retained record.
        if (selectedKey === draftKey) attempts.current.set(refused
          ? JSON.stringify(['refused-prompt', originalId, replaced.operationId])
          : retainedPromptKey(originalId, replaced.operationId), replaced)
      }
      producers.current.set(original, { key: selectedKey, revision: editRevision, visit })
      attempts.current.set(originalKey, original)
      let stage = 'client-validation'
      let rpcRequested = false
      let removeDispatch: (() => void) | undefined
      try {
        if ((!logicalQuestion ? !available : connection.state !== 'connected') || !originalClient || !originalId || textDraft && !originalBody && !textDraft.isCurrent()) throw Object.assign(new Error(
          `对话当前不能投递：${connection.issue ?? connection.message}${disconnected ? '，对话连接已断开' : ''}。可以再点发送重试。`), { code: 'CONTROL_UNAVAILABLE' })
        if (logicalQuestion) {
          await assertPreparedTarget()
          if (!originalVisit() || current.current.threadClient !== originalClient) throw new Error('原编辑目标已改变，正文已保留。')
          original.inputRequested = true
          if (!await local.savePrompt()) throw new Error('这台手机上的工作面已被替换，这次没有发送。')
          await assertPreparedTarget()
          if (attempts.current.get(originalKey) !== original || !originalVisit() || current.current.threadClient !== originalClient)
            throw new Error('原编辑目标已改变，正文已保留。')
          stage = 'core-submit'
          rpcRequested = true
          const pending = observeThreadQuestion(originalClient, originalKey, original, true,
            () => !preparing.cancelled, originalVisit)
          removeDispatch = trackDispatchedPrompt(originalKey, original)
          endPreparation()
          allowUpdate()
          await pending
          return
        }
        const originalSession = checkedSession ?? await readSession(originalClient, originalId)
        if (!mounted.current || preparing.cancelled || current.current.client !== originalClient || current.current.agentSessionId !== originalId ||
            original.originalRuntimeId && originalClient.runtimeOwnerIdentity?.()?.runtimeId !== original.originalRuntimeId ||
            session && (session.hostId !== originalSession.hostId || session.run.runId !== originalSession.run.runId) ||
            preparedTarget && (preparedTarget.hostId !== originalSession.hostId || preparedTarget.runId !== originalSession.run.runId)) {
          throw Object.assign(new Error('这条消息所在的页面、对话或 Mac 已改变，这次没有发送。'), { code: 'STALE_AGENT_SESSION' })
        }
        if (original.moteMain && (originalSession.agentSessionId !== original.moteMain.reference.sessionId || originalSession.hostId !== original.moteMain.reference.hostId)) {
          throw Object.assign(new Error('当前连接的不是这个主对话，这次没有发送。请核对连接的 Mac。'), { code: 'MOTE_MAIN_INPUT_TARGET_MISMATCH' })
        }
        original.runId = originalSession.run.runId
        original.originalHostId = originalSession.hostId
        if (explicit) {
          original.manualInput = freezeManualInput(originalSession, originalClient)
        } else {
          original.request = { condition: structuredClone(agentPromptCondition(originalSession)), execution: 'default', explicit: false,
            runtimeId: originalClient.runtimeOwnerIdentity?.()?.runtimeId ?? null }
        }
        seed = Object.freeze({ ...seed, expectedRunId: original.runId,
          afterSubmissionId: original.request?.condition.afterSubmissionId ?? null,
          conditionAvailable: Boolean(original.request), execution: explicit ? 'immediate' : 'default' })
        const preparedTextKey = original.textSource?.key ?? originalKey
        if (preparation && editRevision === draftEdits.current && textDrafts.get(preparedTextKey) === initialBody) { textDrafts.set(preparedTextKey, body); textDraft?.notify() }
        // One owner transaction replaces the unsent text and references with the complete attempt.
        if (frozenKey) local.attachmentDrafts.delete(frozenKey)
        if (!await local.savePrompt(frozenKey ? 'durable' : undefined)) throw new Error('消息还没存好，这次没有发送。请核对设备记录。')
        redraw(value => value + 1)
        if (attempts.current.get(originalKey) !== original) throw new Error('另一个页面已保存这条消息，这次没有发送。请核对两份正文。')
        await assertPreparedTarget()
        if (preparation) { await preparation.commit(); await assertPreparedTarget() }
        stage = 'core-submit'
        original.inputRequested = true; if (!await local.savePrompt()) throw new Error('这台手机上的工作面已被替换，这次没有发送。')
        if (attempts.current.get(originalKey) !== original) throw new Error('消息记录已在别处更新，这次没有发送。请核对记录。')
        await assertPreparedTarget()
        if (!mounted.current || current.current.client !== originalClient || current.current.agentSessionId !== originalId ||
          replaceEnter && !sameConversationValue(original.moteSource, current.current.moteSource) ||
          original.originalRuntimeId && originalClient.runtimeOwnerIdentity?.()?.runtimeId !== original.originalRuntimeId)
          throw Object.assign(new Error('这条消息所在的页面或 Mac 已改变，这次没有发送。'), { code: 'STALE_AGENT_SESSION' })
        rpcRequested = true
        const pendingReceipt = sendOriginalPrompt(originalClient, original, { agentSessionId: originalId, operationId: original.operationId,
          prompt: expandSemanticReferences(original.draft), authorHuman: true,
          ...(original.moteSource ? { moteSource: structuredClone(original.moteSource) } : {}),
          ...(original.agentMuxNote === undefined ? {} : { agentMuxNote: original.agentMuxNote }),
          ...(original.manualInput ? { expectedRun: original.manualInput.expectedRun, ...optionalInputEpoch(original.manualInput.inputEpoch),
              admissionIntent: original.admissionIntent ?? { kind: 'manual-actor' as const }, execution: 'immediate' as const }
            : { ...original.request!.condition, execution: original.request!.execution }) })
        removeDispatch = trackDispatchedPrompt(originalKey, original)
        endPreparation()
        allowUpdate()
        const receipt = await pendingReceipt
        if (original.manualInput) {
          if (!receipt || 'inputKey' in receipt) throw Object.assign(new Error('这条消息还没确认送达，可以核对发送结果。'), { code: 'AGENT_PROMPT_INPUT_UNCONFIRMED' })
          if (!observeInputReceipt(originalKey, original, receipt)) throw Object.assign(
            new Error('返回的是另一条消息的确认，没有采用。'), { code: 'CONTROL_PROTOCOL_ERROR' })
        } else confirmPrompt(originalKey, original)
        if (mounted.current && current.current.client === originalClient && current.current.agentSessionId === originalId) void refresh(false)
      } catch (error) {
        if (!rpcRequested) original.inputRequested = false
        if ((preparing.cancelled || !mounted.current) && !rpcRequested) {
          original.phase = 'rejected'; original.message = '发送准备已取消，这次没有发送。'
          await local.savePrompt(); if (mounted.current) redraw(value => value + 1)
          return
        }
        await retainFailure(original, seed, error, stage, originalClient, originalKey)
      } finally { removeDispatch?.() }
    }) } finally { endPreparation() }
  }

  function checkOriginalPrompt(selectedKey: string): Promise<void> {
    const original = scopedAttempt(selectedKey)
    if (!original?.manualInput || original.phase === 'sending' || original.phase === 'confirmed') return Promise.resolve()
    return protectPendingAction(original, 'check', action => retryManualInput(selectedKey, original, action, 'check'))
  }
  function retryOriginalPrompt(selectedKey: string, intent: 'retry' | 'resume' = 'retry'): Promise<void> {
    const original = scopedAttempt(selectedKey)
    if (!original) return Promise.resolve()
    const originalVisit = captureThreadVisit()
    const check = originalPromptNeedsCheck(original) || !original.manualInput && (original.mainThread || original.moteMain) && !originalMainQuestionNotStarted(original)
    return protectPendingAction(original, check ? 'check' : intent, action => retryOriginalPromptOriginal(selectedKey, action, originalVisit, intent))
  }
  async function retryOriginalPromptOriginal(selectedKey: string, action: PendingInputAction, originalVisit: () => boolean, intent: 'retry' | 'resume'): Promise<void> {
    let original = scopedAttempt(selectedKey)
    if (original && !original.mainThread && thread && threadRuntimeId && original.moteMain && originalMainQuestionNotStarted(original) && original.originalRuntimeId === threadRuntimeId && sameMoteDialogue(thread.identity, original.moteMain.identity) &&
        sameMotePreferencesTarget(thread.target, original.moteMain.target)) {
      const { moteMain: _legacyRole, moteSource: _legacyOccurrence, ...saved } = original
      original = { ...saved, mainThread: thread }
      attempts.current.set(selectedKey, original)
    }
    if (!original || original.phase === 'sending' || original.phase === 'confirmed') return
    if (original.mainThread) {
      if (!threadClient) return
      const send = action.kind !== 'check' && originalMainQuestionNotStarted(original)
      if (!send) action.allowUpdate()
      let dispatched = false
      try {
        if (send) {
          if (!moteMain || !sameMoteDialogue(moteMain.identity, original.mainThread.identity) ||
              !sameMotePreferencesTarget(moteMain.target, original.mainThread.target) || moteDirectAgent !== false ||
              !originalVisit() || current.current.threadClient !== threadClient ||
              original.originalRuntimeId && original.originalRuntimeId !== threadClient.runtimeOwnerIdentity?.()?.runtimeId)
            throw new Error('请回到这条消息所属的主对话后继续发送。')
          original.inputRequested = true
          if (!await savePendingAction(action, original)) return
          if (action.cancelled || attempts.current.get(selectedKey) !== original ||
              current.current.threadClient !== threadClient || !originalVisit())
            throw new Error('原编辑目标已改变，正文已保留。')
          dispatched = true
          action.dispatched = true
          action.allowUpdate()
        }
        await observeThreadQuestion(threadClient, selectedKey, original, send, () => !action.cancelled, originalVisit)
      } catch (error) {
        if (send && !dispatched && !original.retryThreadRecovery) original.inputRequested = false
        if (!action.cancelled && attempts.current.get(selectedKey) === original) {
          original.message = errorMessage(error)
          await local.savePrompt()
          if (mounted.current) redraw(value => value + 1)
        }
      }
      return
    }
    if (original.manualInput) { await retryManualInput(selectedKey, original, action, originalPromptNeedsCheck(original) ? 'check' : intent); return }
    if (original.moteMain && original.inputRequested !== false) {
      const request = original.request, originalRuntimeId = request?.runtimeId ?? original.originalRuntimeId
      const source = originalRuntimeId && threadScope === mobileMainThreadScope(original.moteMain, originalRuntimeId) ? threadClient : client
      const seed = startDeliveryAttempt({ agentSessionId: original.moteMain.reference.sessionId, operationId: original.operationId,
        hostId: original.moteMain.reference.hostId, prompt: expandSemanticReferences(original.draft) })
      try {
        if (!source || !request || originalRuntimeId && source.runtimeOwnerIdentity?.()?.runtimeId !== originalRuntimeId) throw new Error('主对话的连接还没确认。')
        const result = await inspectMobileMoteMain(source, original.moteMain, { operationId: original.operationId,
          agentSessionId: original.moteMain.reference.sessionId, expectedRun: request.condition.expectedRun })
        if (action.cancelled || attempts.current.get(selectedKey) !== original) return
        if (result.record) original.mainRecord = result.record
        const outcome = agentPromptSubmissionOutcome(result.record)
        if (outcome === 'admitted' || outcome === 'terminal-confirmed') confirmPrompt(selectedKey, original)
        else {
          original.phase = outcome === 'not-applied' ? 'rejected' : 'unknown'
          original.message = outcome === 'not-applied' ? '主对话消息没有送达，可以发送新消息。' : '已核对，主对话消息仍没确认送达，不会重复发送。'
          await local.savePrompt(); if (mounted.current) redraw(value => value + 1)
        }
      } catch (error) { if (!action.cancelled) await retainFailure(original, seed, error, 'input-observation', source, selectedKey, original.phase) }
      return
    }
    if (refusedEnter.get(original) === 'condition-changed' ||
        originalPromptRefused(session, agentSessionId, original, client?.runtimeOwnerIdentity?.()?.runtimeId)) {
      pendingActions.current.retry.delete(original)
      if (mounted.current) redraw(value => value + 1)
      const send = submit(original.request!.explicit, original, selectedKey); action.allowUpdate()
      await send
      return
    }
    const originalClient = client, originalId = agentSessionId, originalKey = selectedKey
    let seed = startDeliveryAttempt({ agentSessionId: originalId, operationId: original.operationId,
      hostId: session?.hostId ?? null, condition: original.request?.condition,
      ...(original.request ? { execution: original.request.execution } : {}), prompt: expandSemanticReferences(original.draft) })
    const previousPhase = original.phase
    const previousRequested = original.inputRequested
    const previousRunId = original.runId, previousHostId = original.originalHostId, previousRequest = original.request
    let stage = 'retry-validation'
    let removeDispatch: (() => void) | undefined
    try {
      if (!available || !originalClient || !originalId) throw Object.assign(new Error(
        `对话当前不能投递：${connection.issue ?? connection.message}。可以再试一次。`), { code: 'CONTROL_UNAVAILABLE' })
      const originalRuntimeId = original.request?.runtimeId ?? original.originalRuntimeId
      if (originalRuntimeId && originalClient.runtimeOwnerIdentity?.()?.runtimeId !== originalRuntimeId) {
        throw Object.assign(new Error('当前连接的不是这条消息所在的 Mac，不会发到另一台 Mac。'), { code: 'STALE_AGENT_SESSION' })
      }
      let cached: AgentMuxAgentSession | undefined
      try { cached = mobileCapability(originalClient, 'agentSession')(originalId) } catch { /* Missing cache is not a gate. */ }
      if (original.phase === 'unknown' && cached && isHostedAgentSessionSummary(cached) && cached.promptCompletionAdmission?.submissionId !== original.operationId) throw Object.assign(
        new Error('对话或投递条件无法完整核实，这次没有发送。'), { code: 'AGENT_PROMPT_INPUT_UNCONFIRMED' })
      const originalSession = await readSession(originalClient, originalId)
      if (!mounted.current || action.cancelled || attempts.current.get(originalKey) !== original) return
      if (current.current.client !== originalClient || current.current.agentSessionId !== originalId || originalRuntimeId && originalClient.runtimeOwnerIdentity?.()?.runtimeId !== originalRuntimeId) throw Object.assign(
        new Error('这条消息所在的页面或 Mac 已改变，这次没有发送。'), { code: 'STALE_AGENT_SESSION' })
      if (original.moteMain && (originalSession.agentSessionId !== original.moteMain.reference.sessionId || originalSession.hostId !== original.moteMain.reference.hostId)) {
        throw Object.assign(new Error('主对话的目标还没对上，不会改发给其他 Agent。'), { code: 'MOTE_MAIN_INPUT_TARGET_MISMATCH' })
      }
      // Only a locally known never-requested intent may obtain its first condition
      // after reconnect. Legacy missing facts and unknown dispatched input cannot.
      if (!original.request && original.inputRequested === false) {
        const changedRun = original.runId !== null && originalSession.run.runId !== original.runId
        if (originalSession.agentSessionId !== originalId || original.originalHostId && originalSession.hostId !== original.originalHostId
          || changedRun && (!originalRuntimeId || !original.originalHostId)) {
          throw Object.assign(new Error('无法确认这条消息所在的对话或 Mac，这次没有发送。'), { code: 'STALE_AGENT_SESSION' })
        }
        if (original.explicit === undefined) throw Object.assign(new Error(
          '无法确认这条消息最初选择的执行方式，这次没有发送。'), { code: 'AGENT_PROMPT_INPUT_UNCONFIRMED' })
        if (original.explicit) {
          original.runId = originalSession.run.runId
          original.originalHostId = originalSession.hostId ?? null
          original.manualInput = freezeManualInput(originalSession, originalClient)
          if (!await savePendingAction(action, original) || attempts.current.get(originalKey) !== original) return
          if (action.cancelled) return
          await retryManualInput(originalKey, original, action)
          return
        }
        const condition = agentPromptCondition(originalSession)
        original.runId = condition.expectedRun.runId
        original.request = { condition: structuredClone(condition), execution: 'default', explicit: false,
          runtimeId: originalClient.runtimeOwnerIdentity?.()?.runtimeId ?? null }
        if (!await savePendingAction(action, original)) return
        if (action.cancelled) return
        if (attempts.current.get(originalKey) !== original) throw new Error('消息记录已在别处更新，这次没有发送。')
      }
      const input = originalPromptRequest(originalSession, originalId, original)
      if (!input) throw Object.assign(new Error('对话或投递条件无法完整核实，这次没有发送。'), { code: 'AGENT_PROMPT_INPUT_UNCONFIRMED' })
      seed = Object.freeze({ ...seed, expectedRunId: input.expectedRun.runId,
        afterSubmissionId: input.afterSubmissionId, conditionAvailable: true, execution: input.execution })
      original.phase = 'sending'; original.message = '正在核对并继续发送…'
      if (!await savePendingAction(action, original)) return
      if (action.cancelled) return
      redraw(value => value + 1)
      if (attempts.current.get(originalKey) !== original) throw new Error('另一个页面已保存这条消息，这次没有发送。请核对两份正文。')
      original.inputRequested = true; if (!await savePendingAction(action, original)) return
      if (action.cancelled) return
      if (attempts.current.get(originalKey) !== original) throw new Error('消息记录已在别处更新，这次没有发送。请核对记录。')
      if (!mounted.current || action.cancelled || current.current.client !== originalClient || current.current.agentSessionId !== originalId || originalRuntimeId && originalClient.runtimeOwnerIdentity?.()?.runtimeId !== originalRuntimeId) throw Object.assign(new Error('这条消息所在的页面或 Mac 已改变，这次没有发送。'), { code: 'STALE_AGENT_SESSION' })
      stage = 'core-submit'
      const pending = sendOriginalPrompt(originalClient, original, input)
      removeDispatch = trackDispatchedPrompt(originalKey, original)
      action.dispatched = true; action.allowUpdate(); if (mounted.current) redraw(value => value + 1)
      await pending
      confirmPrompt(originalKey, original)
      if (mounted.current && current.current.client === originalClient && current.current.agentSessionId === originalId) void refresh(false)
    } catch (error) {
      if (!action.cancelled) await retainFailure(original, seed, error, stage, originalClient, originalKey, previousPhase)
    } finally {
      removeDispatch?.()
      if (action.cancelled && !action.dispatched && pendingActions.current.retry.get(original) === action && heldPrompt(originalKey, original)) {
        if (!original.inputReceipt && !inputConfirmed(original)) {
          original.phase = previousPhase
          if (previousRequested === undefined) delete original.inputRequested; else original.inputRequested = previousRequested
          original.runId = previousRunId
          if (previousHostId === undefined) delete original.originalHostId; else original.originalHostId = previousHostId
          if (previousRequest === undefined) delete original.request; else original.request = previousRequest
          delete original.manualInput
          original.message = '这次没有发起重试。'
        }
        await local.savePrompt(); if (mounted.current) redraw(value => value + 1)
      }
    }
  }

  function inputOrigin(original: PromptAttempt) {
    const hostId = original.originalHostId
    if (!hostId || !runtimeId) return
    if (original.manualInput && original.manualInput.runtimeId === runtimeId)
      return { hostId, key: mobileManualInputKey(original.operationId, original.manualInput) }
    const thread = original.mainThread
    if (!thread || threadRuntimeId !== original.originalRuntimeId) return
    const execution = threadExecutions.current.get(original) ?? original.originalRuntimeId
    const key = original.inputReceipt?.key ?? thread.stopIntent?.ref.key ?? thread.stopReceipt?.ref.key
    if (execution === runtimeId && key?.kind === 'prompt' && key.submissionId === original.operationId) return { hostId, key }
  }
  const promptGroupId = (original: PromptAttempt) => {
    const origin = inputOrigin(original)
    return origin && sessionInputGroupId(origin.hostId, origin.key)
  }
  // Recent device intents remain editable memory; they are never promoted to native history or a delivery receipt.
  const historyLocalEntries = allAttempts
    .filter(([, original]) => original.draft && session?.hostId && original.originalHostId === session.hostId)
    .map(([key, original]) => {
      const origin = inputOrigin(original)
      return { id: key + ':' + original.operationId, text: original.draft, ...(origin ? { inputOrigin: origin } : {}) }
    })
  // Only bridge a draft we just cleared in this editor. A restored receipt
  // or a late acknowledgement from a previous visit cannot replace its hint.
  const producer = exactAttempt && producers.current.get(exactAttempt)
  const clearedInput = !draft && producer?.cleared && producer.visit === visit && producer.revision === draftEdits.current &&
    exactAttempt?.phase === 'confirmed' && exactAttempt.manualInput && exactAttempt.originalHostId === session?.hostId &&
    originalInputDeliveryConfirmed(exactAttempt.inputReceipt) ? exactAttempt : undefined
  const retainedAttempts = allAttempts.filter(([key, original]) => key !== attemptKey && original.phase !== 'confirmed')
  let confirmedAttachmentPrompt: ConfirmedAttachmentPrompt | null = null
  if (exactAttempt?.phase === 'confirmed' && !exactAttempt.mainThread) {
    const attempt = exactAttempt
    const runtimeId = attempt.manualInput?.runtimeId ?? attempt.request?.runtimeId ?? attempt.originalRuntimeId
    const hostId = attempt.originalHostId, runId = attempt.manualInput?.expectedRun.runId ?? attempt.request?.condition.expectedRun.runId ?? attempt.runId
    // The draft Map key is the original saved Session route, never today's Session metadata.
    const savedKey: unknown = JSON.parse(draftKey)
    const sessionId = attempt.manualInput?.agentSessionId ?? (Array.isArray(savedKey) && savedKey[0] === 'draft' && typeof savedKey[1] === 'string' ? savedKey[1] : null)
    if (runtimeId && hostId && runId && sessionId) confirmedAttachmentPrompt = { operationId: attempt.operationId, body: attempt.draft, source: { runtimeId, hostId, sessionId, runId } }
  }
  return { draftKey, textDraftKey, draft, attemptKey, attempt, clearedInput,
    conflicts: local.conflicts.filter(item => mobilePromptConflictVisible(item, [draftKey, textDraftKey], scope)), available, diagnostics, setDraft, submit: submitDraft, repeatDraft, promptActions,
    confirmedAttachmentPrompt, deliveredDraft: Boolean(deliveredDraft), checkDraft,
    sendBodyOnly: () => submitDraft(true, undefined, true),
    preparing: Boolean(preparingKeys.current.get(draftKey) && !preparingKeys.current.get(draftKey)!.cancelled),
    hasAnyPreparation: () => [...preparingKeys.current.values()].some(item => !item.cancelled),
    isDispatchedPrompt: dispatched.includes,
    cancelPreparation, preparationIssue: preparationIssue && preparationIssue.client === client && preparationIssue.sessionId === agentSessionId ? preparationIssue.message : null,
    preparationDetail: preparationIssue && preparationIssue.client === client && preparationIssue.sessionId === agentSessionId ? preparationIssue.detail ?? null : null,
    historyLocalEntries, promptGroupId, retainedAttempts, sessionAttempts,
    promptWasRefused: (original: PromptAttempt) => originalPromptRefused(session, agentSessionId, original, client?.runtimeOwnerIdentity?.()?.runtimeId) }
}
