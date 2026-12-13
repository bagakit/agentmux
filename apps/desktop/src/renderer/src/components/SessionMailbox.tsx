import { timelineInputVersion } from '../lib/session-timeline-patch'
import { conversationQuotePreview } from '@agentmux/core/conversation-quote'
import { Button } from '@agentmux/client-ui/components/Button'
import { MoteInputReceipt } from './MoteInputReceipt'
import type { PendingDeliveryLayout } from '../lib/pending-delivery-layout'
import { api } from '../lib/api'
import { inputMailboxItemKey, inputMailboxReadFailure, useAgentInputMailbox } from '@agentmux/client-ui/use-agent-input-mailbox'
import { InputMailboxRecord, InputMailboxFrame, inputMailboxPresentation } from '@agentmux/client-ui/components/InputMailboxRecords'
import { ChannelProfileAvatar } from '@agentmux/client-ui/components/ChannelProfileAvatar'
import { InputChannelSummary } from '@agentmux/client-ui/components/InputChannelSummary'
import { getModalOverlayContainer, ModalAttachmentDismissal } from '@agentmux/client-ui/components/Modal'
import { useWorkbenchDocument } from '../lib/workbench-document'
import { useWorkbenchDocumentVisibility } from '../lib/workbench-window-registry'
import { MailboxLocationContext } from './MailboxLocationContext'
import type { OpenHttpLinkOrigin } from '../lib/open-destination'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from 'react'
import type { AgentInputSubmissionReceipt, AgentSessionUserMessage, AgentTimelineSnapshot, AgentMuxMessageMetadata, DurableAgentMuxMessage } from '@agentmux/core'
import { agentPromptInputId } from '@agentmux/core/prompt-condition'
import { agentInputDeliveryKey } from '@agentmux/core/agent-input-receipt'
import { projectSessionInputs } from '@agentmux/core/conversation'
import { projectMailboxInputs, type MailboxInputRow } from '../lib/mailbox-input-projection'
import { InputHistoryList, InputHistoryOriginalRecords, sameOriginalReading } from '@agentmux/client-ui/components/InputHistoryList'
import { MessageDeliveryDisclosure, MessageDeliveryFailure } from '@agentmux/client-ui/components/MessageDeliveryFailure'
import { presentMessageDeliveryFailure } from '@agentmux/client-ui/message-delivery-presentation'
import { useClientUiPlatform } from '@agentmux/client-ui/platform'
import type { AgentInputMailboxItem } from '@agentmux/core/agent-input-mailbox'
import { describeConversationInputSource } from '@agentmux/client-ui/conversation-input-source'
import type { useComposerInputHistory } from '../lib/use-composer-input-history'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { ContinuousProgressControl, type ContinuousProgressSession, type ContinuousProgressStatus } from './ContinuousProgressControl'
import { ComposerPendingDelivery } from './ComposerPendingDelivery'
import { OriginalInputWaitingControl } from './OriginalInputWaitingControl'
import { useMailboxMotion } from './use-mailbox-motion'
import type { EditQueuedMessage } from './ComposerQueuedMessageEditor'
import { ComposerOutbox } from './ComposerOutbox'
import { queuedInputAccepted, type ComposerQueuedMessage, type ArchiveQueuedMessage, type MoveQueuedMessageToDraft } from '../lib/queued-message'
import { QueuedDraftAction } from './QueuedMessageActions'
import type { AgentSteerQueueEntry } from '../store'
import { useAppStoreWhen } from '../lib/use-observed-app-store'
import { useWorkbenchInputArchive } from '../lib/use-workbench-input-archive'
import { archivedInputMatchesSession } from '../lib/workbench-input-archive'
import { serviceNoticeFingerprint, useReadReceipts, type useServiceNotices } from '../lib/use-service-notices'
import { ServiceNoticeRow } from './ServiceNoticeRow'
import { useSessionUserMessages } from '../lib/session-user-messages'
import { useSessionMessages, type SessionMailReading } from '../lib/use-session-messages'
import { MailboxA2A } from './MailboxA2A'
import { MailboxReplies } from './MailboxReplies'
import { useMailboxNotifications } from '../lib/use-mailbox-notifications'
import { MailboxDirectionBar, MailboxWorkspaceNavigation, isMailboxDirection, type MailboxFolder as Folder, type MailboxDirection } from './MailboxWorkspaceNavigation'
import { isImeOwnedKeyboardEvent } from '@agentmux/client-ui/ime-keyboard-event'
import type { AgentSessionControl } from '../../../shared/contracts'
import { ServiceWindowNotice } from './ServiceWindowNotice'
import { MailboxCopyAction, MailboxDraftAction, MailboxEmpty, MailboxRecordRow, MailboxTime, MailboxSourceNotice as SourceNotice } from './MailboxReading'
import { MailboxCollaboration } from './MailboxCollaboration'
import { ConversationMessage, type ConversationReadingProps } from '@agentmux/client-ui/components/ConversationMessage'
import type { ConversationHistoryResourceReader } from '@agentmux/client-ui/components/ConversationResourceImage'
import { ConversationMessageAvatar } from './ConversationMessageAvatar'
import { speakerOf } from '../lib/conversation-speaker'
import { createSpeakerResolver, type ConversationSpeaker } from '@agentmux/client-ui/conversation-speaker'
import { channelProfileKey, useChannelActorProfiles } from '../lib/use-channel-actor-profiles'
import type { RevealMailboxMessage } from '../lib/mailbox-message-navigation'
import { createMailboxMessagesSelector, mailboxInputMessages, mailboxMessageKey as messageKey, isMailboxUserMessage as isUserMessage, type MailboxDisplayItem } from '../lib/session-mailbox-messages'

const ThemeObjectAutomationIcon = semanticIconComponent('object.automation')
const ThemeObjectMailIcon = semanticIconComponent('object.mail')
const ThemeSessionMessagesIcon = semanticIconComponent('object.session-messages')
const ThemeActionCloseIcon = semanticIconComponent('action.close')
const ThemeNavigationBackIcon = semanticIconComponent('navigation.back')
const ThemeNavigationNextIcon = semanticIconComponent('navigation.next')
const automationStatusText: Record<ContinuousProgressStatus, string> = {
  checking: 'Checking…',
  'not-configured': 'Not set up',
  inactive: 'Not enabled',
  active: 'Running',
  paused: 'Paused',
  unconfirmed: 'Status unknown',
  'save-unconfirmed': 'Save unconfirmed'
}
const RevealIcon = semanticIconComponent('action.locate')


type MailboxSelection = { scope: string; folder: Folder; key: string; original?: AgentSessionUserMessage }
type MailboxViewportPosition = { top: number; anchor?: { key: string; offset: number } }

function mailboxLayoutTop(element: HTMLElement): number {
  // Offset parents place the row in the layout while its entrance animation is still moving it.
  let top = element.offsetTop
  for (let parent = element.offsetParent as HTMLElement | null; parent; parent = parent.offsetParent as HTMLElement | null) {
    top += parent.offsetTop + parent.clientTop
  }
  return top
}


function latestFirst(a: number | undefined, b: number | undefined) {
  if (a === undefined) return b === undefined ? 0 : 1
  if (b === undefined) return -1
  return b - a
}

const speakerIdentityKey = (speaker: ConversationSpeaker) => speaker.external
  ? channelProfileKey(speaker.external) : JSON.stringify([speaker.role, speaker.id])

