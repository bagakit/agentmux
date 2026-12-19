import { ComposerFollowUps, composerFollowUpReading, followUpInsertion, type ComposerFollowUpSource } from '@agentmux/client-ui/components/ComposerFollowUps'
import { mobileFollowUpTarget } from './mobile-follow-ups'
import './composer-options.css'
import './session-shortcuts.css'
import { useMobileCommands } from './use-mobile-commands'
import { chineseConversationToolLabels } from '@agentmux/client-ui/platform'
import { useMobileAgentReferences } from './use-mobile-agent-references'
import { clearSelectionForReadingNavigation, hasReadingSelection, observeReadingScroll, markProgrammaticReadingScroll } from '@agentmux/client-ui/reading-scroll'
import type { ConversationReadingGeometry } from '@agentmux/client-ui/conversation-body-work'
import { MobileDeliveryDetails } from './MobileDeliveryDetails'
import { originalInputAcceptance } from '@agentmux/core/input-receipt-projection'
import { postureChoice, postureControlDigest, postureReceiptMatches, type PostureChoice } from '@agentmux/core/agent-posture'
import { projectSessionInputs } from '@agentmux/core/conversation'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { mobileQuestionReplyState, reconcileMobileQuestionReplies, submitMobileQuestionReply } from './question-replies'
import { questionReplyKey } from '@agentmux/client-ui/conversation-question-reply'
import { conversationAwaitingFirstContent } from '@agentmux/client-ui/use-conversation-view'
import { ConversationLatestButton } from '@agentmux/client-ui/components/ConversationLatestButton'
import { DeliveryLogDetails } from '@agentmux/client-ui/components/DeliveryLogDetails'
import { initFollowState, isAtReadingTail, onContentChange, onScroll, shouldShowJumpToLatest, type ScrollGeometry } from '@agentmux/client-ui/activity-autoscroll'
import { currentAgentSemanticStatus, nativeTargetSourceUnconfirmed } from '@agentmux/core/agent-status'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createMobileMoteInputReader } from './mote-input-reader'
import { createPortal } from 'react-dom'
import { agentLocationKey } from '../navigation/mobile-agent-locations'
import { mobileCapability, type MobileConversationClient } from './mobile-conversation-client'
import { mintObjectId } from '@agentmux/core/object-id'
import type { AgentInputMoteSource, AgentPostureControl, AgentSessionUserMessage } from '@agentmux/core'
import { conversationInputReading, type InputHistoryRead } from '@agentmux/client-ui/use-agent-input-history'
import { inputHistoryText } from '@agentmux/client-ui/input-history-text'
import { ClientUiProvider, type ClientUiPlatform } from '@agentmux/client-ui/platform'
import { useContentCopyAction } from '@agentmux/client-ui/use-content-copy-action'
import { AgentInteractionCard } from '@agentmux/client-ui/components/AgentInteractionCard'
import { NativeProcessObservation } from '@agentmux/client-ui/components/NativeProcessObservation'
import { ConversationView } from '@agentmux/client-ui/components/ConversationView'
import type { ConversationMessageProps } from '@agentmux/client-ui/components/ConversationMessage'
import { createSpeakerResolver, type DescribeSpeaker } from '@agentmux/client-ui/conversation-speaker'
import { errorMessage } from './delivery'
import type { PromptAttempt, ResponseAttempt } from './local-drafts'
import { useMobileLocalDrafts } from './local-drafts-owner'
import type { MobileConnection } from './use-hosted-conversation'
import { useMobileReadingGesture } from './use-mobile-reading-gesture'
import { useMobileConversationReading } from './use-mobile-conversation-reading'
import { MobileMessageTools, MobilePosturePicker } from './MobileMessageTools'
import { MobileModelPicker } from './MobileModelPicker'
import { MobileSkillsPicker } from './MobileSkillsPicker'
import { MobileMailbox } from './MobileMailbox'
import { MobileAttachments, type MobileAttachmentControls } from './MobileAttachments'
import { fileUploadScopeMatches } from './attachments'
import type { ComposerInsertionHandle } from '@agentmux/client-ui/composer-insertion'
import type { ComposerSuggestion } from '@agentmux/client-ui/components/AgentComposer'
import { appendNamedFileReference } from '@agentmux/client-ui/composer-file-reference'
import { originalMainQuestionNotStarted, originalPromptNeedsCheck, useMobilePromptController } from './use-mobile-prompt-controller'
import { useMobileInteractionController, isMobileFocusRequest, mobileInteractionRequestKey, type MobileFocusRequest } from './use-mobile-interaction-controller'
import { MobileMoteSourceNotice } from './MobileMoteSourceNotice'
import { MobileMoteConversation, type MobileMoteWork, type MobileMoteDialogue } from './MobileMoteConversation'
import type { MoteDefaultConversation, MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { mobileMoteMainInputIssue, promptWaitControl, retainMobileMoteMain, type MobileMoteMainInput, type MobileMoteRolloverQuery } from './mote-main-input'
import { MobileMoteSpeakerAvatar } from './MobileMoteSpeakerAvatar'
import { agentProviderLabel } from '@agentmux/client-ui/components/AgentProviderIcon'
import type { AgentMuxSpaceAppearance } from '@agentmux/core/control'
import './conversation.css'
import { ContentCopyButton } from '@agentmux/client-ui/components/ContentCopyButton'
import { NoticeDetails, NoticeDiagnostics } from '@agentmux/client-ui/components/Notice'
import { DELIVERY_DISMISSAL_STORAGE, MobileNotice, MobileNoticeScope, useMobileNotices } from '../notices/MobileNotice'
import { useMobileWebAttachmentOwner, useMobileWebUpdateSafetyOwner } from '../mobile-web/update-safety'
import type { AttachmentPageOwner } from './attachment-page-owner'
import { mobileInteractionLabels } from '../presentation/interaction'
import { readMobileConversationSession } from './mobile-conversation-session'
import type { MobileConversationStatus } from './MobileConversationStatus'
import { MobileComposerSource, mobileSessionComposerSource, useMobileMoteComposer } from './mote-composer'
import { readAttachmentDraft, getDeviceWorkface } from '../recovery/device-workface'
import { mobilePostureIntentKey, mobilePostureSelectionKey, type MobilePostureIntent } from '../recovery/posture-intents'

const inShellSlot = (target: HTMLElement | null | undefined, node: ReactNode) =>
  target === undefined ? node : target && node ? createPortal(node, target) : null

/** Touch has no hover. A completed click settles the active message's copy and details. */
function revealMessageActions(reading: HTMLElement, target: EventTarget) {
  if (!(target instanceof Element) || !reading.contains(target)) return
  if (reading.ownerDocument.getSelection()?.isCollapsed === false) return
  const message = target.closest('.log-turn')
  const wasRevealed = message?.hasAttribute('data-actions-revealed')
  // The clicked action has its target now. Do not collapse another message during focus,
  // which can move this target between pointerdown and click.
  for (const current of reading.querySelectorAll('.log-turn[data-actions-revealed]')) if (current !== message) current.removeAttribute('data-actions-revealed')
  if (target.closest('a, button, summary, input, textarea, select, label, [contenteditable="true"]') || !message || !reading.contains(message)) return
  if (wasRevealed) message.removeAttribute('data-actions-revealed')
  else message.setAttribute('data-actions-revealed', '')
}

/** Keyboard focus reveals a header. Keep that choice when focus moves to its body,
 * so a visible body action cannot move between pointerdown and click. */
function retainFocusedMessageActions(reading: HTMLElement, target: EventTarget) {
  if (!(target instanceof Element) || !target.matches(':focus-visible')) return
  const message = target.closest('.log-turn')
  if (!message || !reading.contains(message) || !message.querySelector(':scope > .log-turn__head')?.contains(target)) return
  if (!message.hasAttribute('data-actions-revealed')) message.setAttribute('data-actions-revealed', '')
}

export type { MobileConnection } from './use-hosted-conversation'
const postureInFlight = new WeakMap<MobileConversationClient, Set<string>>()
type PostureCleanupRetry = { intent: MobilePostureIntent; recordId: string | null }

export type MobileConversationSurfaceProps = Pick<ConversationMessageProps,
  'openWorkspaceFile' | 'readPastedImage' | 'openHttpLink'> & {
  client: MobileConversationClient | null
  agentSessionId: string | null
  draftScope?: string | undefined
  focusRequest?: MobileFocusRequest | null
  onShowCurrentRequest?(): void
  onReturnFocus?(): void
  memberIssue?: string | undefined
  onRetryMember?: (() => void) | undefined
  moteSource?: AgentInputMoteSource | undefined
  connection: MobileConnection
  platform: ClientUiPlatform
  onStatusChange?(status: MobileConversationStatus): void
  onAttach?: () => void
  onMailboxBackChange?: ((back: (() => void) | null) => void) | undefined
  onShowTerminal?: () => void
  onShowGoals?: (trigger: HTMLButtonElement) => void
  toolbarTarget?: HTMLElement | null
  /** Header slots owned by the shell. Omitted renders inline; null renders nothing until the slot mounts. */
  statusTarget?: HTMLElement | null
  noticeTarget?: HTMLElement | null
  visible?: boolean
  /** A shell sheet pauses observation while the same composer remains underneath. */
  composerPresented?: boolean
  sessionShortcuts?: ReactNode
  displayName?: string
  peerNames?: ReadonlyMap<string, string> | undefined
  moteMemberName?: ClientUiPlatform['moteMemberName'] | undefined
  moteTarget?: MotePreferencesTarget | undefined
  moteDialogue?: MobileMoteDialogue | undefined
  /** Explicit Main/member intent; absent is an ordinary Session surface. */
  moteDirectAgent?: boolean | undefined
  moteAppearance?: AgentMuxSpaceAppearance | undefined
  moteName?: string | undefined
  moteWorkMemberName?(source: MobileMoteWork): string
  onOpenMoteWork?(source: MobileMoteWork): void
  moteConfigurationIssue?: string | null | undefined
  onRefreshMoteConfiguration?: (() => void) | undefined
  onShowMoteThreads?(): void
  moteThreadClient?: MobileConversationClient | null
  moteThreadNavigationRevision?: () => number
  onMoteThreadSetup?: (reference: import('@agentmux/core/mote-preferences').MoteDefaultConversation) => void
  onMoteRolloverRequired?: ((query: MobileMoteRolloverQuery) => void) | undefined
  onReturnMoteMain?(reference?: MoteDefaultConversation): void
  attachmentOwner?: AttachmentPageOwner | undefined
}
/** A first-party SDK reader and input client. Core owns ordering, authorship and admission. */
export function MobileConversationSurface({ client, agentSessionId, draftScope, focusRequest, onShowCurrentRequest, onReturnFocus, memberIssue, onRetryMember, moteSource, connection, platform, onStatusChange, onAttach, onMailboxBackChange, onShowTerminal, onShowGoals, toolbarTarget, statusTarget, noticeTarget, visible = true, composerPresented = visible, sessionShortcuts, displayName, peerNames, moteMemberName, moteTarget, moteDialogue, moteDirectAgent, moteName, moteAppearance, moteWorkMemberName, onOpenMoteWork, onShowMoteThreads, moteConfigurationIssue, onRefreshMoteConfiguration, onMoteRolloverRequired, moteThreadClient, moteThreadNavigationRevision, onMoteThreadSetup, onReturnMoteMain, attachmentOwner: providedAttachmentOwner,
  openWorkspaceFile, readPastedImage, openHttpLink }: MobileConversationSurfaceProps) {
  const conversationIoPlatform = useMemo(() => ({ ...platform,
    readA2AMessage: async (reference: { hostId: string; agentSessionId: string }, messageId: string, notificationId?: string) => {
      // The selected hosted client owns the local namespace; it cannot route another Host or participant.
      if (!client) throw new Error('The selected Host is unavailable. The original message reference is retained.')
      if (reference.hostId !== 'local' || reference.agentSessionId !== agentSessionId) throw new Error('The original message belongs to another Host or Session. Its reference is retained.')
      return mobileCapability(client, 'readMessage')({ messageId, ...(notificationId === undefined ? {} : { notificationId }) })
    }
  }), [platform, client, agentSessionId])
  const feed = useRef<HTMLDivElement>(null)
  const { reading, readers, follow, presentation, presentationIntent, readingKey } = useMobileConversationReading(
    client, agentSessionId, moteTarget, visible && connection.state === 'connected', feed)
  const physicalScroll = useRef<ScrollGeometry | null>(null)
  useLayoutEffect(() => { physicalScroll.current = null }, [readingKey, visible])
  const gesture = useMobileReadingGesture(reading, readingKey, visible && connection.state === 'connected' &&
    reading.pageOwner?.client === client && reading.pageOwner?.agentSessionId === agentSessionId, feed,
    () => { follow.current.following = false })
  const [jump, setJump] = useState(false)
  const updateJump = useCallback(() => {
    const viewport = feed.current
    setJump(Boolean(viewport && shouldShowJumpToLatest(follow.current) && !isAtReadingTail(viewport)))
  }, [follow])
  useLayoutEffect(updateJump, [updateJump])
  const followLayout = () => follow.current.following && !reading.olderWindow && !hasReadingSelection(feed.current)
  useLayoutEffect(() => {
    const node = feed.current
    if (!visible || !node) return
    const tail = reading.page?.items.at(-1) ?? reading.timeline?.items.at(-1)
    const change = onContentChange(follow.current, { itemCount: reading.page?.items.length ?? reading.timeline?.items.length ?? 0, lastItemId: tail?.id ?? null, lastItemLength: tail ? JSON.stringify(tail).length : 0 })
    follow.current = change.state
    if (change.scrollToBottom && followLayout()) node.scrollTop = node.scrollHeight
  }, [reading.page, reading.timeline, reading.olderWindow, visible])
  const readingGeometry: ConversationReadingGeometry = {
    viewport: () => feed.current,
    following: followLayout,
    pauseFollowing: () => {
      if (!follow.current.following) return
      follow.current = { ...follow.current, following: false }
    },
    pinToBottom: () => {
      const node = feed.current
      if (!node) return
      node.scrollTop = node.scrollHeight
      markProgrammaticReadingScroll(node)
    },
    onLayout: updateJump
  }
  const local = useMobileLocalDrafts(), composer = useMobileMoteComposer(), composerSource = mobileSessionComposerSource(agentSessionId)
  const drafts = useMemo(() => ({ current: composer?.text.local.drafts ?? local.drafts }), [local, composer?.text])
  const currentComposer = useRef(composer); currentComposer.current = composer
  const [, redraw] = useState(0)
  useEffect(() => {
    if (!client || !visible || !agentSessionId) return
    const unsubscribe = client.onEvent?.(event => {
      if (event.type === 'session-observation-state') redraw(value => value + 1)
    })
    // Provider declarations share the directory's owner and its readiness,
    // including an empty inventory. They do not qualify ordinary input.
    redraw(value => value + 1)
    return unsubscribe
  }, [client, visible, agentSessionId])
  const [copyNotice, setCopyNotice] = useState<string | null>(null)
  const notices = useMobileNotices()
  const [localDismissed, setDismissed] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem(DELIVERY_DISMISSAL_STORAGE)
      const parsed: unknown = raw ? JSON.parse(raw) : null
      return Array.isArray(parsed) ? new Set(parsed.filter((item): item is string => typeof item === 'string').slice(-64)) : new Set()
    } catch { return new Set() }
  })
  const dismissed = notices?.deliveryDismissed ?? localDismissed
  const updateDismissed = (mutate: (next: Set<string>) => void) => notices ? notices.updateDelivery(mutate) : setDismissed(previous => {
    const next = new Set(previous)
    mutate(next)
    try { localStorage.setItem(DELIVERY_DISMISSAL_STORAGE, JSON.stringify([...next].slice(-64))) } catch { /* Presentation preference only. */ }
    return next
  })
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const runId = reading.session?.run.runId
  const current = useRef({ client, agentSessionId, runId })
  current.current = { client, agentSessionId, runId }
  const refreshConversation = useCallback(async (afterActivation?: boolean) => {
    if (current.current.client !== client || current.current.agentSessionId !== agentSessionId) return
    onRetryMember?.()
    // When returning, the original metadata observer starts with the Reader.
    await reading.refresh(!afterActivation || connection.state !== 'connected', afterActivation)
  }, [client, agentSessionId, reading.refresh, onRetryMember, connection.state])
  const conversationStatus = useMemo<MobileConversationStatus>(() => ({ client, agentSessionId,
    session: reading.id === agentSessionId && reading.metadataClient === client ? reading.session : null,
    metadata: reading.id === agentSessionId && reading.metadataClient === client ? reading.metadata : { state: 'loading', issue: null },
    readingIssue: [memberIssue, reading.id === agentSessionId && reading.metadataClient === client ? reading.notice : null].filter(Boolean).join('\n') || null,
    agentIssue: reading.id === agentSessionId && reading.metadataClient === client ? reading.agentIssue : null, connection, refresh: refreshConversation,
    retryReading: reading.id === agentSessionId && reading.metadataClient === client ? reading.retryReading : null
  }), [client, agentSessionId, reading.id, reading.metadataClient, reading.session, reading.metadata, reading.notice, reading.retryReading, reading.agentIssue, memberIssue, connection, refreshConversation])
  useLayoutEffect(() => { onStatusChange?.(conversationStatus) }, [onStatusChange, conversationStatus])
  const mainObservation = useRef<MobileMoteMainInput | undefined>(undefined)
  const moteMain = moteDirectAgent ? undefined : retainMobileMoteMain(mainObservation.current,
    moteDialogue?.page?.main, moteTarget, agentSessionId)
  mainObservation.current = moteMain
  const moteMainIssue = moteDirectAgent ? undefined : mobileMoteMainInputIssue(moteDialogue?.page?.main, moteTarget, agentSessionId, Boolean(moteDialogue?.unavailable))
    ?? ((moteTarget || moteDirectAgent === false) && !moteMain ? '主对话角色还没核对。可以重新核对，或从 Threads 打开之前的 Agent。' : undefined)
  const { draftKey, textDraftKey, draft, attemptKey, attempt, conflicts, available, diagnostics, setDraft, submit, sendBodyOnly, confirmedAttachmentPrompt, promptActions, preparing, preparationIssue, preparationDetail,
    historyLocalEntries, promptGroupId, retainedAttempts, sessionAttempts, promptWasRefused, hasAnyPreparation, isDispatchedPrompt, cancelPreparation } = useMobilePromptController({ local, textDraft: composer?.text,
      isTextTargetCurrent: composer ? () => composer.sourceCurrent(composerSource) : undefined,
      client, agentSessionId, draftScope, moteSource, moteMain, ...(moteThreadClient ? { moteThreadClient } : {}), moteMainIssue, moteDirectAgent, onRolloverRequired: onMoteRolloverRequired, threadNavigationRevision: moteThreadNavigationRevision, ...(onMoteThreadSetup ? { onThreadSetup: onMoteThreadSetup } : {}),
      session: conversationStatus.session, sessionState: conversationStatus.metadata.state, timeline: reading.timeline, connection, disconnected: reading.disconnected, visible, refresh: reading.refresh })
  const draftCopyIdentity = useMemo(() => ({ local, textDraftKey, draft }), [local, textDraftKey, draft])
  const draftCopy = useContentCopyAction(draftCopyIdentity, platform.copyText, visible && Boolean(local.notice))
  const clipboardFeedback = copyNotice ?? (draftCopy.state === 'copied' ? '已复制当前草稿。'
    : draftCopy.state === 'failed' ? `草稿未复制${draftCopy.error === undefined ? '。' : `：${errorMessage(draftCopy.error)}`}` : null)
  useMobileWebUpdateSafetyOwner(() => {
    if (local.saveIssue || local.recordChanged || local.hasUnconfirmedSave) return '草稿或操作尚未确认保存在设备上。请先恢复设备存储并保存，再更新网页。'
    if (hasAnyPreparation() || [...local.attempts.entries()].some(([key, item]) => item.phase === 'sending' && !isDispatchedPrompt(key, item)) ||
      [...local.responses.values(), ...local.questions.values()].some(item => item.phase === 'sending')) {
      return hasAnyPreparation() ? '附件消息还在准备。可以回到那个对话选择“取消发送准备”。' : '消息或答复仍在发送。请等确认后再更新网页。'
    }
    return null
  })
  const attachmentControls = useRef<MobileAttachmentControls>(null)
  const attachmentOwner = useMobileWebAttachmentOwner(providedAttachmentOwner)
  const [hasPendingAttachments, setHasPendingAttachments] = useState(false)
  const insertion = useRef<ComposerInsertionHandle>(null)
  const originalEditorTarget = () => mounted.current && (composer ? currentComposer.current?.text.token === composer.text.token &&
    currentComposer.current.sourceCurrent(composerSource) : currentComposer.current === null)
  const currentActivity = connection.state === 'connected' && reading.activity?.semantic === 'active'
  const retainedActivity = currentAgentSemanticStatus(reading.session?.semanticStatus)
  const workingObservedAt = currentActivity ? reading.activity?.observedAt
    : reading.activity?.lastKnownActivity?.state === 'working' ? reading.activity.lastKnownActivity.observedAt
      : retainedActivity?.state === 'working' ? retainedActivity.observedAt : undefined
  useEffect(() => {
    if (agentSessionId) void reconcileMobileQuestionReplies(local, agentSessionId, reading.session, client?.runtimeOwnerIdentity?.()?.runtimeId).then(changed => { if (changed && mounted.current) redraw(value => value + 1) })
  }, [reading.session, agentSessionId, client, local])

  const session = reading.session
  const isWorking = Boolean(session && (currentActivity || retainedActivity?.state === 'working'))
  const hasDraftText = Boolean(draft.trim())
  const providerCapabilities = (() => {
    try {
      if (client?.sessionObservation?.().state === 'unconfirmed') return {}
      const provider = session?.providerId ? client?.catalog?.().find(entry => entry.id === session.providerId) : undefined
      return { followUps: provider?.capabilities.followUpPrompts, route: provider?.capabilities.asyncQuestionReply, postureControl: provider?.postureControl, commands: provider?.composer?.commands }
    } catch (error) { return { route: undefined, postureControl: undefined, commands: undefined, issue: errorMessage(error) } }
  })()
  const questionCapability = { route: providerCapabilities.route, issue: providerCapabilities.issue }
  const catalogPosture = providerCapabilities.postureControl
  const [postureCorrection, setPostureCorrection] = useState<(typeof current.current & {
    previousDigest: string; control: AgentPostureControl | null
  }) | null>(null)
  const activeCorrection = postureCorrection && postureCorrection.client === client && postureCorrection.agentSessionId === agentSessionId &&
    postureCorrection.runId === runId && catalogPosture && postureControlDigest(catalogPosture) === postureCorrection.previousDigest
    ? postureCorrection : null
  const postureControl = activeCorrection ? activeCorrection.control ?? undefined : catalogPosture
  const [commandMenuOpen, setCommandMenuOpen] = useState(false)
  const [composerFocused, setComposerFocused] = useState(false)
  const mobileCommands = useMobileCommands({ client, agentSessionId, providerId: session?.providerId,
    commands: providerCapabilities.commands, visible, connected: connection.state === 'connected' && !reading.disconnected,
    // Opening the menu is a fresh library read even when the editor already has focus.
    demand: commandMenuOpen ? 'menu' : composerFocused ? 'editor' : null })
  const commandSuggestions = mobileCommands.commands
  const [referenceRequested, requestReferences] = useState(false)
  const onCompletionQuery = useCallback((query: { kind: string } | null) => requestReferences(query?.kind === 'reference'), [])
  const agentReferences = useMobileAgentReferences(client, agentSessionId, displayName, visible && referenceRequested)
  async function insertSuggestion(item: ComposerSuggestion) {
    if (!insertion.current) {
      setCopyNotice('编辑器还没准备好。')
      return
    }
    try {
      const original = { client, agentSessionId, editor: insertion.current }
      await original.editor.insert(() => mounted.current && current.current.client === original.client &&
        current.current.agentSessionId === original.agentSessionId && insertion.current === original.editor && originalEditorTarget()
        ? item.insertText ?? item.text : null, { separate: true })
    } catch (error) {
      setCopyNotice(errorMessage(error))
    }
  }
  async function interruptCurrentTurn() {
    if (!client?.signalAgent || !session || !agentSessionId) return
    try {
      const originalSession = mobileCapability(client, 'agentSession')(agentSessionId)
      if (originalSession.agentSessionId !== session.agentSessionId || originalSession.run.runId !== session.run.runId) {
        setCopyNotice('对话已变化，没有发送中断。')
        return
      }
      await mobileCapability(client, 'signalAgent')(originalSession.agentSessionId, { ...originalSession.run }, 'SIGINT')
      setCopyNotice(null)
    } catch (error) {
      setCopyNotice(`中断当前回复未确认：${errorMessage(error)}`)
    }
  }
  const postureFeedbackVersion = useRef(0)
  const [postureNotice, setPostureNotice] = useState<(typeof current.current & { message: string; details?: string | undefined; cleanup?: PostureCleanupRetry | undefined }) | null>(null)
  const postureMessage = postureNotice && postureNotice.client === client && postureNotice.agentSessionId === agentSessionId
    && postureNotice.runId === runId ? postureNotice.message : null
  async function changePosture({ providerId, ...choice }: PostureChoice) {
    if (!client?.setAgentPosture || !session || !agentSessionId) return
    let version = postureFeedbackVersion.current
    const showResult = (message: string | null, cleanup?: PostureCleanupRetry, details?: string) => {
      const target = current.current
      if (version === postureFeedbackVersion.current && mounted.current && target.client === client && target.agentSessionId === agentSessionId && target.runId === runId) {
        setPostureNotice(message === null ? null : { ...target, message, cleanup, details })
      }
    }
    try {
      const originalSession = mobileCapability(client, 'agentSession')(agentSessionId)
      if (originalSession.agentSessionId !== session.agentSessionId || originalSession.run.runId !== session.run.runId) {
        showResult('对话已变化，没有切换模式。')
        return
      }
      const runtimeId = client.runtimeOwnerIdentity?.()?.runtimeId
      if (!runtimeId) throw new Error('原 Host 身份尚未确认，重新连接后可核对原模式操作。')
      const key = mobilePostureSelectionKey(runtimeId, 'local', agentSessionId, originalSession.run.runId, { providerId, ...choice })
      let pending = postureInFlight.get(client)
      if (!pending) { pending = new Set(); postureInFlight.set(client, pending) }
      if (pending.has(key)) return
      pending.add(key)
      version = ++postureFeedbackVersion.current
      const device = getDeviceWorkface()
      let operationId: string | undefined, recordId: string | null = null, applying = false
      let retry: PostureCleanupRetry | undefined
      let intent: MobilePostureIntent | undefined
      const showUnconfirmed = (id: string, issue?: string) => {
        const mode = postureControl?.modes.find(item => item.id === choice.modeId)
        showResult(`「${mode?.label ?? choice.modeId}」切换结果待确认。再选此模式可核对。`, retry,
          `操作 ${id} 的回执尚未确认。${issue ?? ''}`)
      }
      const forget = async (id: string) => {
        try { await device.forgetPostureIntent(id, recordId); return '' }
        catch (error) {
          return ` 本机查询记录清理尚未确认。${errorMessage(error)} 恢复设备存储后，再次选择同一模式可核对原回执并重试清理。`
        }
      }
      try {
        const { record } = device.snapshot()
        recordId = record.recordId ?? null
        // Another view can finish publishing a committed cleanup before this notice is retried.
        const retained = postureNotice?.cleanup
        if (retained?.recordId === recordId && mobilePostureIntentKey(retained.intent) === key) retry = retained
        intent = record.postureIntents?.find(item => mobilePostureIntentKey(item) === key)
          ?? retry?.intent
        if (!intent) {
          const declaration = await mobileCapability(client, 'inspectAgentPosture')({ hostId: 'local', agentSessionId, expectedRun: { ...originalSession.run } })
          if (declaration.kind !== 'declaration') throw new Error('The original Provider declares no addressable posture control.')
          const request = {
            target: { hostId: 'local', runtimeId: declaration.target.runtimeId, agentSessionId, expectedRun: originalSession.run, providerId },
            operationId: mintObjectId(), ...choice
          }
          const retained = await device.retainPostureIntent({ runtimeId, request }, recordId)
          intent = retained.intent
          recordId = retained.recordId
          applying = intent.request.operationId === request.operationId
        }
        operationId = intent.request.operationId
        if (client.runtimeOwnerIdentity?.()?.runtimeId !== runtimeId) throw new Error('原 Host 连接已变化，请在原工作面查询这条操作。')
        let receipt: import('@agentmux/core').PostureReceipt | null
        if (applying) receipt = await mobileCapability(client, 'setAgentPosture')(intent.request)
        else {
          const original = await mobileCapability(client, 'inspectAgentPosture')({ hostId: 'local', agentSessionId, operationId })
          receipt = original.kind === 'operation' ? original.operation : null
        }
        if (!receipt) throw new Error('尚未收到原回执。')
        if (receipt.target.runtimeId !== intent.request.target.runtimeId || !postureReceiptMatches(receipt, operationId, agentSessionId, originalSession.run.runId, { providerId, ...choice })) {
          throw new Error('返回了另一项操作的回执。请查询原回执。')
        }
        if (receipt.phase !== 'settled' || receipt.diskDurability !== 'confirmed' || receipt.outcome === 'unknown') {
          showUnconfirmed(operationId, receipt.issue)
          return
        }
        const cleanup = await forget(operationId)
        const message = receipt.outcome === 'applied'
          ? (cleanup ? `Mac 已确认收到原姿态输入（${operationId}）。${cleanup}` : null)
          : `Mac 确认原姿态操作 ${operationId} 未应用。${receipt.issue ?? ''}${cleanup}`
        showResult(message, cleanup ? { intent, recordId } : undefined)
      } catch (error) {
        if (applying && intent && operationId && error instanceof Error && 'code' in error && error.code === 'STALE_POSTURE_CONTROL') {
          const cleanup = await forget(operationId)
          const retryCleanup = cleanup ? { intent, recordId } : undefined
          const latest = await mobileCapability(client, 'inspectAgentPosture')({ hostId: 'local', agentSessionId, expectedRun: originalSession.run }).catch(() => null)
          const target = current.current
          const refusal = `Mac 拒绝了原姿态操作 ${operationId}。`
          if (latest?.kind === 'declaration' && latest.target.agentSessionId === agentSessionId && latest.target.providerId === providerId &&
              latest.target.expectedRun.runId === runId && target.client === client && target.agentSessionId === agentSessionId && target.runId === runId &&
              mounted.current && version === postureFeedbackVersion.current) {
            setPostureCorrection({ ...target, previousDigest: activeCorrection?.previousDigest ?? choice.expectedControlDigest, control: latest.control })
            showResult(`${refusal}原 Provider 的权限选项已更新。${cleanup || '请从当前选项重新选择。'}`, retryCleanup)
          } else showResult(`${refusal}原 Provider 的权限选项已变化，当前选项未能读取。${cleanup}`, retryCleanup)
        } else if (operationId) {
          showUnconfirmed(operationId, errorMessage(error))
        } else throw error
      } finally { pending.delete(key) }
    } catch (error) {
      showResult(`姿态操作未发起：${errorMessage(error)}`)
    }
  }
  // A reader is scoped to its exact Host connection and persistent Agent, not to a replaceable Run.
  const historyConnection = useRef({ client, generation: 0 })
  if (historyConnection.current.client !== client) historyConnection.current = { client, generation: historyConnection.current.generation + 1 }
  const historyScope = JSON.stringify([historyConnection.current.generation, session?.hostId ?? null, agentSessionId])
  const currentHistory = useRef({ scope: historyScope, client, agentSessionId, visible })
  currentHistory.current = { scope: historyScope, client, agentSessionId, visible }
  const readInputHistory = useCallback<InputHistoryRead>(async (input, signal) => {
    if (!client || !agentSessionId) throw new Error('Mac 还没连接。')
    const page = await client.readAgentSessionHistory({ ...input, hostId: 'local', agentSessionId }, { signal })
    if (page.agentSessionId !== agentSessionId || page.hostId !== 'local') throw new Error('历史返回了另一个 Agent 的记录，没有采用。')
    return page
  }, [client, agentSessionId])
  const composerSurface = useRef<HTMLDivElement>(null)
  const target = visible && available && conversationStatus.metadata.state === 'active' && conversationStatus.session &&
    !moteMainIssue && !preparing && attempt?.phase !== 'sending' && providerCapabilities.followUps === 'assistant-reply'
    ? mobileFollowUpTarget(conversationStatus.session, reading.activity) : undefined
  const followUpScope = target && JSON.stringify([historyScope, textDraftKey, composer?.ownerKey, target,
    session?.nativeBinding, session?.semanticStatus?.currentActivityRevision, target.turnId ? null : session?.semanticStatus?.observedAt])
  const activeFollowUp = useRef(followUpScope)
  activeFollowUp.current = followUpScope
  const followUps: ComposerFollowUpSource | undefined = target && followUpScope && client ? {
    scope: followUpScope,
    ...composerFollowUpReading(target, {
      reference: target, readHistory: readInputHistory, conversation: { reference: { hostId: target.hostId, agentSessionId: target.agentSessionId }, port: client },
      onFailure: error => {
        const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
        console.warn('Mobile follow-up read unavailable', { hostId: session?.hostId, agentSessionId, runId,
          code: typeof code === 'string' && /^[A-Z_]{1,80}$/.test(code) ? code : 'READ_UNCONFIRMED' })
      }
    }),
    async insert(text, isCurrent) {
      const editor = insertion.current
      if (!editor) { setCopyNotice('编辑器还没准备好，未写入追问。'); return }
      try {
        await editor.insert(() => originalEditorTarget() && isCurrent() && activeFollowUp.current === followUpScope &&
          insertion.current === editor && current.current.client === client && current.current.agentSessionId === target.agentSessionId &&
          current.current.runId === target.runId ? followUpInsertion(drafts.current.get(textDraftKey) ?? '', text) : null,
        { append: true, focus: false })
      } catch (error) { if (originalEditorTarget() && activeFollowUp.current === followUpScope) setCopyNotice(errorMessage(error)) }
    }
  } : undefined
  async function readHistoryMessage(message: AgentSessionUserMessage, signal: AbortSignal) {
    const original = { scope: historyScope, client, agentSessionId, visible }
    const unchanged = () => mounted.current && currentHistory.current.scope === original.scope &&
      currentHistory.current.client === original.client && currentHistory.current.agentSessionId === original.agentSessionId &&
      currentHistory.current.visible === original.visible
    signal.throwIfAborted()
    if (!unchanged() || message.agentSessionId !== original.agentSessionId) throw new Error('已切换 Agent，当前草稿没有改变。')
    const content = await inputHistoryText(message, original.client && original.agentSessionId ? input =>
      original.client!.sessionHistoryResource(original.agentSessionId!, { ...input, signal }) : undefined, signal)
    signal.throwIfAborted()
    if (!unchanged()) throw new Error('已切换 Agent，当前草稿没有改变。')
    return content
  }
  function currentHistoryTarget(scope: string) {
    return mounted.current && currentHistory.current.scope === scope && currentHistory.current.client === client &&
      currentHistory.current.agentSessionId === agentSessionId && currentHistory.current.visible
  }
  async function fillHistoryMessage(message: AgentSessionUserMessage, signal: AbortSignal) {
    const originalScope = historyScope, originalEditor = insertion.current
    const before = drafts.current.get(textDraftKey) ?? ''
    const content = await readHistoryMessage(message, signal)
    signal.throwIfAborted()
    if (!currentHistoryTarget(originalScope) || insertion.current !== originalEditor || !originalEditorTarget()) throw new Error('编辑器或 Agent 已切换，当前草稿没有改变。')
    if ((drafts.current.get(textDraftKey) ?? '') !== before) throw new Error('读取期间草稿已更新，保留新稿；可重新选择这条记录。')
    if (!originalEditor) throw new Error('编辑器已关闭。')
    originalEditor.replace(content.text)
    return content.attachments ? '已填入正文，还没发送。附件仍在那条记录里。' : undefined
  }
  async function copyHistoryMessage(message: AgentSessionUserMessage, signal: AbortSignal) {
    const originalScope = historyScope
    const content = await readHistoryMessage(message, signal)
    signal.throwIfAborted()
    if (!currentHistoryTarget(originalScope)) throw new Error('已切换 Agent，这次没有复制。')
    let cause: unknown
    const copied = await platform.copyText(content.originalText, error => { cause = error })
    signal.throwIfAborted()
    if (!copied && cause) throw cause
    return copied
  }
  const { request, requestKey, runtimeId: requestRuntimeId, responseUnavailableReason, responseEntry, responseAttempt, responseDisabled,
    respond, inspectResponse, retainedResponses, unidentifiedResponses } = useMobileInteractionController({ local, client,
      agentSessionId, session, available })
  const focusRequestChanged = Boolean(focusRequest && (focusRequest.request ? !isMobileFocusRequest(focusRequest, requestKey, request) : !request))
  const sameFocusOwner = !focusRequest?.request || session?.agentSessionId === focusRequest.request.agentSessionId &&
    session.hostId === focusRequest.hostId && requestRuntimeId === focusRequest.runtimeId
  const originalReceipt = focusRequestChanged && focusRequest?.request && retainedResponses.some(([, attempt]) => {
    const original = attempt.original
    if (!original) return false
    const input = original.input
    return isMobileFocusRequest(focusRequest, mobileInteractionRequestKey(input.agentSessionId, original.hostId, original.runtimeId,
      input.expectedRun.runId, input.expectedRequest.id), input.expectedRequest)
  })
  function responseStatus(key: string, attempt: ResponseAttempt, active = false) {
    const input = attempt.original!.input, request = input.expectedRequest
    const title = request.kind === 'permission' ? request.title : request.questions[0]?.title || request.questions[0]?.prompt || mobileInteractionLabels.question
    return <aside key={key} className="mobile-send-status" data-phase={attempt.phase} data-original-response={input.operationId} data-original-request={request.id}>
      <MobileNotice identity={[input.operationId, attempt.phase, attempt.message]} role="status" dismissible={!active}>
        <div className="mobile-send-status__subject">
          {!active ? <strong>{title}</strong> : null}
          <span className="mobile-send-status__line">{attempt.message}</span>
        </div>
        <button type="button" onClick={() => { void inspectResponse(key, attempt).catch(() => {}) }}>查询答复结果</button>
      </MobileNotice>
    </aside>
  }
  const mainAvatar = useCallback((size?: number) => <MobileMoteSpeakerAvatar spaceId={moteTarget?.spaceId ?? ''} name={moteName ?? 'Mote'} appearance={moteAppearance} {...(size === undefined ? {} : { size })} />,
    [moteTarget?.spaceId, moteName, moteAppearance])
  const describeSpeaker = useMemo<DescribeSpeaker>(() => {
    const original = createSpeakerResolver({
    lookupAgent: (id, speaker) => {
      let author = session?.agentSessionId === id ? session : undefined
      if (!author) {
        try { author = client?.agentSession?.(id) } catch { /* A historical sender may have left the live Session list. */ }
      }
      if (author && author.agentSessionId !== id) return undefined
      const hostId = author?.hostId ?? (speaker.inboxSender ? session?.hostId : undefined)
      const name = (id === agentSessionId ? displayName : undefined) ?? (hostId ? peerNames?.get(agentLocationKey(hostId, id)) : undefined)
      if (author) return { label: name ?? agentProviderLabel(author.providerId), providerId: author.providerId }
      return name ? { label: name } : undefined
    },
    ...(session ? { currentSession: { id: session.agentSessionId, label: displayName ?? agentProviderLabel(session.providerId), providerId: session.providerId } } : {})
    })
    const main = moteDialogue?.page?.main.current, owner = reading.pageOwner
    return (speaker, size) => {
      const runtime = speaker.inboxSender?.runtimeId
      if (runtime && runtime !== client?.runtimeOwnerIdentity?.()?.runtimeId) return { name: speaker.id }
      const prior = original(speaker, size)
      return moteTarget && main && owner?.client === client && owner.agentSessionId === agentSessionId && main.hostId === owner.hostId && main.sessionId === agentSessionId && speaker.role === 'agent' && speaker.id === agentSessionId
        ? { ...prior, name: moteName ?? prior.name, avatar: mainAvatar(size) } : prior
    }
  }, [client, session, agentSessionId, displayName, peerNames, moteDialogue?.page?.main.current, reading.pageOwner, moteTarget, moteName, mainAvatar])
  // Source-history search is keyed by original records, independently of message entities.
  const mailboxMessages = useMemo(() => reading.projection?.originalRecords.flatMap(record => record.input ? [record.input] : []) ?? [],
    [reading.projection?.inputs])
  const mailboxInputs = useMemo(() => conversationInputReading(mailboxMessages, reading.frame, reading.timeline),
    [mailboxMessages, reading.frame, reading.timeline])
  const showAttempt = Boolean(attempt && (attempt.phase !== 'confirmed' || attempt.logId))
  const hasAttempts = showAttempt || retainedAttempts.length > 0
  const currentPage = reading.pageOwner?.client === client && reading.pageOwner?.agentSessionId === agentSessionId
  const runtimeId = client?.runtimeOwnerIdentity?.()?.runtimeId
  const unsent = !preparing && agentSessionId && runtimeId && session?.hostId
    ? [...local.attachmentDrafts.forSession(agentSessionId)].flatMap(([key, encoded]) => {
      const saved = readAttachmentDraft(encoded)
      return saved.runtimeId === runtimeId && saved.hostId === session.hostId ? [{ key, encoded, saved }] : []
    }) : []
  const adoptedGroups = useMemo(() => {
    const projection = reading.projection, sourceHostId = projection?.timeline.reference?.hostId
    if (!hasAttempts || !currentPage || !agentSessionId || !projection || !sourceHostId) return new Set<string>()
    const groups = projectSessionInputs({ hostId: 'local', sourceHostId, agentSessionId, messages: mailboxMessages, inputs: projection.inputs })
    return new Set(groups.filter(group => group.nativeAdmitted).map(group => group.id))
  }, [hasAttempts, currentPage, agentSessionId, reading.projection?.inputs, reading.projection?.timeline.reference?.hostId, mailboxMessages])
  const representedByConversation = (original: PromptAttempt) => {
    const groupId = promptGroupId(original)
    return groupId !== undefined && adoptedGroups.has(groupId) && originalInputAcceptance(original.inputReceipt, true) !== undefined
  }
  const visibleRetainedAttempts = retainedAttempts.filter(([, original]) => !representedByConversation(original))
  const appendQuote = (quote: string) => setDraft(`${drafts.current.get(textDraftKey) ?? ''}${drafts.current.get(textDraftKey) ? '\n\n' : ''}${quote}`)
  const readHistoryResource = useCallback<NonNullable<ConversationMessageProps['readHistoryResource']>>(input => {
    if (!client || !agentSessionId) throw new Error('Mac 还没连接，暂时打不开这个资源。')
    return client.sessionHistoryResource(agentSessionId, input)
  }, [client, agentSessionId])
  const pageClient = reading.pageOwner?.client, pageSessionId = reading.pageOwner?.agentSessionId
  const readMoteInput = useMemo(() => createMobileMoteInputReader(pageClient ?? null, pageSessionId ?? null), [pageClient, pageSessionId])
  const conversationPlatform = useMemo(() => ({ ...conversationIoPlatform,
    conversationToolLabels: chineseConversationToolLabels,
    messageLayout: 'stacked' as const,
    readMoteInput,
    moteMemberName: (...args: Parameters<NonNullable<ClientUiPlatform['moteMemberName']>>) =>
      pageClient === client && pageSessionId === agentSessionId ? moteMemberName?.(...args) : undefined
  }), [conversationIoPlatform, readMoteInput, moteMemberName, pageClient, pageSessionId, client, agentSessionId])
  const readNativeResource = useCallback<NonNullable<ConversationMessageProps['readHistoryResource']>>(input => {
    if (!pageClient || !pageSessionId) throw new Error('还没确认对话的来源，暂时打不开这个资源。')
    return pageClient.sessionHistoryResource(pageSessionId, input)
  }, [pageClient, pageSessionId])
  const readingProps = {
    active: visible,
    ...(session ? { workspaceRoot: session.workspacePath, executionHostId: session.hostId } : {}),
    ...(client && agentSessionId ? { readHistoryResource } : {}),
    ...(openWorkspaceFile ? { openWorkspaceFile } : {}), ...(readPastedImage ? { readPastedImage } : {}),
    ...(openHttpLink ? { openHttpLink } : {}),
    selectionAction: 'quote' as const,
    onSelectAnnotation: ({ messageId, quote }: Parameters<NonNullable<ConversationMessageProps['onSelectAnnotation']>>[0]) =>
      appendQuote(`引用会话 ${JSON.stringify(agentSessionId)}，消息 ${JSON.stringify(messageId)}：\n${quote.split('\n').map(line => `> ${line}`).join('\n')}`)
  }
  const { executionHostId: _currentHost, workspaceRoot: _currentWorkspace, ...sharedReadingProps } = readingProps
  const nativeReadingProps = { ...sharedReadingProps,
    ...(reading.pageOwner?.hostId ? { executionHostId: reading.pageOwner.hostId } : {}),
    workspaceRoot: reading.pageOwner?.workspacePath ?? '', readHistoryResource: readNativeResource }
  const pressedAction = useRef<HTMLButtonElement | null>(null)
  const renderPromptAttempt = ([key, original]: [string, PromptAttempt]) => {
    const receipt = original.inputReceipt
    const waiting = receipt?.control.waiting
    const accepted = originalInputAcceptance(receipt)
    const actions = promptActions(key, original)
    const canStop = !accepted && receipt?.persistence === 'confirmed' && receipt.status === 'waiting' && !actions.stopped
    const { stopIntent, stopReceipt } = promptWaitControl(original)
    const retryStop = stopIntent && stopIntent.ref.waitGeneration === receipt?.ref.waitGeneration && stopIntent.cancelOperationId !== stopReceipt?.cancelOperationId
    const canResend = receipt?.persistence === 'confirmed' && receipt.status === 'not-applied' && actions.canContinue
    const failure = waiting?.phase === 'native-environment' ? waiting.observation?.failure : waiting?.failure
    const signature = JSON.stringify([key, original.operationId, original.phase, original.phase === 'confirmed' ? original.logId ?? null : null,
      receipt?.status ?? null, receipt?.ref.waitGeneration ?? null, receipt?.persistence ?? null,
      receipt?.continuation ?? null, stopReceipt?.cancelOperationId ?? null])
    const clearDismissedForOperation = () => updateDismissed(set => {
      for (const item of [...set]) if (item.includes(JSON.stringify(original.operationId))) set.delete(item)
    })
    const checkOnly = originalPromptNeedsCheck(original)
    const retry = accepted || original.phase === 'confirmed' || checkOnly || !actions.canContinue ? undefined : () => { clearDismissedForOperation(); void actions.retry() }
    const wakeThread = original.mainThread && canStop && receipt?.continuation !== 'continue-handoff' ? retry : undefined
    const controlledInput = Boolean(original.mainThread && receipt || original.manualInput && (receipt || original.phase === 'sending' || checkOnly))
    const log = original.logId ? diagnostics.get(original.logId) : undefined
    const diagnostic = { error: failure ?? log?.record.error ?? (original.message || undefined), logId: original.logId, log,
      inputReceipt: receipt, inputStopReceipt: stopReceipt, inputUnconfirmed: !receipt && checkOnly }
    if (!controlledInput && original.phase !== 'sending' && dismissed.has(signature) && !actions.cancelRetry && !actions.cancelStop) {
      const summary = original.phase === 'unknown' ? '发送结果未确认 · 草稿已保留' : '尚未发送 · 草稿已保留'
      return <aside className="mobile-send-status mobile-send-status--collapsed" key={key} data-phase={original.phase}
        data-collapsed="true" data-manual={Boolean(original.manualInput) || undefined} data-retained={key !== attemptKey || undefined}
        data-original-operation={original.operationId} aria-live="polite">
        <span className="mobile-send-status__collapsed-title">{summary}</span>
        <div className="mobile-send-status__actions">
          <button type="button" aria-label="查看发送结果" onClick={() => updateDismissed(set => set.delete(signature))}>查看结果</button>
        </div>
      </aside>
    }
    return <aside
          className="mobile-send-status" key={key} data-phase={original.phase} data-manual={Boolean(original.manualInput) || undefined} data-retained={key !== attemptKey || undefined}
          data-original-operation={original.operationId} aria-live="polite">
          {(actions.cancelRetry || actions.cancelStop) && <div className="mobile-send-status__actions">
            {actions.cancelRetry && <button type="button" onClick={actions.cancelRetry.run}>{actions.cancelRetry.label}</button>}
            {actions.cancelStop && <button type="button" onClick={actions.cancelStop.run}>{actions.cancelStop.label}</button>}
          </div>}
          {controlledInput ? <>
            {original.phase === 'sending' && !original.inputReceipt ? <p role="status">正在保存这条消息…</p>
              : original.phase === 'confirmed' && !original.inputReceipt ? <p role="status">之前的输入已送达，最新状态还没读到。这不代表任务已完成。</p>
              : <MobileDeliveryDetails key={original.operationId} actionKey={actions.selection} body={original.draft} {...diagnostic}
                onRetry={actions.stopped || wakeThread ? undefined : retry}
                originalActions={<>
                  {actions.stopped && retry ? <button type="button" onClick={retry}>恢复原投递</button> : null}
                  {wakeThread ? <button type="button" onClick={wakeThread}>接回原等待</button> : null}
                  {original.mainThread ? <button type="button" onClick={() => { void actions.check() }}>核对主对话消息</button> : null}
                  {checkOnly ? <button type="button" onClick={() => { void actions.check() }}>核对原输入</button> : null}
                  {canStop ? <button type="button" onClick={() => { void actions.stop() }}>
                    {retryStop ? '重试停止等待' : '停止等待'}</button> : null}
                  {canResend ? <button type="button" onClick={() => { clearDismissedForOperation(); void actions.resend() }}>重新发送</button> : null}
                  {key !== attemptKey && <ContentCopyButton text={original.draft} identity={original.operationId} label="复制正文" actionLabel="复制正文" />}
                  {onShowTerminal ? <button type="button" onClick={onShowTerminal}>终端</button> : null}
                </>}
                copyText={text => platform.copyText(text, () => {})} />}

          </> : <>
          <div className="mobile-send-status__summary">
            <span>{original.phase === 'sending' ? '正在发送…' : original.movedToDraft ? '正文已移至草稿 · 原投递待核对'
              : key !== attemptKey
              ? original.phase === 'unknown' ? '之前的消息还没确认送达' : '之前的消息没有发送'
              : original.phase === 'unknown' ? '发送结果未确认 · 草稿已保留' : '尚未发送 · 草稿已保留'}</span>
            {original.phase !== 'sending' ? <div className="mobile-send-status__actions">
              <button type="button" onClick={() => { clearDismissedForOperation(); void actions.retry() }}>{original.movedToDraft ? '核对原输入' : (original.moteMain || original.mainThread) ? originalMainQuestionNotStarted(original) ? '发送这条消息' : '核对主对话消息' : promptWasRefused(original) ? '重新发送' : key === attemptKey ? '重试发送' : '重试这条消息'}</button>
              <button type="button" onClick={() => { void reading.refresh() }}>刷新</button>
              <button type="button" className="mobile-send-status__dismiss" aria-label="关闭操作说明" title="关闭操作说明" onClick={() => updateDismissed(set => set.add(signature))}>收起</button>
            </div> : null}
          </div>
          {original.phase !== 'sending' ? <details className="mobile-send-status__diagnosis"><summary>发送详情</summary>
            <p>{original.movedToDraft ? '原投递结果仍可核对，编辑器中的草稿可另行发送。'
              : (original.moteMain || original.mainThread) ? '可以核对这次发送的原始结果。' : original.phase === 'unknown' ? 'Mac 尚未确认这次发送；正文已保留。核对后可重试同一次请求。' : '这条消息尚未发送；正文已保留，可核对原因后重试。'}</p>
            <NoticeDetails summary="消息正文"><pre>{original.draft}</pre>
              <ContentCopyButton text={original.draft} identity={original.operationId} label="复制正文" actionLabel="复制正文" />
            </NoticeDetails>
            <NoticeDetails summary="技术信息">
              <p>{original.message}</p>
              <dl><dt>操作</dt><dd>{original.operationId}</dd><dt>运行</dt><dd>{original.runId ?? '尚未确认'}</dd></dl>
              <ContentCopyButton identity={original.operationId} label="复制发送诊断" actionLabel="复制诊断"
                text={[`操作 ${original.operationId}`, `运行 ${original.runId ?? '尚未确认'}`, original.logId && `logid: ${original.logId}`, original.message].filter(Boolean).join('\n')} />
              {original.logId && <DeliveryLogDetails key={original.logId} log={log} logId={original.logId} copyText={text => platform.copyText(text, () => {})} />}
            </NoticeDetails>
            {onShowTerminal ? <button type="button" onClick={onShowTerminal}>终端</button> : null}
          </details> : null}</>}
        </aside>
  }
  const conversationTools = (
    <div className="mobile-conversation__floating-tools" role="group" aria-label="对话工具">
      {onShowGoals && <button type="button" className="mobile-conversation__goal" aria-label="目标与结果" title="目标与结果" onClick={event => onShowGoals(event.currentTarget)}><SemanticIcon name="object.goal" size={18} /></button>}
      <MobileMailbox key={historyConnection.current.generation} onBackChange={onMailboxBackChange} client={client} session={session} connected={connection.state === 'connected'} {...mailboxInputs} platform={platform} describeSpeaker={describeSpeaker}
      {...(reading.projection ? { inputs: reading.projection.inputs } : {})}
      {...(reading.projection?.timeline.reference?.hostId ? { sourceHostId: reading.projection.timeline.reference.hostId } : {})}
      refresh={() => { void reading.refresh() }} historyScope={historyScope} readHistory={readInputHistory} visible={visible}
      onHistoryFill={fillHistoryMessage} onHistoryCopy={copyHistoryMessage} localEntries={historyLocalEntries}
      promptAttempts={sessionAttempts} promptGroupId={promptGroupId} diagnostics={diagnostics}
      onHistoryFillLocal={entry => {
        if (currentHistory.current.scope !== historyScope || current.current.client !== client || current.current.agentSessionId !== agentSessionId)
          throw new Error('已切换 Agent，当前草稿没有改变。')
        if (!insertion.current) throw new Error('编辑器已关闭。')
        insertion.current.replace(entry.text)
      }}
      reading={readingProps}
      {...(onShowTerminal ? { terminal: onShowTerminal } : {})} />
    </div>
  )

  return <ClientUiProvider platform={conversationPlatform}><MobileNoticeScope owner={client} identity={[ agentSessionId, session?.run.runId]}>
    <section className="mobile-conversation" aria-label="会话" data-agent-surface-mode="activity" data-agent-session-id={agentSessionId ?? ''}>
      {readers}
      {questionCapability.issue ? <MobileNotice identity={[questionCapability.issue]} className="mobile-conversation__notice" role="status">
        异步问题能力观察未确认，普通输入照常可用。
        <button type="button" onClick={() => redraw(value => value + 1)}>重新核对问题能力</button>
        <NoticeDiagnostics text={questionCapability.issue} identity={agentSessionId ?? undefined} copyLabel="复制问题能力诊断" />
      </MobileNotice> : null}
      {local.notice ? <MobileNotice identity={[local.notice]} className="mobile-conversation__notice" role="status">{local.notice}
        {local.canSave ? <button type="button" onClick={() => { void local.save().then(() => { if (mounted.current) redraw(value => value + 1) }); redraw(value => value + 1) }}>重试保存</button> : null}
        <button type="button" disabled={!draft} onClick={() => {
          setCopyNotice(null)
          void draftCopy.copy(draft)
        }}>复制当前草稿</button>
        {local.recordChanged ? <button type="button" onClick={() => {
          void local.exportCommittedBackup().then(bytes => platform.copyText(bytes, error => setCopyNotice(`本页备份未复制：${errorMessage(error)}`)))
            .then(copied => { if (copied) setCopyNotice('已复制本页备份，包含正文和操作记录。') })
        }}>复制本页保全备份</button> : null}
      </MobileNotice> : null}
      {conflicts.length > 0 && <details className="mobile-conversation__notice"><summary>保全的冲突内容</summary>
        {conflicts.map((item, index) => {
          const body = typeof item.value === 'string' ? item.value : Array.isArray(item.value) ? item.value.map(answer => answer.answer).join('\n') : 'draft' in item.value ? item.value.draft : 'input' in item.value ? item.value.input.answers.map(answer => answer.answer).join('\n') : '这条答复还没确认送达。'
          return <div key={index}>{typeof item.value !== 'string' && <p>请求记录已保留，可以核对结果。</p>}<pre>{body}</pre><button type="button" onClick={() => { void platform.copyText(body, error => setCopyNotice(errorMessage(error))) }}>复制这份保全内容</button></div>
        })}
      </details>}
      <div className="mobile-conversation__reader">
      <div ref={feed} className="mobile-conversation__reading" data-workbench-reading-scroll onTouchStart={gesture.onTouchStart} onTouchMove={gesture.onTouchMove}
        onWheel={gesture.onWheel} onClick={event => revealMessageActions(event.currentTarget, event.target)} onFocusCapture={event => retainFocusedMessageActions(event.currentTarget, event.target)} onScroll={event => {
        const node = event.currentTarget
        const { geometry, origin } = observeReadingScroll(node, physicalScroll)
        follow.current = onScroll(follow.current, geometry, origin)
        updateJump()
      }}>
        {(reading.page?.nextCursor || reading.capturedHasMore) && <button className="mobile-reading-action" disabled={reading.reading} onClick={() => { gesture.cancel(); follow.current.following = false; void reading.older() }}>更早消息</button>}
        {reading.hasNewer && <button className="mobile-reading-action" disabled={reading.reading} onClick={() => { gesture.cancel(); void reading.newer() }}>较新消息</button>}
        {inShellSlot(statusTarget, visible && reading.explicitReading
          ? <span className="mobile-conversation-read-status" role="status">正在重读…</span>
          : reading.notice ? <span className="mobile-conversation-read-status" role="status">{reading.failedOperation ? '读取失败' : '读取未确认'}</span>
          : conversationStatus.metadata.state === 'retired' ? <span className="mobile-conversation-history-state">历史对话</span> : workingObservedAt !== undefined ? <span className="mobile-active-state" role="status" data-activity-current={currentActivity}
          title={`最后观察：${new Date(workingObservedAt).toLocaleString()}`}><SemanticIcon name="status.presence-working" size={5} />{currentActivity ? '正在执行' : '最近观察：执行中'}</span> : null)}
        {inShellSlot(noticeTarget, !moteDirectAgent && moteTarget ? <MobileMoteSourceNotice roleIssue={moteMainIssue} readingIssue={moteDialogue?.issue} configurationIssue={moteConfigurationIssue}
          refresh={() => { moteDialogue?.refresh(); onRefreshMoteConfiguration?.() }} onMain={onReturnMoteMain} /> : null)}
        {agentSessionId ? <MobileMoteConversation client={pageClient ?? null} agentSessionId={pageSessionId ?? agentSessionId} hostId={reading.pageOwner?.hostId}
          issuePresented={!moteDirectAgent && Boolean(moteTarget)} target={!moteDirectAgent && pageClient === client && pageSessionId === agentSessionId ? moteTarget : undefined} dialogue={moteDialogue} name={moteName ?? 'Mote'}
          visible={visible} describeSpeaker={describeSpeaker}
          mainAvatar={mainAvatar}
          {...(moteWorkMemberName ? { memberName: moteWorkMemberName } : {})} {...(onOpenMoteWork ? { onOpenWork: onOpenMoteWork } : {})}
          {...(onShowMoteThreads ? { onShowThreads: onShowMoteThreads } : {})}
          readingGeometry={readingGeometry}
          renderCurrent={insertions => <>
            {!insertions.length && !reading.explicitReading && !reading.readError && conversationAwaitingFirstContent(reading.frame) &&
              <p className="mobile-conversation__empty" role="status">正在读取对话…</p>}
            <ConversationView key={readingKey} insertions={insertions}
            outline={reading.frame?.outline} openProcessGroup={reading.openProcessGroup} readProcessDetail={reading.readProcessDetail} sourceLabelsInDetails detailsOnlyMetadata coverageSummary="阅读范围与来源" readingGeometry={readingGeometry} presentation={{ controller: presentation, pending: reading.held, onRelease: reading.acceptHeld, intent: presentationIntent.current }} page={reading.page} readActivity={reading.readActivity} timeline={reading.timeline ?? undefined} questionAnswerContext={reading.answerContext} records={reading.projection?.records ?? []} originalRecords={reading.projection?.originalRecords ?? []} coverage={reading.projection?.timeline.coverage ?? []} showInputSource={false} sessionId={agentSessionId} describeSpeaker={describeSpeaker}
            renderProcess={props => <NativeProcessObservation {...props} compact />}
            questionReplyState={target => {
              const state = mobileQuestionReplyState(local, agentSessionId, target), original = state?.original
              return original && (original.hostId !== reading.pageOwner?.hostId || original.runtimeId &&
                original.runtimeId !== pageClient?.runtimeOwnerIdentity?.()?.runtimeId) ? undefined : state
            }}
            questionReplyDraft={target => local.questionDrafts.get(questionReplyKey(agentSessionId, target))}
            onQuestionDraftChange={(target, answers) => {
              local.questionDrafts.set(questionReplyKey(agentSessionId, target), structuredClone(answers))
              void local.save().then(() => { if (mounted.current) redraw(value => value + 1) })
            }}
            onQuestionReply={input => submitMobileQuestionReply(local, agentSessionId, pageClient ?? null, input,
              () => { if (mounted.current) redraw(value => value + 1) }, pageClient === client ? moteSource : undefined)}
            questionDraftNotice={local.notice ?? undefined}
            questionReplyRoute={questionCapability.route}
            questionReplyTarget={pageClient === client && session && !nativeTargetSourceUnconfirmed(session) && session.nativeHandle?.kind === 'provider' ? {
              source: { providerId: session.nativeHandle.providerId, nativeSessionId: session.nativeHandle.sessionId }, run: session.run
            } : undefined}
            questionReplyContext={JSON.stringify([session?.hostId, agentSessionId, session?.run.runId, client?.runtimeOwnerIdentity?.()?.runtimeId])}
            {...(onShowTerminal && pageClient === client ? { onOpenQuestionTerminal: onShowTerminal } : {})}
            {...(reading.page ? nativeReadingProps : readingProps)} /></>} />
          : !reading.reading ? <p className="mobile-conversation__empty">暂无已确认的对话内容，可发送消息或查看 Terminal。</p> : null}
      </div>
      {(jump || reading.newerAvailable || reading.olderWindow) && <ConversationLatestButton className="mobile-reading-latest" onClick={() => {
        if (feed.current && !clearSelectionForReadingNavigation(feed.current)) return
        gesture.cancel(); follow.current = initFollowState(); presentationIntent.current++; setJump(false)
        if (reading.olderWindow || reading.newerAvailable) void reading.returnToLatest()
        else if (feed.current) feed.current.scrollTop = feed.current.scrollHeight
      }} />}
        {toolbarTarget ? createPortal(conversationTools, toolbarTarget) : null}
      </div>
      {focusRequest && focusRequestChanged && (!originalReceipt || request) ? <aside className="mobile-send-status" data-focus-request-status="">
        <MobileNotice identity={[focusRequest.key, memberIssue, requestKey]} dismissible={false} role="status">
          <div className="mobile-send-status__subject">
            {focusRequest.request && <strong>{focusRequest.request.kind === 'permission' ? focusRequest.request.title : focusRequest.request.questions[0]?.prompt}</strong>}
            <span>{memberIssue || (!sameFocusOwner ? '尚未确认这项待办的原执行端。' : request ? '原待办已变化。' : '当前未读到这项请求。')}</span>
          </div>
          {request && sameFocusOwner ? <button type="button" className="mobile-text-button" onClick={onShowCurrentRequest}>查看当前请求</button>
            : client && <button type="button" className="mobile-text-button" onClick={() => void refreshConversation()}>重新读取</button>}
          <button type="button" className="mobile-text-button" onClick={onReturnFocus}>返回 Focus</button>
        </MobileNotice>
      </aside> : null}
      {request && requestKey && !focusRequestChanged ? <div className="mobile-conversation__interaction">
        <AgentInteractionCard key={requestKey} request={request} labels={mobileInteractionLabels} disabled={responseDisabled}
          getMoteSource={() => moteSource}
          responseUnavailableReason={responseUnavailableReason}
          responseStatus={responseAttempt?.original ? responseStatus(responseEntry![0], responseAttempt, true) : undefined}
          observedResponse={responseAttempt?.original && responseAttempt.receipt
            ? { input: responseAttempt.original.input, receipt: responseAttempt.receipt } : undefined}
          {...(onShowTerminal ? { onOpenTerminal: onShowTerminal } : {})}
          onRespond={respond} />
      </div> : null}
      {retainedResponses.map(([key, attempt]) => responseStatus(key, attempt))}
      {unidentifiedResponses.map(([key, attempt]) => <MobileNotice identity={[key,attempt.original?.input.operationId,attempt.phase,attempt.message]} key={key} role="status">{attempt.message}</MobileNotice>)}
      <div className="mobile-conversation__composer">
        <MobileComposerSource sourceKey={composerSource} insertionRef={insertion} surfaceRef={composerSurface}
          onFocusCapture={event => { if ((event.target as HTMLElement).isContentEditable) setComposerFocused(true) }}
          onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setComposerFocused(false) }}
          aboveInput={currentDraft => <>
            {followUps && <ComposerFollowUps key={followUps.scope} source={followUps} draft={currentDraft} surface={composerSurface} language="zh" />}
            <MobileAttachments owner={attachmentOwner} client={client} session={session ?? null} agentSessionId={agentSessionId}
          connected={connection.state === 'connected' && !reading.disconnected} controls={attachmentControls}
          onPendingContentChange={setHasPendingAttachments}
          promptOperationId={attempt?.operationId ?? null} confirmedPrompt={confirmedAttachmentPrompt}
          {...(hasDraftText ? { onSendBodyOnly: sendBodyOnly } : {})}
          onCancelPreparation={() => cancelPreparation()} preparing={preparing}
          bodyOnlyDisabled={attempt?.phase === 'sending'}
          insert={async (resolve, original) => {
            const originalClient = current.current.client, selectedId = current.current.agentSessionId
            const selected = originalClient && selectedId ? (await readMobileConversationSession(originalClient, selectedId)).session : null
            if (!originalEditorTarget() || current.current.client !== originalClient || current.current.agentSessionId !== selectedId ||
              !fileUploadScopeMatches(original, { runtimeId: originalClient?.runtimeOwnerIdentity?.()?.runtimeId ?? null,
              hostId: selected?.hostId ?? null, sessionId: selectedId, runId: selected?.run.runId ?? null }) || !insertion.current) {
              throw new Error('当前编辑器属于另一个对话或另一台 Mac，草稿没有改变。')
            }
            await insertion.current.insert(async () => {
              const path = await resolve()
              if (path === null) return null
              const selectedId = current.current.agentSessionId, client = current.current.client
              const selected = client && selectedId ? (await readMobileConversationSession(client, selectedId)).session : null
              if (!originalEditorTarget() || current.current.client !== originalClient || client !== originalClient || current.current.agentSessionId !== selectedId ||
                !fileUploadScopeMatches(original, { runtimeId: client?.runtimeOwnerIdentity?.()?.runtimeId ?? null,
                hostId: selected?.hostId ?? null, sessionId: selectedId, runId: selected?.run.runId ?? null })) {
                throw new Error('附件已上传，但编辑器已切换，草稿没有改变。')
              }
              return appendNamedFileReference('', path, original.identity.name)
            }, { separate: 'attachment' })
          }} />
            {sessionShortcuts}
          </>}
          active={visible} onCompletionQuery={onCompletionQuery}
          commands={commandSuggestions} promptKeywords={mobileCommands.promptKeywords} references={agentReferences.references}
          {...(agentReferences.issue ? { completionFeedback: agentReferences.issue } : {})}
          tools={referenceTools => <MobileMessageTools referenceTools={referenceTools} refresh={() => { void reading.refresh() }}
            key={JSON.stringify([historyScope, session?.providerId])}
            commands={commandSuggestions} onCommand={item => { void insertSuggestion(item) }}
            onCommandsOpenChange={setCommandMenuOpen} commandsLoading={mobileCommands.loading}
            commandsIssue={mobileCommands.issue} retryCommands={mobileCommands.retry}
            skills={<MobileSkillsPicker client={client} session={session} agentSessionId={agentSessionId} scope={JSON.stringify([historyScope, session?.providerId, session?.workspacePath, session?.run.runId])}
              connected={connection.state === 'connected' && !reading.disconnected} visible={visible} onSelect={item => { void insertSuggestion(item) }} />} />}
          {...(!draftScope && !moteSource && !moteTarget && moteDirectAgent === undefined && client?.forwardRpc && runtimeId &&
            composerPresented && available && session && session.agentSessionId === agentSessionId && conversationStatus.metadata.state === 'active' ? {
            configurationTool: <MobileModelPicker key={JSON.stringify([historyScope, runtimeId, runId, session.providerId, session.nativeHandle?.sessionId])}
              client={client} session={session} runtimeId={runtimeId}
              writable={reading.activity?.process !== 'exited' && reading.activity?.process !== 'interrupted'} />
          } : {})}
          {...(postureControl && session && available && reading.activity?.process !== 'exited' && reading.activity?.process !== 'interrupted' ? { postureTool:
            <MobilePosturePicker key={JSON.stringify([historyScope, runId, postureControl.id])}
              control={postureControl} statusUnconfirmed={!reading.activity} disabled={!available}
              onSet={modeId => { void changePosture(postureChoice(session.providerId, postureControl, modeId)) }} />
          } : {})}
          {...(isWorking && available ? { onInterrupt: () => { void interruptCurrentTurn() } } : {})}
          {...(isWorking && available && !reading.session?.pendingInteraction ? { enterActionLabel: 'Send if ready' } : {})}
          value={draft} disabled={false} placeholder={connection.state !== 'connected' || reading.disconnected ? '离线草稿' : conversationStatus.metadata.state === 'retired' || conversationStatus.metadata.state === 'deleted' ? '保留一份草稿' : '发消息'}
          hasPendingContent={hasPendingAttachments}
          onChange={setDraft} {...(conversationStatus.metadata.state !== 'retired' && conversationStatus.metadata.state !== 'deleted' && attempt?.phase !== 'sending' && !preparing ? {
            onSubmit: () => void submit(true, undefined, draftKey, attachmentControls.current?.captureForSend()),
            onQueue: () => {
              const preparation = attachmentControls.current?.captureForSend()
              void submit(Boolean(moteDirectAgent === false && !isWorking && !reading.session?.pendingInteraction && !preparation),
                undefined, draftKey, preparation)
            }
          } : {})}
          onAttach={onAttach ?? (() => { void attachmentControls.current?.choose() })}
          onPasteImage={file => { void attachmentControls.current?.stageFile(file) }}
          onDropFiles={files => { void attachmentControls.current?.stageFiles(files) }}
          {...(readPastedImage ? { readPastedImage } : {})}
          />
        <div className="mobile-composer-feedback"
          onPointerDownCapture={event => { pressedAction.current = (event.target as Element).closest('button') }}
          onPointerCancelCapture={() => { pressedAction.current = null }}
          onClickCapture={event => {
            const pressed = pressedAction.current
            pressedAction.current = null
            if (event.detail && pressed && pressed !== (event.target as Element).closest('button')) {
              event.preventDefault()
              event.stopPropagation()
            }
          }}>
        {preparationIssue ? <MobileNotice identity={[agentSessionId,preparationIssue]} role="status" className="mobile-compact-notice">{preparationDetail
          ? <NoticeDiagnostics summary={preparationIssue} text={preparationDetail} identity={agentSessionId ?? undefined} copyLabel="复制输入准备诊断" />
          : <p>{preparationIssue}</p>}</MobileNotice> : null}
        {attempt && showAttempt && !representedByConversation(attempt) ? renderPromptAttempt([attemptKey, attempt]) : null}
        {unsent.length ? <details className="mobile-retained-prompts">
          <summary>未发送的附件正文 · {unsent.length} 条</summary>
          {unsent.map(({ key, encoded, saved }) => <div key={key} className="mobile-send-status">
            <div className="mobile-send-status__diagnosis">
              <pre>{saved.body}</pre>
              <button type="button" onClick={() => { void platform.copyText(saved.body, error => setCopyNotice(errorMessage(error)))
                .then(copied => { if (copied) setCopyNotice('已复制原文。') }) }}>复制原文</button>
              <details><summary>原附件 · {saved.uploadIds.length} 个</summary>
                <p>运行 <code>{saved.runId}</code></p>
                {saved.uploadIds.map(id => <p key={id}>上传 <code>{id}</code></p>)}
              </details>
              <details><summary>移除这份原文</summary>
                <p>当前草稿和附件保留，移除的原文无法恢复。</p>
                <button type="button" onClick={() => { void local.saveAttachmentDraft(key, encoded, undefined)
                  .then(saved => setCopyNotice(saved ? '已移除原文。' : '移除未确认，请核对设备记录。')) }}>确认移除原文</button>
              </details>
            </div>
          </div>)}
        </details> : null}
        {visibleRetainedAttempts.length ? <details className="mobile-retained-prompts"><summary>保留的消息 ({visibleRetainedAttempts.length})</summary>
          {visibleRetainedAttempts.map(renderPromptAttempt)}
        </details> : null}
        {clipboardFeedback ? <MobileNotice kind="feedback" identity={[clipboardFeedback]} role="status">{clipboardFeedback}</MobileNotice> : null}
        {postureMessage ? <MobileNotice kind="feedback" identity={[agentSessionId, runId, postureMessage, postureNotice?.details]} role="status">
          {postureNotice?.details ? <NoticeDetails summary={postureMessage}>{postureNotice.details}</NoticeDetails> : postureMessage}
        </MobileNotice> : null}
        </div>
      </div>
    </section>
  </MobileNoticeScope></ClientUiProvider>
}