function MessageHistory({ hostId, mailboxOrigin, items, selectedKey, onOpen, onCopy, reading, sessionId, renderNavigation, historyResourceReader, rowsOnly = false, renderContributions, copyInParent = false, embeddedSource = false, suppressDelivery = false, originalInput, inputFailure, renderReceiptAction }: {
  hostId: string
  mailboxOrigin?: OpenHttpLinkOrigin | undefined
  items: readonly MailboxDisplayItem[]; selectedKey: string | null
  onOpen: (key: string, event: MouseEvent<HTMLButtonElement>) => void
  onCopy?: ((text: string) => Promise<boolean>) | undefined
  reading?: ConversationReadingProps | undefined; sessionId?: string | undefined
  historyResourceReader?: ConversationHistoryResourceReader | undefined
  renderNavigation: (item: MailboxDisplayItem, detail?: boolean) => ReactNode
  rowsOnly?: boolean
  renderContributions?(item: MailboxDisplayItem): ReactNode
  copyInParent?: boolean
  embeddedSource?: boolean
  suppressDelivery?: boolean
  originalInput?: AgentInputMailboxItem | undefined
  inputFailure?: AgentInputMailboxItem | undefined
  renderReceiptAction?: (receipt: AgentInputSubmissionReceipt | null | undefined, hostId: string) => ReactNode
}) {
  const platform = useClientUiPlatform()
  // Only the current reading page mounts. Rows read bounded prefixes, never full Markdown.
  const recent = useMemo(() => [...items].sort((a, b) => latestFirst(
    a.message.recordedAt, b.message.recordedAt)), [items])
  const identities = useMemo(() => {
    const result = new Map<string, { speaker: ConversationSpeaker; name: string; avatar: ReactNode; described: ReturnType<NonNullable<ConversationReadingProps['describeSpeaker']>> | undefined }>()
    for (const { message, group } of recent) {
      const author = group?.author.kind === 'system' ? { kind: 'unknown' as const } : group?.author ?? message.author
      const speaker = speakerOf({ ...message, author }) as ConversationSpeaker
      const key = speakerIdentityKey(speaker)
      if (result.has(key)) continue
      const described = speaker.role !== 'unknown' ? reading?.describeSpeaker?.(speaker, 18) : undefined
      const name = described?.name || (author.kind === 'agent' ? `Agent ${author.agentSessionId.slice(0, 8)}`
        : author.kind === 'external' ? `${author.actor.userId} · ${author.actor.application.domain}`
        : author.kind === 'human' ? 'Human' : 'Author unknown')
      result.set(key, { speaker, name, described, avatar: <ChannelProfileAvatar key={JSON.stringify([key, described?.channelProfile?.checkedAt])} url={described?.channelProfile?.profile?.avatarUrl} size={18}>
        {described?.avatar ?? <ConversationMessageAvatar speaker={speaker} name={name}
          size={18} providerId={described?.providerId} project={described?.project} />}
      </ChannelProfileAvatar> })
    }
    return result
  }, [recent, reading?.describeSpeaker])
  const identity = (item: MailboxDisplayItem) => {
    const author = item.group?.author.kind === 'system' ? { kind: 'unknown' as const } : item.group?.author ?? item.message.author
    const speaker = speakerOf({ ...item.message, author }) as ConversationSpeaker
    return { ...identities.get(speakerIdentityKey(speaker))!, speaker }
  }
  const authorLabel = (item: MailboxDisplayItem) => identity(item).name
  const time = (item: MailboxDisplayItem) => item.message.recordedAt
  const state = (item: MailboxDisplayItem) => item.message.deliveryStatus
  const submission = (item: MailboxDisplayItem) => item.group?.nativeAdmitted || item.message.source.kind === 'captured' && item.message.inputSubmission
    ? presentMessageDeliveryFailure({ error: null, inputSubmission: item.message.inputSubmission, nativeAdmitted: item.group?.nativeAdmitted }) : undefined
  const selected = selectedKey ? recent.find(item => messageKey(item) === selectedKey) : undefined
  const selectedInput = selected?.message.source.kind === 'captured' ? originalInput : undefined
  const receipt = selectedInput?.kind === 'controlled' ? selectedInput.receipt : undefined
  const observation = selected ? submission(selected) : undefined
  const retainCaptured = Boolean(inputFailure && observation && receipt?.nativeAdoption?.state !== 'observed' && (!receipt || receipt.status === 'unknown'))
  const deliveryReceipt = retainCaptured ? undefined : receipt
  const moteObservationId = receipt?.moteObservationId ?? (selectedInput?.kind === 'submission' ? selectedInput.moteObservationId : undefined)
  const moteMemberId = receipt?.key.agentSessionId ?? (selectedInput?.kind === 'submission' ? selectedInput.key.agentSessionId : undefined)
  const originalReadFailure = selectedInput && inputFailure
    ? { item: inputFailure, retained: selectedInput !== inputFailure || retainCaptured } : undefined
  const delivery = selected?.group?.nativeAdmitted ? presentMessageDeliveryFailure({ error: null, nativeAdmitted: true,
    inputReceipt: deliveryReceipt ?? undefined, inputSubmission: selected.message.inputSubmission }).title : selectedInput ? inputFailure
    ? inputMailboxReadFailure(inputFailure) === 'admission' ? '本次接纳读取未确认' : '原输入观察未确认'
    : inputMailboxPresentation(selectedInput).state : observation?.title
  const deliveryKind = selected && (deliveryReceipt || observation || originalReadFailure)
    ? presentMessageDeliveryFailure({ error: selectedInput?.failure ?? null, inputReceipt: deliveryReceipt ?? undefined,
      nativeAdmitted: selected.group?.nativeAdmitted, originalReadFailure, inputSubmission: observation ? selected.message.inputSubmission : undefined }).kind
    : undefined
  if (selected) return <MailboxLocationContext origin={mailboxOrigin} sessionId={sessionId}>{(locationSummary, locationDetails) => <article className="composer-mailbox__detail" data-record-key={messageKey(selected)} data-embedded-source={embeddedSource || undefined}>
    <ConversationMessage {...reading} compact recordedIdentity detailsOnlyMetadata copyInParent={copyInParent} messageActions={renderNavigation(selected, true)} {...(sessionId ? { conversationSessionId: sessionId } : {})}
      messageId={messageKey(selected)} {...(selected.reference ? { itemRef: selected.reference } : {})} speaker={identity(selected).speaker} name={authorLabel(selected)}
      content={selected.message.contentParts.length > 0 ? selected.message.contentParts : selected.message.content}
      {...(selected.message.questionAnswers ? { questionAnswers: selected.message.questionAnswers } : {})}
      {...(selected.message.questionDiagnostic ? { questionDiagnostic: selected.message.questionDiagnostic } : {})}
      {...(selected.message.source.kind === 'native' && selected.message.contentParts.length > 0
        ? {} : { copyText: selected.message.content })}
      {...(time(selected) === undefined ? {} : { createdAt: time(selected)! })}
      {...(isUserMessage(selected.original) ? { inputSource: selected.message.source } : {})}
      {...(selected.message.source.kind === 'native' ? { nativeResourceRecord: { source: { providerId: selected.message.source.providerId, nativeSessionId: selected.message.source.nativeSessionId }, recordId: selected.message.source.recordId, ...(selected.message.turnId ? { turnId: selected.message.turnId } : {}) }, ...(historyResourceReader ? { readHistoryResource: historyResourceReader } : {}) } : {})}
      {...(onCopy ? { onCopy } : {})}
      messageDetails={<>{locationSummary}<InputChannelSummary speaker={identity(selected).speaker} described={identity(selected).described} inputs={selected.group?.mailbox} /><dl className="composer-mailbox__record-facts">
        {!isUserMessage(selected.original) ? <><dt>Source</dt><dd>Captured input</dd><dt>Recorded author</dt><dd>{authorLabel(selected)}</dd></> : null}
        <dt>Time</dt><dd><MailboxTime value={time(selected)} complete /></dd>
        {!deliveryReceipt && !observation && !originalReadFailure ? <><dt>Delivery</dt><dd>{selected.message.source.kind === 'native' ? 'Recorded · not a delivery receipt' : delivery ?? (state(selected) === 'complete' ? 'Submission confirmed · CLI acceptance and reply are separate' : 'Delivery not confirmed · Original receipt unavailable')}</dd></> : null}
      </dl>{locationDetails}</>} />
    {!selected.message.content && !(isUserMessage(selected.original) && selected.message.contentParts.length) ? <MailboxEmpty title="No text recorded" /> : null}
    {!embeddedSource && moteObservationId && moteMemberId ? <MoteInputReceipt reference={{ hostId, agentSessionId: moteMemberId }} observationId={moteObservationId} /> : null}
    {!suppressDelivery ? (deliveryReceipt || observation || originalReadFailure ? <MessageDeliveryDisclosure summary={delivery ?? '原输入观察未确认'} kind={deliveryKind}>
      <MessageDeliveryFailure embedded error={selectedInput?.failure ?? null} inputReceipt={deliveryReceipt ?? undefined}
        nativeAdmitted={selected.group?.nativeAdmitted} originalReadFailure={originalReadFailure} inputSubmission={observation ? selected.message.inputSubmission : undefined}
        originalActions={renderReceiptAction?.(deliveryReceipt, hostId)}
        copyText={onCopy ?? (text => platform.copyText(text, () => {}))} />
    </MessageDeliveryDisclosure> : (inputFailure || state(selected) !== 'complete') && selected.message.source.kind !== 'native'
      ? <p className="composer-mailbox__risk">Original delivery receipt is unavailable. The message is retained.</p> : null) : null}
    {renderContributions?.(selected)}
  </article>}</MailboxLocationContext>
  const records = recent.map(item => {
    const quotePreview = identity(item).speaker.role === 'human' ? conversationQuotePreview(item.message.content, 240) : null
    return <li key={messageKey(item)}><MailboxRecordRow recordKey={messageKey(item)} label={authorLabel(item)} text={item.message.content}
    {...(quotePreview === null ? {} : { bodyPreview: quotePreview })}
    avatar={identity(item).avatar} source={<span title={describeConversationInputSource(item.message.source).title}>{describeConversationInputSource(item.message.source).caption}</span>}
    context={identity(item).speaker.external ? <InputChannelSummary speaker={identity(item).speaker} described={identity(item).described} inputs={item.group?.mailbox} /> : null}
    metadata={time(item) === undefined ? null : <MailboxTime value={time(item)} />}
    status={submission(item) ? <span>{submission(item)!.title}</span>
      : state(item) !== 'complete' && item.message.source.kind !== 'native' ? <span className="composer-mailbox__risk">Delivery not confirmed</span> : null}
    actions={renderNavigation(item)} onOpen={onOpen} /></li>
  })
  return rowsOnly ? records : records.length ? <ol className="composer-mailbox__messages" aria-label="Recorded input history">{records}</ol>
    : <MailboxEmpty title="No recorded messages" />
}

/** Folders project durable delivery facts; read receipts never advance delivery state. */
export function SessionMailbox({ pendingLayout, pendingDeliveryObscured = false, inlinePendingId, system, queued: workbenchQueue, archiveOwner, timeline, progressSession, originalProgress, originalMail, progressUnavailable, visible = true, control: propControl, userMessages: propUserMessages, onArchiveQueued, onMoveQueuedToDraft, onMoveQueued, onSendQueued, onCancelQueuedPreparation, onCopyQueued, onEditQueued, receiptTerminal, sendImmediately = false, reading: baseReading, onRevealMessage, mailboxOrigin, children, pendingInteraction = false, noticePresentation, unverifiedDelivery, inputHistory, historyResourceReader, onHistoryVisible }: {
  pendingLayout?: PendingDeliveryLayout | undefined
  pendingDeliveryObscured?: boolean | undefined
  inlinePendingId?: string | undefined
  children?: (mailbox: ReactNode, pending: ReactNode, composerRef: import('react').RefObject<HTMLDivElement | null>) => ReactNode
  /** Presentation of an existing notice, shared by this mailbox and its right dock. */
  unverifiedDelivery?: import('@agentmux/core').AgentTerminalPromptDeliveryState | undefined
  noticePresentation?: { id: string; content: ReactNode } | undefined
  pendingInteraction?: boolean
  inputHistory?: ReturnType<typeof useComposerInputHistory>
  historyResourceReader?: ConversationHistoryResourceReader
  onHistoryVisible?(visible: boolean): void
  onRevealMessage?: RevealMailboxMessage | undefined
  mailboxOrigin?: OpenHttpLinkOrigin | undefined
  reading?: ConversationReadingProps | undefined
  system: ReturnType<typeof useServiceNotices>
  queued: readonly ComposerQueuedMessage[]
  archiveOwner?: { ownerKey: string; target?: { hostId: string; agentSessionId: string }; present(entry: AgentSteerQueueEntry): ComposerQueuedMessage } | undefined
  timeline?: AgentTimelineSnapshot | undefined
  progressSession?: ContinuousProgressSession | undefined
  originalProgress?: import('../../../shared/continuous-progress').OriginalContinuousProgressControl | undefined
  originalMail?: SessionMailReading | undefined
  progressUnavailable?: { message: string; onRefresh?: (() => void) | undefined } | undefined
  visible?: boolean
  /** null retains an explicitly unavailable configured route without borrowing a timeline lookalike. */
  control?: AgentSessionControl | null | undefined
  userMessages?: readonly AgentSessionUserMessage[] | undefined
  onMoveQueuedToDraft?: MoveQueuedMessageToDraft | undefined
  onArchiveQueued?: ArchiveQueuedMessage | undefined
  onMoveQueued?: (id: string, direction: 'up' | 'down') => void
  onSendQueued?: (id: string) => void
  receiptTerminal?: { control: AgentSessionControl; open(runId: string): boolean }
  onCancelQueuedPreparation?: ((id: string) => void) | undefined
  onCopyQueued?: (text: string) => Promise<boolean>
  onEditQueued?: EditQueuedMessage
  sendImmediately?: boolean
}) {
  const document = useWorkbenchDocument()
  const documentVisible = useWorkbenchDocumentVisibility(document)
  const window = document.defaultView!
  const id = useId()
  // Reading intent survives a hidden workface; the native popover may leave top layer meanwhile.
  const [open, setOpen] = useState(false)
  const suspension = useRef<{ scope: string; phase: 'hidden' | 'restoring' } | null>(null)
  const [viewed, setViewed] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const composerRef = useRef<HTMLDivElement>(null)
  const popover = useRef<HTMLDivElement>(null)
  const [popoverNode, setPopoverNode] = useState<HTMLDivElement | null>(null)
  const attachPopover = useCallback((node: HTMLDivElement | null) => {
    popover.current = node
    setPopoverNode(node)
  }, [])
  const dock = useRef<HTMLElement>(null)
  const requestedFolder = useRef<Folder | null>(null)
  const preview = useRef(false)
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  function cancelClose() { clearTimeout(closeTimer.current) }
  useEffect(() => () => cancelClose(), [])
  function pin() { cancelClose(); preview.current = false; setViewed(true) }
  function enter(event: PointerEvent) {
    if (!visible || event.pointerType !== 'mouse' || event.buttons !== 0) return
    cancelClose()
    if (popover.current!.matches(':popover-open')) return
    preview.current = true
    setViewed(false)
    // Native source retains the trigger relationship and implicit anchor. TS's DOM declaration
    // has not yet included this platform option; there is no alternate popover implementation.
    ;(popover.current!.showPopover as (options: { source: HTMLButtonElement }) => void)
      .call(popover.current, { source: trigger.current! })
  }
  function leave(event: PointerEvent) {
    if (!visible || event.pointerType !== 'mouse' || !preview.current) return
    cancelClose()
    closeTimer.current = setTimeout(() => popover.current?.hidePopover(), 180)
  }
  useEffect(() => {
    if (!open || !visible) return
    // The current editor may consume Escape before native light-dismiss. Only a hover preview
    // handles it here; no focus moves and composing Escape remains owned by the editor/IME.
    const dismissPreview = (event: KeyboardEvent) => {
      if (!preview.current || event.key !== 'Escape' || isImeOwnedKeyboardEvent(event)) return
      event.preventDefault(); event.stopPropagation(); popover.current!.hidePopover()
    }
    document.addEventListener('keydown', dismissPreview, true)
    return () => document.removeEventListener('keydown', dismissPreview, true)
  }, [open, visible, document])
  const [folder, setFolder] = useState<Folder>('inbox')
  const agentFolder = useRef<MailboxDirection>('inbox')
  const collaborationEntry = useRef<HTMLButtonElement>(null)
  const collaborationBack = useRef<HTMLButtonElement>(null)
  const automationEntry = useRef<HTMLButtonElement>(null)
  const automationReturn = useRef<{ scope: string; folder: Folder; scroll: number; selection: MailboxSelection | null } | null>(null)
  const automationFocus = useRef<'back' | 'entry' | null>(null)
  const progressVisible = open && visible && folder === 'progress'
  const [progressPresented, setProgressPresented] = useState(false)
  useEffect(() => { if (progressVisible) setProgressPresented(true) }, [progressVisible])
  useEffect(() => { onHistoryVisible?.(open && visible && folder === 'user'); return () => onHistoryVisible?.(false) },
    [open, visible, folder, onHistoryVisible])
  const folderLabels = { inbox: 'Received', outbox: 'Sent', user: 'Inputs', system: 'Notices', progress: 'Automation', collaboration: 'Collaboration' }
  const hasProgress = Boolean(progressSession || originalProgress || progressUnavailable)
  const progressTarget = originalProgress?.identity ?? (progressSession ? JSON.stringify([progressSession.hostId, progressSession.id, progressSession.providerId, progressSession.workspacePath]) : '')
  const [progress, setProgress] = useState<{ target: string; status: ContinuousProgressStatus }>()
  const onProgressStatus = useCallback((status: ContinuousProgressStatus) => setProgress({ target: progressTarget, status }), [progressTarget])
  const progressStatus = progressUnavailable ? 'unconfirmed'
    : progress?.target === progressTarget ? progress.status : 'checking'
  const saveUnconfirmed = progressStatus === 'save-unconfirmed'

  const lookupId = propControl === undefined ? timeline?.agentSessionId : undefined
  const storeSession = useAppStoreWhen(Boolean(lookupId), state =>
    lookupId ? state.sessions.find(session => session.id === lookupId) : undefined)
  const effectiveControl: AgentSessionControl | undefined =
    propControl === null ? undefined : propControl ?? (storeSession?.kind === 'agent' ? storeSession.control : undefined)

  const scope = JSON.stringify([effectiveControl?.hostId, effectiveControl?.agentSessionId ?? timeline?.agentSessionId, effectiveControl?.run.runId,
    inputHistory?.reference?.hostId, inputHistory?.reference?.agentSessionId, archiveOwner?.ownerKey, ...(originalMail ? [originalMail.identity] : [])])
  const archiveVisible = Boolean(archiveOwner && open && visible && documentVisible && folder === 'user')
  const archive = useWorkbenchInputArchive(archiveOwner?.ownerKey, archiveVisible)
  const presentArchived = archiveOwner?.present
  const archiveTarget = archiveOwner?.target
  const archivedQueue = useMemo(() => archiveVisible && presentArchived ? archive.entries.flatMap(({ entry }) =>
    !archiveTarget || archivedInputMatchesSession(entry, archiveTarget.hostId, archiveTarget.agentSessionId) ? [presentArchived(entry)] : []) : [],
  [archiveVisible, archive.entries, archiveTarget, presentArchived])
  // A storage acknowledgement can evict the hot row before the user reads
  // the alert. Keep only that archived row for this attempt, never a send intent.
  const deliveryKey = unverifiedDelivery && JSON.stringify([scope, unverifiedDelivery.run.runId, unverifiedDelivery.submissionId])
  const [dismissedDelivery, dismissDelivery] = useState<string>()
  const [retained, retain] = useState<{ key: string; row: ComposerQueuedMessage }>()
  const current = unverifiedDelivery && workbenchQueue.find(entry => {
    if (entry.inputReceipt?.status !== 'terminal-confirmed' || !entry.archived || !entry.inputOrigin) return false
    const key = agentInputDeliveryKey(entry.inputReceipt.control)
    return key.kind === 'prompt' && entry.inputOrigin.hostId === (effectiveControl ?? inputHistory?.reference)?.hostId &&
      key.agentSessionId === (effectiveControl ?? inputHistory?.reference)?.agentSessionId &&
      key.expectedRun.runId === unverifiedDelivery.run.runId && agentPromptInputId(key) === unverifiedDelivery.submissionId
  })
  const previous = retained && retained.key === deliveryKey ? retained.row : undefined
  const deliveryRecord = current ?? (previous && !workbenchQueue.some(entry => entry.id === previous.id) ? previous : undefined)
  useEffect(() => {
    if (deliveryKey && deliveryRecord && deliveryKey !== dismissedDelivery) {
      if (deliveryRecord !== previous) retain({ key: deliveryKey, row: deliveryRecord })
    } else if (retained) retain(undefined)
  }, [deliveryKey, deliveryRecord, dismissedDelivery, previous, retained])
  const queued = useMemo(() => {
    const missing = !current && deliveryRecord && !archivedQueue.some(entry => entry.id === deliveryRecord.id)
    const local = missing ? [...workbenchQueue, deliveryRecord] : workbenchQueue
    if (!archivedQueue.length) return local
    const workbenchIds = new Set(local.map(entry => entry.id))
    return [...local, ...archivedQueue.filter(entry => !workbenchIds.has(entry.id))]
  }, [workbenchQueue, archivedQueue, current, deliveryRecord])
  const previousScope = useRef(scope)
  const navigationGeneration = useRef(0)
  const [navigationFeedback, setNavigationFeedback] = useState<{ scope: string; key: string; message: string } | null>(null)
  useEffect(() => { ++navigationGeneration.current; setNavigationFeedback(null) }, [scope])
  function renderReveal(item: MailboxDisplayItem, key = messageKey(item)) {
    const feedback = navigationFeedback?.scope === scope && navigationFeedback.key === key ? navigationFeedback.message : null
    return <><button type="button" className="composer-tool composer-mailbox__reveal" aria-label="在对话中查看" title={onRevealMessage ? "在对话中查看原记录" : "当前显示宿主关系未确认，原文仍可阅读、复制与填入草稿"} disabled={!onRevealMessage}
      onClick={async () => {
        if (!onRevealMessage) return
        const action = ++navigationGeneration.current
        setNavigationFeedback(null)
        const result = await onRevealMessage(item.message, item.reference)
        if (action !== navigationGeneration.current) return
        if (result.kind === 'located') popover.current?.hidePopover()
        else if (result.kind === 'unavailable') setNavigationFeedback({ scope, key, message: result.message })
      }}><RevealIcon size={14} aria-hidden="true" /></button>{feedback ? <span className="composer-mailbox__navigation-feedback" role="status">{feedback}</span> : null}</>
  }
  function renderNavigation(item: MailboxDisplayItem, detail = false) {
    const key = messageKey(item)
    return <>{!detail && (inputHistory || onCopyQueued) ? <MailboxCopyAction key={`copy:${scope}:${key}`} value={item.message.content} onCopy={() => inputHistory ? inputHistory.copy(item.message) : onCopyQueued!(item.message.content)} /> : null}{inputHistory && inputHistory.canFill !== false ? <MailboxDraftAction key={`fill:${scope}:${key}`} value={item.message.content} onFill={() => inputHistory.fill(item.message)} /> : null}{renderReveal(item)}</>
  }
  function renderA2ANavigation(messageId: string) {
    const record = displayedMessages.find(item => !isUserMessage(item.original) && item.original.inputRef?.kind === 'message' &&
      item.original.inputRef.messageId === messageId && item.original.inputRef.agentSessionId === mailboxSessionId && item.original.agentSessionId === mailboxSessionId)
    return record ? renderReveal(record, `a2a:${messageId}`) : null
  }
  const [selection, setSelection] = useState<MailboxSelection | null>(null)
  const [queueEditingId, setQueueEditingId] = useState<string | null>(null)
  const body = useRef<HTMLDivElement>(null)
  const explicitUserReveal = useRef<{ scope: string; operationId: string } | null>(null)
  const back = useRef<HTMLButtonElement>(null)
  const positions = useRef<Partial<Record<Folder, { viewport: MailboxViewportPosition; key: string }>>>({})
  const directionReading = useRef<Partial<Record<MailboxDirection, { viewport: MailboxViewportPosition; selection: MailboxSelection | null }>>>({})
  const viewportAfter = useRef<MailboxViewportPosition | null>(null)
  const lastDetail = useRef<MailboxSelection | null>(null)
  const focusAfter = useRef<'back' | 'row' | 'collaboration-back' | 'collaboration-entry' | null>(null)
  const lastReadingFocus = useRef<Element | null>(null)
  function captureListPosition(): MailboxViewportPosition {
    const viewport = body.current
    const top = viewport?.scrollTop ?? 0
    if (!viewport || !top || !isMailboxDirection(folder)) return { top }
    const bounds = viewport.getBoundingClientRect()
    const rows = document.getElementById(`${id}-${folder}`)?.querySelectorAll<HTMLButtonElement>('button[data-record-key]')
    for (const row of rows ?? []) {
      const rect = row.getBoundingClientRect()
      if (rect.bottom > bounds.top && rect.top < bounds.bottom && row.dataset.recordKey) {
        return { top, anchor: { key: row.dataset.recordKey, offset: mailboxLayoutTop(row) - mailboxLayoutTop(viewport) - top } }
      }
    }
    return { top }
  }
  function restoreViewport(position: MailboxViewportPosition) {
    const viewport = body.current
    if (!viewport) return
    const anchor = position.anchor
    const list = anchor && isMailboxDirection(folder) ? document.getElementById(`${id}-${folder}`) : null
    const row = anchor && list?.querySelector<HTMLButtonElement>(`button[data-record-key="${CSS.escape(anchor.key)}"]`)
    viewport.scrollTop = anchor && row
      ? mailboxLayoutTop(row) - mailboxLayoutTop(viewport) - anchor.offset
      : position.top
  }
  function selectRecord(key: string, event: MouseEvent<HTMLButtonElement>) {
    positions.current[folder] = { viewport: captureListPosition(), key }
    focusAfter.current = document.activeElement === event.currentTarget ? 'back' : null
    const original = folder === 'user' ? historyMessages.find(item => messageKey(item) === key)?.message : undefined
    setSelection({ scope, folder, key, ...(original ? { original } : {}) })
  }
  function leaveRecord(event: MouseEvent<HTMLButtonElement>) {
    focusAfter.current = document.activeElement === event.currentTarget ? 'row' : null
    viewportAfter.current = positions.current[folder]?.viewport ?? { top: 0 }
    setSelection(null)
  }
  function chooseFolder(next: Folder) {
    if (next === folder) return
    if (isMailboxDirection(folder)) {
      const selected = selection?.scope === scope && selection.folder === folder ? selection : null
      const viewport = selected ? { top: body.current?.scrollTop ?? 0 } : captureListPosition()
      directionReading.current[folder] = { viewport, selection: selected }
    }
    const saved = isMailboxDirection(next) ? directionReading.current[next] : undefined
    if (isMailboxDirection(next)) agentFolder.current = next
    focusAfter.current = null
    viewportAfter.current = saved?.viewport ?? { top: 0 }
    setSelection(saved?.selection ?? null)
    setFolder(next)
  }
  function openCollaboration() {
    chooseFolder('collaboration')
    focusAfter.current = 'collaboration-back'
  }
  function returnFromCollaboration() {
    chooseFolder(agentFolder.current)
    focusAfter.current = 'collaboration-entry'
  }
  function openAutomation(event: MouseEvent<HTMLButtonElement>) {
    automationReturn.current = { scope, folder, selection, scroll: body.current?.scrollTop ?? 0 }
    automationFocus.current = document.activeElement === event.currentTarget ? 'back' : null
    chooseFolder('progress')
  }
  function returnToMessages() {
    const origin = automationReturn.current?.scope === scope ? automationReturn.current : null
    automationFocus.current = 'entry'
    const next = origin?.folder ?? 'user'
    chooseFolder(next)
    if (!isMailboxDirection(next)) {
      viewportAfter.current = { top: origin?.scroll ?? 0 }
      setSelection(origin?.selection ?? null)
    }
  }

  const {
    messages: hookUserMessages,
    sourceMessages: hookSourceMessages,
    conversation: hookConversation,
    hasMore,
    loadEarlier,
    refresh: refreshStandalone,
    error: standaloneHistoryError,
    observationError: standaloneObservationError,
    windowFrozen: standaloneWindowFrozen
  } = useSessionUserMessages(effectiveControl, { enabled: !inputHistory && open && visible && folder === 'user' })
  // Composer owns the original native window when supplied. Notices and recovery
  // must describe that same window rather than opening an independent reader.
  const { error: historyError, observationError, windowFrozen, refresh } = inputHistory?.nativeReading ?? {
    error: standaloneHistoryError, observationError: standaloneObservationError, windowFrozen: standaloneWindowFrozen, refresh: refreshStandalone
  }

  const effectiveUserMessages = propUserMessages ?? inputHistory?.sourceMessages ?? hookSourceMessages

  const mailboxSessionId = effectiveControl?.agentSessionId ?? inputHistory?.reference?.agentSessionId ?? originalMail?.reference.agentSessionId ?? timeline?.agentSessionId
  const inputMailboxHost = effectiveControl?.hostId ?? inputHistory?.reference?.hostId ?? ''
  const readInputMailbox = useCallback((input: import('@agentmux/core/agent-input-mailbox').AgentInputMailboxRead) =>
    inputHistory?.inputMailboxRead ? inputHistory.inputMailboxRead(input)
      : api.sessions.inputMailbox({ hostId: inputMailboxHost, agentSessionId: input.agentSessionId }, input), [inputMailboxHost, inputHistory?.inputMailboxRead])
  const inputMailbox = useAgentInputMailbox({ hostId: inputMailboxHost, agentSessionId: mailboxSessionId ?? '',
    enabled: open && visible && folder === 'user' && Boolean(inputMailboxHost && mailboxSessionId) && (!originalMail || Boolean(inputHistory?.inputMailboxRead)), read: readInputMailbox })
  useEffect(() => {
    if (!open || !visible || !inputMailboxHost || !mailboxSessionId || inputHistory?.inputMailboxRead || originalMail) return
    return api.sessions.onEvent(event => {
      if (event.type !== 'core' || event.hostId !== inputMailboxHost) return
      const fact = event.event
      if (fact.type === 'agent-input-recorded' && fact.agentSessionId === mailboxSessionId ||
          fact.type === 'agent-input' && fact.receipt.key.agentSessionId === mailboxSessionId ||
          fact.type === 'connection-state' && fact.state === 'restored') void inputMailbox.refresh()
    })
  }, [open, visible, inputMailboxHost, mailboxSessionId, inputMailbox.refresh, inputHistory?.inputMailboxRead, originalMail])
  const selectDisplayedMessages = useMemo(createMailboxMessagesSelector, [])
  const displayedMessages = useMemo(() => selectDisplayedMessages(mailboxSessionId,timeline,effectiveUserMessages,effectiveControl?.hostId),
    [selectDisplayedMessages,mailboxSessionId,timelineInputVersion(timeline),effectiveUserMessages,effectiveControl?.hostId])
  const sent = useMemo(() => displayedMessages.filter(item => item.message.author.kind !== 'agent'), [displayedMessages])
  const messageReference = useMemo(() => originalMail?.reference ?? ({ hostId: inputMailboxHost, agentSessionId: mailboxSessionId ?? '' }), [originalMail, inputMailboxHost, mailboxSessionId])
  const canReadMessages = Boolean(originalMail || effectiveControl && inputMailboxHost && mailboxSessionId)
  const incomingWindow = useSessionMessages({ ...messageReference, direction: 'incoming', enabled: visible && canReadMessages, reading: originalMail })
  const outgoingWindow = useSessionMessages({ ...messageReference, direction: 'outgoing', enabled: open && visible && folder === 'outbox' && canReadMessages, reading: originalMail })
  // The public participant query includes self-addressed records; these two faces explicitly mean other Agents.
  const otherAgent = (item: AgentMuxMessageMetadata) => item.envelope.senderSessionId !== item.envelope.recipientSessionId ||
    Boolean(item.envelope.senderRuntimeId && item.envelope.recipientRuntimeId && item.envelope.senderRuntimeId !== item.envelope.recipientRuntimeId)
  const incoming = useMemo(() => incomingWindow.items.filter(otherAgent), [incomingWindow.items])
  const outgoing = useMemo(() => outgoingWindow.items.filter(otherAgent), [outgoingWindow.items])
  const notificationMessages = useMemo(() => [...incoming, ...outgoing], [incoming, outgoing])
  const notifications = useMailboxNotifications(messageReference, originalMail ? [] : notificationMessages)
  const readMessage = useCallback(async (messageId: string) => {
    const result = await (originalMail ? originalMail.read(messageId) : api.sessions.readMessage(messageReference, messageId))
    if (result.hostId !== messageReference.hostId) throw new Error('The original message Host changed. Reading is kept; refresh the original Host.')
    return result.message
  }, [messageReference, originalMail])
  // Original sequence and MID are immutable. Receipt updates never make a human-read message unread.
  const fingerprints = useMemo(() => Object.fromEntries(incoming.map(item => [JSON.stringify([inputMailboxHost, item.envelope.messageId]), String(item.sequence)])), [incoming, inputMailboxHost])
  // A requested page is not a complete journal snapshot and cannot prune prior human reads.
  const receipts = useReadReceipts(`mail:${originalMail ? JSON.stringify([originalMail.runtimeId, originalMail.reference.agentSessionId]) : mailboxSessionId ?? ''}`, fingerprints, canReadMessages, false)
  const unread = receipts.unread.length
  const notices = useMemo(() => [...system.notices].sort((a, b) => latestFirst(a.observedAt, b.observedAt)), [system.notices])

  const wanted = selection?.scope === scope && selection.folder === folder ? selection.key : null
  const selectedQueue = wanted && folder === 'user' ? queued.find(item => `queue:${item.id}` === wanted) : undefined
  const sourceMessages = useMemo(() => displayedMessages.map(item => item.message), [displayedMessages])
  const historySource = inputHistory?.sourceMessages ?? sourceMessages
  const sourceHosts = new Set([timeline?.sourceHostId, hookConversation.reading?.timeline.reference?.hostId].filter((host): host is string => Boolean(host)))
  const sourceHostId = inputHistory ? inputHistory.sourceHostId : sourceHosts.size === 1 ? [...sourceHosts][0] : undefined
  const inputGroups = useMemo(() => projectSessionInputs({ hostId: inputMailboxHost, agentSessionId: mailboxSessionId ?? '',
    ...(sourceHostId ? { sourceHostId } : {}), messages: historySource, inputs: inputHistory?.inputs ?? hookUserMessages,
    mailbox: inputMailbox.items }).filter(group => group.author.kind !== 'agent' && group.author.kind !== 'system' ||
      // Reclassification changes the list after leaving an already opened original journal.
      group.mailbox.some(item => inputMailboxItemKey(inputMailboxHost, item) === wanted)),
  [inputMailboxHost, mailboxSessionId, sourceHostId, historySource, inputHistory?.inputs, hookUserMessages, inputMailbox.items, wanted])
  const historyMessages = useMemo(() => mailboxInputMessages(inputGroups, sourceHostId), [inputGroups, sourceHostId])
  const inputProjection = useMemo(() => projectMailboxInputs({ hostId: inputMailboxHost, sourceHostId, groups: inputGroups, queued, retainedLocal: selectedQueue }),
    [inputMailboxHost, sourceHostId, inputGroups, queued, selectedQueue])
  const { pending, pendingIntents } = inputProjection
  const unconfirmed = deliveryRecord && inputProjection.visibleQueue.find(entry =>
    entry.id === deliveryRecord.id && !queuedInputAccepted(entry))
  const pendingPreview = useMemo(() => inlinePendingId ? pendingIntents.filter(item => item.id !== inlinePendingId) : pendingIntents, [pendingIntents, inlinePendingId])
  const pendingCount = pendingIntents.filter(item => !queuedInputAccepted(item)).length
  const hasUserInputs = pending.length + inputProjection.rows.length > 0
  // Re-evaluate priority only on opening. A new arrival never moves the reader's selected folder.
  function openFolder(): Folder {
    return receipts.unread.length ? 'inbox' : system.unread.length ? 'system' : hasUserInputs || sent.length ? 'user' : 'inbox'
  }
  useEffect(() => {
    if (!open || !visible || !viewed) return
    if (folder === 'inbox' && !(selection?.scope === scope && selection.folder === 'inbox') && receipts.unread.length) receipts.acknowledge(receipts.unread)
    if (folder === 'system' && system.unread.length) system.acknowledge(system.unread)
  }, [open, visible, viewed, folder, receipts, system, selection, scope])
  const selectedNotice = wanted && folder === 'system' ? notices.find(item => `notice:${item.id}:${serviceNoticeFingerprint(item)}` === wanted) : undefined
  const query = inputHistory?.history.query ?? ''
  const rows = inputProjection.rows.filter(row => !query || row.key === wanted ||
    (row.kind === 'journal' ? row.group.messages.length > 0 || inputMailboxPresentation(row.item).text?.includes(query)
      : row.kind === 'local' ? row.item.text.includes(query) : true))
  const { journalRows } = inputProjection
  const selectedQueueRow = selectedQueue ? rows.find(row => row.kind === 'local' && row.item.id === selectedQueue.id) : undefined
  const selectedQueueHistory = selectedQueueRow?.kind === 'local' ? selectedQueueRow.history : undefined
  const groupedMailbox = { ...inputMailbox, items: journalRows.map(row => row.item),
    failures: inputMailbox.failures.filter(item => journalRows.some(row => row.key === inputMailboxItemKey(inputMailboxHost, item))) }
  const journalFailures = new Map(groupedMailbox.failures.map(item => [inputMailboxItemKey(inputMailboxHost, item), item]))
  // The opened original is one reading intent, independent of revisions or later author/group changes.
  // Only that exact source version may borrow the current group's related contributions.
  const selectedOriginal = wanted && folder === 'user' ? selection?.original : undefined
  const selectedGroup = selectedOriginal ? inputGroups.find(group => group.messages.some(message => sameOriginalReading(message, selectedOriginal))) : undefined
  const selectedMessage = selectedOriginal ? mailboxInputMessages([{ id: selectedGroup?.id ?? selectedOriginal.id,
    primary: selectedOriginal, messages: [selectedOriginal, ...selectedGroup?.messages.filter(message => !sameOriginalReading(message, selectedOriginal)) ?? []],
    ...(selectedGroup?.nativeAdmitted ? { nativeAdmitted: true } : {}), mailbox: [], author: selectedGroup?.author ?? selectedOriginal.author }], sourceHostId)[0] : undefined
  const selectedJournal = wanted && folder === 'user' ? journalRows.find(row => row.key === wanted) : undefined
  const detail = Boolean(selectedNotice || selectedQueue || selectedMessage || selectedJournal || (folder === 'inbox' || folder === 'outbox') && wanted?.startsWith('a2a:'))
  const channelGroups = folder !== 'user' ? [] : selectedJournal ? [selectedJournal.group] : selectedMessage?.group ? [selectedMessage.group]
    : rows.flatMap(row => row.kind === 'local' ? [] : [row.group])
  const channelAuthors = channelGroups.flatMap(group => [group.author,
    ...(selectedJournal || selectedMessage ? group.messages.map(message => message.author) : [])])
    .flatMap(author => author.kind === 'external' ? [author] : [])
  const channelOwner = sourceHostId && channelGroups.every(group => group.messages.every(message =>
    !message.sourceRecord || message.sourceRecord.record.hostId === sourceHostId))
    ? { hostId: inputMailboxHost, sourceHostId } : undefined
  const channelProfiles = useChannelActorProfiles(channelAuthors, channelOwner, open && visible && documentVisible && folder === 'user')
  const reading = useMemo(() => {
    if (!channelAuthors.length) return baseReading
    const external = createSpeakerResolver({ lookupExternal: author => channelProfiles.get(channelProfileKey(author)) })
    return { ...baseReading, describeSpeaker: ((speaker, size) => speaker.role === 'external' ? external(speaker) :
      baseReading?.describeSpeaker?.(speaker, size) ?? external(speaker)) satisfies NonNullable<ConversationReadingProps['describeSpeaker']> }
  }, [baseReading, channelProfiles, channelAuthors.length])
  const messageReading = useMemo(() => {
    if (!originalMail || !reading) return reading
    const { describeSpeaker: _unqualifiedName, ...originalReading } = reading
    return originalReading
  }, [originalMail, reading])
  function renderReceiptAction(receipt: AgentInputSubmissionReceipt | null | undefined, hostId: string) {
    if (!receiptTerminal || receiptTerminal.control.hostId !== hostId || receipt?.status !== 'terminal-confirmed') return null
    const { agentSessionId, expectedRun } = agentInputDeliveryKey(receipt.control)
    if (agentSessionId !== receiptTerminal.control.agentSessionId || expectedRun.runId !== receiptTerminal.control.run.runId) return null
    return <button type="button" onClick={() => {
      if (receiptTerminal.open(expectedRun.runId)) popover.current?.hidePopover()
    }}>Open original terminal</button>
  }
  function queueRecordProps() {
    return { sessionId: mailboxSessionId, selectedId: selectedQueue?.id ?? null, reading, pendingInteraction,
      editingId: queueEditingId, onEditingIdChange: setQueueEditingId, historyConfirmed: Boolean(selectedQueueHistory),
      onSelect: (key: string) => { focusAfter.current = null; setSelection({ scope, folder: 'user', key: `queue:${key}` }) },
      renderReceiptAction: (entry: ComposerQueuedMessage) => entry.inputOrigin ? renderReceiptAction(entry.inputReceipt, entry.inputOrigin.hostId) : null,
      ...(onArchiveQueued ? { onArchive: onArchiveQueued } : {}), ...(onCopyQueued ? { onCopy: onCopyQueued } : {}),
      ...(selectedQueueHistory ? { onHistory: () => setSelection({ scope, folder: 'user', key: messageKey({ message: selectedQueueHistory }), original: selectedQueueHistory }) } : {}),
      ...(inputHistory && inputHistory.canFill !== false ? { onFill: inputHistory.fillText } : {}) }
  }
  function renderPending(records: readonly ComposerQueuedMessage[] = pending) {
    const query = inputHistory?.history.query ?? ''
    return <ComposerOutbox {...queueRecordProps()} queued={records} query={query} hideHeading
      onCancelPreparation={onCancelQueuedPreparation} {...(onMoveQueued ? { onMove: onMoveQueued } : {})} onMoveToDraft={onMoveQueuedToDraft}
      {...(onEditQueued ? { onEdit: onEditQueued } : {})} sendImmediately={sendImmediately} {...(onSendQueued ? { onSend: onSendQueued } : {})} />
  }
  function renderOriginalHistory(messages: readonly AgentSessionUserMessage[], options?: { primaryText?: string | null; suppressDuplicateReceipt?: boolean }) {
    const toOriginalItem = (message: AgentSessionUserMessage) => {
      const group = inputGroups.find(group => group.messages.some(original => sameOriginalReading(original, message)))
      const original = mailboxInputMessages([{ id: message.id, primary: message, messages: [message], mailbox: [], author: message.author,
        ...(group?.nativeAdmitted ? { nativeAdmitted: true } : {}) }], sourceHostId)[0]
      return { group, original }
    }
    return <InputHistoryOriginalRecords messages={messages} compact primaryText={options?.primaryText}
      onCopy={message => inputHistory ? inputHistory.copy(message) : onCopyQueued ? onCopyQueued(message.content) : Promise.resolve(false)}
      {...(inputHistory && inputHistory.canFill !== false ? { onFill: inputHistory.fill } : {})}
      renderSourceActions={message => {
        const { original } = toOriginalItem(message)
        return original ? renderReveal(original, `source:${message.id}`) : null
      }}
      onRead={(message, sourceActions) => {
        const { group, original } = toOriginalItem(message)
        const originalInput = group?.mailbox.length === 1 ? group.mailbox[0] : undefined
        const inputFailure = originalInput ? journalFailures.get(inputMailboxItemKey(inputMailboxHost, originalInput)) : undefined
        const suppressDelivery = Boolean(options?.suppressDuplicateReceipt && !inputFailure)
        return original ? <MessageHistory hostId={inputMailboxHost} mailboxOrigin={mailboxOrigin} items={[original]} selectedKey={messageKey(original)} copyInParent embeddedSource suppressDelivery={suppressDelivery}
          originalInput={suppressDelivery ? undefined : originalInput} inputFailure={inputFailure}
          onOpen={selectRecord} reading={reading} sessionId={mailboxSessionId} renderNavigation={() => sourceActions ?? null}
          renderReceiptAction={renderReceiptAction}
          historyResourceReader={historyResourceReader} /> : null
      }} />
  }
  function renderContributions(item: MailboxDisplayItem) {
    return renderOriginalHistory(item.group?.messages.filter(message => message !== item.message) ?? [], { primaryText: item.message.content })
  }
  function renderJournal(row: Extract<MailboxInputRow, { kind: 'journal' }>, detailOnly = false) {
    const observationId = row.item.kind === 'controlled' ? row.item.receipt?.moteObservationId : row.item.moteObservationId
    const memberId = row.item.kind === 'controlled' ? row.item.intent.key.agentSessionId : row.item.key.agentSessionId
    const current = journalFailures.get(row.key)
    const view = inputMailboxPresentation(row.item, row.group.nativeAdmitted)
    const primaryItem = row.group.primary ? mailboxInputMessages([{ ...row.group, mailbox: [] }], sourceHostId)[0] : undefined
    const copyValue = view.copyText ?? view.text
    const listCopy = view.text !== null && (onCopyQueued || inputHistory && primaryItem)
      ? <MailboxCopyAction key={`copy:${scope}:${row.key}`} value={copyValue!} onCopy={() => onCopyQueued ? onCopyQueued(copyValue!) : inputHistory!.copy(primaryItem!.message)} />
      : view.text === null && primaryItem && inputHistory
        ? <MailboxCopyAction key={`copy:${scope}:${row.key}`} value={primaryItem.message.content} onCopy={() => inputHistory.copy(primaryItem.message)} />
        : null
    const draftText = view.previewText ?? view.text
    const localOriginal = row.local.find(entry => entry.inputImages?.length && entry.text === draftText &&
      entry.inputOrigin?.hostId === inputMailboxHost && agentPromptInputId(entry.inputOrigin.key) === agentPromptInputId(
        row.item.kind === 'controlled' ? row.item.intent.key : row.item.key))
    const fillAction = inputHistory && inputHistory.canFill !== false
      ? (localOriginal ? <QueuedDraftAction key={`fill:${scope}:${row.key}`} entry={localOriginal} onFill={inputHistory.fillText} />
        : view.text !== null
        ? <MailboxDraftAction key={`fill:${scope}:${row.key}`} value={view.previewText ?? view.text} onFill={() => inputHistory.fillText(view.previewText ?? view.text!)} />
        : primaryItem
          ? <MailboxDraftAction key={`fill:${scope}:${row.key}`} value={primaryItem.message.content} onFill={() => inputHistory.fill(primaryItem.message)} />
          : null)
      : null
    const revealAction = primaryItem ? renderReveal(primaryItem, `journal:${row.key}`) : null
    const listActions = listCopy || fillAction || revealAction ? <>{listCopy}{fillAction}{revealAction}</> : undefined
    const detailActions = fillAction || revealAction ? <>{fillAction}{revealAction}</> : undefined
    const actionReceipt = current?.kind === 'controlled' && current.receipt ? current.receipt
      : row.item.kind === 'controlled' ? row.item.receipt : undefined
    const receiptActions = detailOnly && actionReceipt
      ? renderReceiptAction(actionReceipt, inputMailboxHost) ?? (row.local.length === 0
        ? <OriginalInputWaitingControl hostId={inputMailboxHost} receipt={actionReceipt} nativeAdmitted={row.group.nativeAdmitted} onRefresh={inputMailbox.refresh} /> : undefined)
      : undefined
    const localRetainedOnly = view.text !== null
    const localOutbox = detailOnly && row.local.length ? <ComposerOutbox {...queueRecordProps()}
      queued={row.local} selectedId={selectedQueue?.id ?? row.local[0]!.id} rowsOnly retainedActionsOnly={localRetainedOnly}
      renderReceiptAction={undefined}
      onSelect={() => {}}
      onCancelPreparation={onCancelQueuedPreparation} onMoveToDraft={onMoveQueuedToDraft}
      {...(onEditQueued ? { onEdit: onEditQueued } : {})} {...(onSendQueued ? { onSend: onSendQueued } : {})} /> : null
    return <InputMailboxRecord key={row.key} compact externalSelection expanded={detailOnly} detailOnly={detailOnly}
      hostId={inputMailboxHost} item={row.item} group={row.group} failed={current}
      reading={reading} onCopy={onCopyQueued} onOpen={selectRecord} receiptActions={receiptActions}
      actions={detailOnly ? undefined : listActions}
      messageActions={detailOnly ? detailActions : undefined}
      related={detailOnly ? <>{observationId ? <MoteInputReceipt reference={{ hostId: inputMailboxHost, agentSessionId: memberId }} observationId={observationId} /> : null}{renderOriginalHistory(row.group.messages, { primaryText: view.text, suppressDuplicateReceipt: row.item.kind === 'controlled' && !current && Boolean(row.item.receipt || row.group.nativeAdmitted) })}</> : null}
      local={localOutbox ? (localRetainedOnly ? localOutbox : <ol className="composer-mailbox__messages">{localOutbox}</ol>) : null} />
  }
  function renderRecorded() {
    return rows.length ? <ol className="composer-mailbox__messages" aria-label="Recorded input history">{rows.map(row => {
      if (row.kind === 'journal') return renderJournal(row)
      if (row.kind === 'local') return <ComposerOutbox key={row.key} {...queueRecordProps()} queued={[row.item]} rowsOnly
        {...(row.history ? { onHistory: () => setSelection({ scope, folder: 'user', key: messageKey({ message: row.history! }), original: row.history! }) } : {})} />
      const item = mailboxInputMessages([row.group], sourceHostId)[0]!
      return <MessageHistory key={row.key} hostId={inputMailboxHost} mailboxOrigin={mailboxOrigin} items={[item]} selectedKey={null} rowsOnly
        onOpen={selectRecord} onCopy={onCopyQueued} reading={reading} sessionId={mailboxSessionId} renderNavigation={renderNavigation}
        historyResourceReader={historyResourceReader} />
    })}</ol> : archive.loading || archive.error ? null : <MailboxEmpty title={query || archive.nextCursor !== null ? 'No matching records in this window' : 'No recorded messages'} />
  }

  useLayoutEffect(() => {
    if (previousScope.current !== scope) {
      previousScope.current = scope
      setQueueEditingId(null)
      const ownedFocus = document.activeElement === document.body && lastReadingFocus.current && !lastReadingFocus.current.isConnected
      positions.current = {}; directionReading.current = {}; lastReadingFocus.current = null; focusAfter.current = null
      viewportAfter.current = null; lastDetail.current = null
      agentFolder.current = isMailboxDirection(folder) ? folder : 'inbox'
      automationReturn.current = null; automationFocus.current = null
      if (body.current) body.current.scrollTop = 0
      if (selection) setSelection(null)
      if (ownedFocus) (document.getElementById(`${id}-${folder}-tab`) ?? collaborationBack.current ?? popover.current?.querySelector<HTMLButtonElement>('[aria-label="Back to messages"]'))?.focus({ preventScroll: true })
      return
    }
    if (selection && !detail && !selectedQueue && visible && documentVisible && !archive.loading) {
      if (document.activeElement === document.body && lastReadingFocus.current) focusAfter.current = 'row'
      viewportAfter.current = positions.current[folder]?.viewport ?? { top: 0 }
      setSelection(null)
      return
    }
    if (!open) { focusAfter.current = null; return }
    const target = focusAfter.current
    focusAfter.current = null
    const position = viewportAfter.current ?? (detail && selection !== lastDetail.current ? { top: 0 } : null)
    viewportAfter.current = null
    lastDetail.current = detail ? selection : null
    if (position) restoreViewport(position)
    if (target === 'back') back.current?.focus({ preventScroll: true })
    if (target === 'collaboration-back') collaborationBack.current?.focus({ preventScroll: true })
    if (target === 'collaboration-entry') (collaborationEntry.current ?? document.getElementById(`${id}-${folder}-tab`))?.focus({ preventScroll: true })
    if (target === 'row') {
      const saved = positions.current[folder]
      const row = saved ? Array.from(body.current?.querySelectorAll<HTMLButtonElement>('button[data-record-key]') ?? []).find(row => row.dataset.recordKey === saved.key) : null
      ;(row ?? document.getElementById(`${id}-${folder}-tab`))?.focus({ preventScroll: true })
    }
    if (folder === 'progress' && automationFocus.current === 'back') {
      automationFocus.current = null
      popover.current?.querySelector<HTMLButtonElement>('[aria-label="Back to messages"]')?.focus({ preventScroll: true })
    }
    if (folder !== 'progress' && automationFocus.current === 'entry') {
      automationFocus.current = null
      automationEntry.current?.focus({ preventScroll: true })
    }
  }, [open, detail, selectedQueue, selection, scope, folder, id, visible, documentVisible, archive.loading])
  useLayoutEffect(() => {
    if (!open || !visible) return
    const panel = popoverNode, editor = trigger.current?.closest<HTMLElement>('.composer')
    if (!panel || panel !== popover.current || !panel.isConnected || !editor?.isConnected) return
    const region = editor.closest<HTMLElement>('[data-workbench-region-id]')
    const measure = () => {
      const c = editor.getBoundingClientRect(), r = region?.getBoundingClientRect()
      if (c.width <= 0) return
      // The native CSS anchor is the whole editor; bound only this open surface to its actual available space.
      panel.style.maxWidth = `${Math.max(1, Math.min(440, (r?.width ?? c.width) - 12))}px`
      panel.style.maxHeight = `${Math.max(1, Math.min(560, Math.min(c.top, window.innerHeight) - Math.max(0, r?.top ?? 0) - 12))}px`
    }
    measure()
    const observer = new window.ResizeObserver(measure); observer.observe(editor); if (region) observer.observe(region)
    window.addEventListener('resize', measure)
    return () => { observer.disconnect(); window.removeEventListener('resize', measure) }
  }, [open, visible, document, popoverNode])
  useLayoutEffect(() => {
    const panel = popoverNode
    if (!panel || panel !== popover.current || !panel.isConnected) return
    if (suspension.current && suspension.current.scope !== scope) {
      suspension.current = null
      if (!panel.matches(':popover-open')) { setOpen(false); return }
    }
    if (!visible) {
      cancelClose()
      if (panel.matches(':popover-open')) {
        suspension.current = { scope, phase: 'hidden' }
        // Native presentation can open before its asynchronous toggle reaches React.
        if (!open) setOpen(true)
        panel.hidePopover()
      }
    } else if (open && suspension.current?.scope === scope && !panel.matches(':popover-open')) {
      if (!trigger.current?.isConnected) return
      suspension.current = { scope, phase: 'restoring' }
      ;(panel.showPopover as (options: { source: HTMLButtonElement }) => void)
        .call(panel, { source: trigger.current! })
    }
  }, [open, visible, scope, popoverNode])
  const motion = useMailboxMotion(popover, dock, open, visible, scope)
  const readingMounted = open || motion.retaining
  const collaborationAvailable = Boolean(effectiveControl || originalMail)
  const collaborationVisible = folder === 'collaboration'
  const retainCollaboration = folder === 'progress' && automationReturn.current?.scope === scope && automationReturn.current.folder === 'collaboration'
  const directionWindow = folder === 'outbox' ? outgoingWindow : incomingWindow
  // Retain the original reading DOM through exit paint so its native anchor baseline
  // cannot jump; native closed/inert state and delivery facts already apply immediately.
  useEffect(() => { if (!readingMounted) setSelection(null) }, [readingMounted])
  useLayoutEffect(() => {
    const intent = explicitUserReveal.current
    if (!intent) return
    if (intent.scope !== scope) { explicitUserReveal.current = null; return }
    if (!open || folder !== 'user') return
    explicitUserReveal.current = null
    const row = Array.from(body.current?.querySelectorAll<HTMLElement>('[data-record-key]') ?? [])
      .find(node => node.dataset.recordKey === `queue:${intent.operationId}`)
    row?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [open, folder, scope, selection])
  const mailboxLabel = `Mailbox: Agent messages ${unread} unread in loaded messages, Inputs ${pendingCount} pending, Notices ${system.unread.length} need attention${hasProgress ? `. Automation: ${automationStatusText[progressStatus]}` : ''}`
  const noticeNeedsAction = !unread && system.unread.some(item => item.action || item.notice.kind === 'process-degraded')
  function showUserMessages(operationId: string) {
    motion.captureSource(Array.from(dock.current?.querySelectorAll<HTMLElement>('[data-operation-id]') ?? []).find(node => node.dataset.operationId === operationId))
    explicitUserReveal.current = { scope, operationId }
    requestedFolder.current = 'user'
    pin(); chooseFolder('user')
    const journal = journalRows.find(row => row.local.some(item => item.id === operationId))
    setSelection({ scope, folder: 'user', key: journal?.key ?? `queue:${operationId}` })
    if (open) { requestedFolder.current = null; return }
    ;(popover.current!.showPopover as (options: { source: HTMLButtonElement }) => void)
      .call(popover.current, { source: trigger.current! })
  }
  const inlineNotice = noticePresentation?.content ?? (unconfirmed && deliveryKey !== dismissedDelivery
    ? <div className="composer-feedback" role="status" data-operation-id={unconfirmed.id}>
        <span>已写入终端，Agent 接收未确认</span>
        <button type="button" onClick={() => showUserMessages(unconfirmed.id)}>查看原消息</button>
        <button type="button" aria-label="关闭投递提示" onClick={() => dismissDelivery(deliveryKey)}><ThemeActionCloseIcon size={12} /></button>
      </div>
    : null)
  const mailbox = <>
    <button ref={trigger} type="button" className="composer__mailbox" data-unread={unread > 0}
      aria-label={mailboxLabel}
      title={mailboxLabel} popoverTarget={id} popoverTargetAction="toggle"
      onPointerEnter={enter} onPointerLeave={leave}
      onClick={(event) => { if (preview.current && popover.current!.matches(':popover-open')) { event.preventDefault(); pin() } }}>
      <span className="composer-mailbox__mark" aria-hidden="true">
        <ThemeSessionMessagesIcon size={16} className="composer-mailbox__envelope" />
        {noticeNeedsAction ? <span className="composer-mailbox__attention" /> : null}
        {unread ? <span className="composer-mailbox__unread">{unread > 99 ? '99+' : unread}</span> : null}
      </span>
    </button>
    <div ref={attachPopover} id={id} popover="auto" className="composer-mailbox" aria-label="Mailbox" data-view={folder === 'progress' ? 'automation' : 'messages'}
      data-agent-reading={isMailboxDirection(folder) || folder === 'collaboration' ? '' : undefined}
      data-state={open && visible ? 'open' : 'closed'} inert={!open || !visible}
      onBeforeToggle={event => {
        if (event.target !== event.currentTarget) return
        if (event.newState === 'open' && suspension.current?.scope !== scope) {
          const requested = requestedFolder.current
          const next = requested ?? openFolder()
          requestedFolder.current = null
          agentFolder.current = isMailboxDirection(next) ? next : 'inbox'
          directionReading.current = {}
          positions.current = {}
          viewportAfter.current = { top: 0 }
          if (!requested) setSelection(null)
          setFolder(next)
          if (!preview.current) setViewed(true)
        }
        event.currentTarget.inert = event.newState !== 'open'
        motion.beforeToggle(event.newState)
      }}
      onPointerEnter={(event) => { if (event.pointerType === 'mouse') { cancelClose(); setViewed(true) } }}
      onPointerLeave={leave} onPointerDownCapture={pin} onFocusCapture={event => { lastReadingFocus.current = event.target; pin() }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented || isImeOwnedKeyboardEvent(event)) return
        event.preventDefault(); event.stopPropagation()
        popover.current!.hidePopover(); trigger.current!.focus({ preventScroll: true })
      }}
      onToggle={(event) => {
        if (event.target !== event.currentTarget) return
        const opening = event.newState === 'open'
        if (opening) {
          suspension.current = null
        } else {
          if (suspension.current?.scope === scope && suspension.current.phase === 'hidden') return
          // A queued native close may have been superseded by the same surface reopening.
          if (event.currentTarget.matches(':popover-open')) return
          suspension.current = null
          cancelClose(); preview.current = false; setViewed(false); focusAfter.current = null
        }
        setOpen(opening)
        motion.afterToggle(event.newState)
      }}>
      <div className="composer-mailbox__heading">
        {folder === 'progress' ? <button type="button" className="composer-tool" aria-label="Back to messages" title="Back to messages"
          onClick={returnToMessages}><ThemeNavigationBackIcon size={15} /></button> : null}
        {folder === 'collaboration' ? <button ref={collaborationBack} type="button" className="composer-tool"
          aria-label="Back to Agent messages" title="Back to Agent messages" onClick={returnFromCollaboration}>
          <ThemeNavigationBackIcon size={15} aria-hidden="true" />
        </button> : null}
        {folder === 'progress' ? <ThemeObjectAutomationIcon className="composer-mailbox__heading-icon" size={15} aria-hidden="true" /> : <ThemeObjectMailIcon className="composer-mailbox__heading-icon" size={15} aria-hidden="true" />}
        <div className="composer-mailbox__heading-text">
          <strong>{folder === 'progress' ? 'Automation' : folder === 'collaboration' ? 'Collaboration' : 'Messages'}</strong>
          <span className="composer-mailbox__subject" title={mailboxSessionId}>{mailboxSessionId ? reading?.describeSpeaker?.({ role: 'agent', id: mailboxSessionId }, 18)?.name || mailboxSessionId : 'Agent unknown'}</span>
        </div>
        <button type="button" className="composer-tool" aria-label="Close mailbox" popoverTarget={id} popoverTargetAction="hide"
          onClick={() => trigger.current!.focus({ preventScroll: true })}><ThemeActionCloseIcon size={14} /></button></div>
      {folder !== 'progress' && folder !== 'collaboration' ? <MailboxWorkspaceNavigation id={id} folder={folder} agentFolder={agentFolder.current}
        onSelect={chooseFolder} unread={unread} pending={pendingCount} notices={system.unread.length}
        active={readingMounted && visible && documentVisible} /> : null}
      {isMailboxDirection(folder) ? <MailboxDirectionBar id={id} direction={folder} onSelect={chooseFolder}
        collaboration={collaborationAvailable ? openCollaboration : undefined} collaborationEntry={collaborationEntry}
        refresh={canReadMessages && !detail ? { loading: directionWindow.loading, run: () => void directionWindow.refresh() } : undefined} /> : null}
      {detail ? <div className="composer-mailbox__back"><button ref={back} type="button" className="composer-tool" aria-label={`Back to ${folderLabels[folder]}`} title={`Back to ${folderLabels[folder]}`} onClick={leaveRecord}><ThemeNavigationBackIcon size={14} aria-hidden="true" /><span>{folderLabels[folder]}</span></button></div> : null}
      <div ref={body} className="composer-mailbox__content" onFocusCapture={event => { lastReadingFocus.current = event.target }}>
      <div id={`${id}-agents`} role="tabpanel" aria-labelledby={`${id}-agents-tab`} hidden={!isMailboxDirection(folder)}>
      {(['inbox', 'outbox'] as const).map(name => {
        const window = name === 'inbox' ? incomingWindow : outgoingWindow
        const current = folder === name
        const active = current && open && visible
        // Keep only an already opened detail mounted, so a return restores its real scroll extent.
        const saved = previousScope.current === scope ? directionReading.current[name]?.selection : null
        return <div key={name} id={`${id}-${name}`} role="tabpanel" aria-labelledby={`${id}-${name}-tab`} hidden={!current}>
          {readingMounted && (current || saved) ? canReadMessages ? <MailboxA2A reference={messageReference} readingIdentity={originalMail?.identity}
            direction={name === 'inbox' ? 'incoming' : 'outgoing'} items={name === 'inbox' ? incoming : outgoing}
            selectedKey={current ? wanted : saved?.key ?? null} active={active} loading={window.loading} error={window.error} observationError={window.observationError}
            nextCursor={window.nextCursor} refresh={window.refresh} loadEarlier={window.loadEarlier} readMessage={readMessage}
            onOpen={selectRecord} reading={messageReading} onCopy={onCopyQueued}
            approveOutbox={originalMail ? undefined : api.sessions.approveOutboxMessage}
            {...(originalMail ? {} : {
              renderNotification: (message: AgentMuxMessageMetadata | DurableAgentMuxMessage, placement: 'list' | 'detail') => notifications.render(message,
                window.refresh, reading?.describeSpeaker?.({ role: 'agent', id: message.envelope.recipientSessionId! }, 18)?.name || message.envelope.recipientSessionId!,
                name === 'inbox' ? 'received' : placement === 'list' ? 'sent-list' : 'sent-detail'),
              notificationAttempt: notifications.attempt, notificationSubmitted: notifications.submitted })}
            {...(inputHistory && inputHistory.canFill !== false ? { onFill: inputHistory.fillText } : {})}
            {...(name === 'inbox' ? { renderNavigation: renderA2ANavigation } : {
              renderReplies: (message: DurableAgentMuxMessage) => <MailboxReplies key={JSON.stringify([scope, message.envelope.messageId])}
                sourceMessageId={message.envelope.messageId} reference={messageReference} source={originalMail} active={active}
                readMessage={readMessage} reading={messageReading} onCopy={onCopyQueued} /> })} />
            : <MailboxEmpty title="The original Agent and Host are not yet known" /> : null}
        </div>
      })}
      </div>
      <div id={`${id}-collaboration`} role="region" aria-label="Collaboration" hidden={!collaborationVisible}>
        {readingMounted && (collaborationVisible || retainCollaboration) ? collaborationAvailable
          ? <MailboxCollaboration key={scope} {...(originalMail ? { originalMail } : { control: effectiveControl! })} active={collaborationVisible && open && visible} reading={messageReading} onCopy={onCopyQueued} />
          : <MailboxEmpty title="The original Agent and Host are not yet known" /> : null}
      </div>
      <div id={`${id}-user`} role="tabpanel" aria-labelledby={`${id}-user-tab`} aria-busy={Boolean(inputHistory?.history.loading || inputMailbox.loading || archive.loading)} hidden={folder !== 'user'}>
        {readingMounted && folder === 'user' ? <>
          <InputMailboxFrame compact refreshInParent={Boolean(inputHistory)} coverageInParent={Boolean(inputHistory)}
            selected={Boolean(selectedJournal || selectedQueue)} mailbox={groupedMailbox} hostId={inputMailboxHost}>
          {selectedQueue ? renderPending(inputProjection.visibleQueue) : selectedJournal ? renderJournal(selectedJournal, true) : selectedMessage ? <MessageHistory hostId={inputMailboxHost} mailboxOrigin={mailboxOrigin} items={[selectedMessage]} selectedKey={wanted}
            originalInput={selectedGroup?.mailbox.length === 1 ? selectedGroup.mailbox[0] : undefined}
            renderReceiptAction={renderReceiptAction}
            inputFailure={selectedGroup?.mailbox.length === 1 ? journalFailures.get(inputMailboxItemKey(inputMailboxHost, selectedGroup.mailbox[0]!)) : undefined}
            onOpen={selectRecord} onCopy={onCopyQueued} reading={reading} sessionId={mailboxSessionId} renderNavigation={renderNavigation}
            historyResourceReader={historyResourceReader} renderContributions={renderContributions} /> : <>
            {observationError ? <SourceNotice title="Automatic native updates are unavailable" message={observationError.message} action="Refresh source" onAction={() => void refresh()} /> : null}
            {windowFrozen ? <SourceNotice title="The native source changed" message="This reading window is kept." action="Read latest records" onAction={() => void refresh()} /> : null}
            {historyError && !historyError.message.includes('unavailable in the web preview') ? <SourceNotice title="Failed to read native conversation history" message={historyError.message} action="Retry" onAction={() => void refresh()} /> : null}
            {archive.error ? <SourceNotice title="Saved input archive unavailable" message={archive.error} action="Retry saved inputs" onAction={() => void archive.refresh()} explainRetention={false} /> : null}
            {inputHistory ? <InputHistoryList history={inputHistory.history}
              localEntries={inputHistory.localEntries} onCopy={inputHistory.copy} {...(onCopyQueued ? { onCopyLocal: entry => onCopyQueued(entry.text) } : {})} {...(inputHistory.canFill !== false ? { onFill: inputHistory.fill, onFillLocal: inputHistory.fillLocal } : {})}
              onRefresh={() => { void inputMailbox.refresh(); void refresh(); void archive.refresh() }}
              refreshing={inputMailbox.loading || inputHistory.history.loading || archive.loading}
              coverage={<>{inputMailbox.loading || inputHistory.history.loading || archive.loading ? 'Reading inputs…' : 'Loaded inputs'} · Partial history
                <details className="composer-mailbox__coverage-details"><summary>Sources</summary>
                  <span>Journal: {journalRows.length} loaded; earlier coverage unconfirmed. {inputHistory.history.complete ? 'Available history checked for this read.' : 'History is a partial reading window.'}{inputHistory.history.examined ? ` Examined ${inputHistory.history.examined} history records.` : ''}</span>
                  {archiveOwner ? <span>{archive.error ? 'Saved input archive: read unconfirmed.' : `Saved input archive: ${archivedQueue.length} loaded${archive.nextCursor !== null ? '; earlier records available.' : '.'}`}</span> : null}
                </details></>}
              beforeRecords={renderPending()}>{renderRecorded()}</InputHistoryList> : <>
              {renderPending()}{renderRecorded()}
              {hasMore ? <div className="composer-mailbox__boundary"><button type="button" className="composer-tool" onClick={() => void loadEarlier()}>Load earlier messages</button></div> : null}
            </>}
            {archive.loading ? <p role="status" className="composer-mailbox__boundary">Reading saved inputs…</p> : null}
            {archive.nextCursor !== null ? <div className="composer-mailbox__boundary"><Button disabled={archive.loading} onClick={archive.loadEarlier}>Load earlier saved inputs</Button></div> : null}
          </>}
          </InputMailboxFrame>
        </> : null}
      </div>
      <div id={`${id}-system`} role="tabpanel" aria-labelledby={`${id}-system-tab`} hidden={folder !== 'system'}>
        {readingMounted && folder === 'system' ? selectedNotice ? <article className="composer-mailbox__detail composer-notice" data-kind={selectedNotice.notice.kind}>
          <div className="composer-notice__body">{noticePresentation?.id === selectedNotice.id ? noticePresentation.content : <><ServiceWindowNotice notice={selectedNotice.notice} />
            <MailboxTime value={selectedNotice.observedAt} complete />
            {selectedNotice.id === 'queue' ? <button type="button" className="composer-tool" onClick={() => chooseFolder('user')}>View Inputs</button> : null}
            {selectedNotice.action ? <button type="button" className="composer-notice__action" onClick={selectedNotice.action.run}><span>{selectedNotice.action.label}</span><span aria-hidden="true">→</span></button> : null}</>}
          </div>
        </article> : notices.length ? <ol className="composer-mailbox__messages" aria-label="Current service notices">
          {notices.map(item => <li key={item.id} className="composer-notice" data-kind={item.notice.kind} data-unread={system.unread.includes(item) || undefined}>
            <ServiceNoticeRow item={item} unread={system.unread.includes(item)} onOpen={selectRecord} /></li>)}
        </ol> : <MailboxEmpty title={system.available ? 'No current notices' : 'Waiting for Session status'} /> : null}
      </div>
      {hasProgress ? <div id={`${id}-progress`} className="composer-mailbox__automation-page" role="region" aria-label="Automation settings" hidden={folder !== 'progress'}>
        {originalProgress || progressSession ? <ContinuousProgressControl key={progressTarget} {...(originalProgress ? { original: originalProgress } : { session: progressSession! })} targetName={originalProgress?.label ?? (progressSession ? reading?.describeSpeaker?.({ role: 'agent', id: progressSession.control.agentSessionId }, 18)?.name : undefined)} onStatusChange={onProgressStatus} presented={progressVisible || progressPresented} visible={progressVisible} observing={open && visible && documentVisible} />
          : progressUnavailable ? <ServiceWindowNotice title="Automation details unconfirmed"
            disclosure={{ scope, id: 'original-automation-target', occurrence: progressUnavailable.message, visible: progressVisible }}
            notice={{ kind: 'indeterminate', notice: { step: 'Original automation target unconfirmed', mode: progressUnavailable.message,
            restore: 'Refresh the original Session observation to read its metadata. No other Agent is substituted.' } }}
            inlineActions={progressUnavailable.onRefresh ? <Button type="button" aria-label="Refresh original Session" title="Refresh original Session" onClick={progressUnavailable.onRefresh}>Refresh</Button> : undefined} /> : null}
      </div> : null}
      </div>
      {hasProgress && folder !== 'progress' ? <button ref={automationEntry} type="button" className="composer-mailbox__automation" aria-label="Automation"
        aria-controls={`${id}-progress`} aria-describedby={`${id}-automation-status`} onClick={openAutomation}>
        <span className="composer-mailbox__automation-icon"><ThemeObjectAutomationIcon size={14} aria-hidden="true" /></span><span>Automation</span>
        <span id={`${id}-automation-status`} className="composer-mailbox__automation-status" data-status={saveUnconfirmed ? 'unconfirmed' : progressStatus}>
          {automationStatusText[progressStatus]}</span>
        <ThemeNavigationNextIcon size={14} className="composer-mailbox__automation-arrow" aria-hidden="true" />
      </button> : null}
    </div>
    <ModalAttachmentDismissal active={Boolean(open && visible && popover.current && getModalOverlayContainer(popover.current))} targetRef={popover}
      onOwnerRemoved={() => popover.current?.hidePopover()}
      onEscapeKeyDown={event => { if (event.defaultPrevented) return; event.preventDefault(); popover.current?.hidePopover(); trigger.current?.focus({ preventScroll: true }) }} />
  </>
  return children ? children(mailbox, visible ? <ComposerPendingDelivery surfaceRef={dock} returning={!open && motion.retaining} notice={inlineNotice} suppressed={open || pendingDeliveryObscured} anchorRef={trigger} composerRef={composerRef} layout={pendingLayout} queued={pendingPreview} pendingInteraction={pendingInteraction} onSend={onSendQueued} onCancelPreparation={onCancelQueuedPreparation} onCopy={onCopyQueued} onEdit={onEditQueued} onArchive={onArchiveQueued} onMoveToDraft={onMoveQueuedToDraft}
    onFill={inputHistory && inputHistory.canFill !== false ? inputHistory.fillText : undefined}
    sendImmediately={sendImmediately} onMore={showUserMessages} /> : null, composerRef) : mailbox
}
