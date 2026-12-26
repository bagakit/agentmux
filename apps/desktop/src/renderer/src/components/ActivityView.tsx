import { ConversationDeriveAction, ConversationDeriveScope } from './ConversationDerive'
import type { SelectedFocusAgent } from '../lib/focus-selection'
import { ConversationReferenceAction, ConversationSideReference, useReferenceReveal } from './ConversationSideReference'
import { ConversationLandmarkScope } from './ConversationLandmarks'
import { MoteActivityConversation } from './MoteActivityConversation'
import { CapturedProcessRecord } from '@agentmux/client-ui/components/CapturedProcessRecord'
import { conversationItemRef, conversationRecordId, isCapturedProcessDetailGap } from '@agentmux/core/conversation'
import { ConversationCoverage } from '@agentmux/client-ui/components/ConversationCoverage'
import { conversationSelectedRange } from '@agentmux/client-ui/conversation-reading-anchor'
import { ContentCopyButton } from '@agentmux/client-ui/components/ContentCopyButton'
import type { ConversationPresentationController } from '@agentmux/client-ui/use-conversation-record-layout'
import { type AgentConversationRecord, type ConversationItemRef } from '@agentmux/core/conversation'
import { capturedSegmentKey, projectConversationWindow, type ConversationRecord } from '@agentmux/client-ui/conversation-records'
import { conversationReadSourceKey, unreadSubmissionReadSources } from '@agentmux/client-ui/conversation-sources'
import { clearSelectionForReadingNavigation, hasReadingSelection, observeReadingScroll, markProgrammaticReadingScroll } from '@agentmux/client-ui/reading-scroll'
import { CapturedConversationMessage, type CapturedMessagePresentation } from '@agentmux/client-ui/components/CapturedConversationMessage'
import { ConversationHistoryFind } from './ConversationHistoryFind'
import { ReadingFind, type ReadingPassage } from '@agentmux/client-ui/components/ReadingFind'
import { useConversationTraceDisclosure } from '@agentmux/client-ui/conversation-trace-disclosure'
import type { ConversationReplySource } from '@agentmux/core/prompt-reaction'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { memo, useCallback, useContext, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type JSX, type ReactNode, type ComponentProps, type KeyboardEvent, type RefObject, type WheelEvent } from 'react'
import { inspectLoadedConversationProse, LoadedConversationProseContext, usePublishConversationContent, type LoadedConversationProse } from '../lib/loaded-conversation-prose'
import type { AgentDisplayState, AgentSessionHistoryPage } from '@agentmux/core'
import type { AgentObservation } from '@agentmux/core/agent-status'
import type { AgentTimelineItem } from '../../../shared/contracts'
import {
  initFollowState,
  FOLLOW_THRESHOLD_PX,
  onScroll,
  shouldShowJumpToLatest,
  isAtReadingTail,
  isNearBottom,
  type ScrollGeometry
} from '@agentmux/client-ui/activity-autoscroll'
import { createRulerScale, describeReadout, describeRulerAxis, describeSpan, describeActivityRecordTime, rulerBand, stepRulerSelection, type RulerReadoutText, type RulerScale } from '../lib/activity-ruler'
import { formatClock } from '@agentmux/client-ui/conversation-time'
import { showEmptyState, showWorkingIndicator } from '@agentmux/client-ui/activity-working-state'
import { speaksAsAgent, type ConversationAxisItem, type ConversationAxisMark } from '../lib/conversation-axis'
import { buildContinuationPrompt } from '../lib/session-continuation'
import { isConversationTurn, speakerOf } from '../lib/conversation-speaker'
import { conversationQuote } from '../lib/conversation-quote'
import { terminalLinkPreviewAnchor } from '../lib/terminal-link-gesture'
import { type LinkClickModifiers, type OpenWorkspaceFile } from '@agentmux/client-ui/components/AgentMarkdown'
import type { ReadPastedImage } from '@agentmux/client-ui/components/ConversationImage'
import { ConversationReadingFeedback, type ConversationReadIssue } from './ConversationReadingFeedback'
import { useWorkbenchDocument } from '../lib/workbench-document'
import { useWorkbenchDocumentVisibility } from '../lib/workbench-window-registry'
import { sameActivityProps } from '../lib/retained-activity'
import { ConversationReadingRuler, type ConversationVisibleShells } from './ConversationReadingRuler'
import { ConversationHistoryWindowMenu } from './ConversationRulerControls'
export { Ruler } from './ConversationRuler'
import { RULER_WINDOWS, conversationRulerRecords, withAcceptedProcessSteps, type RulerRecord, type RulerWindow } from '../lib/conversation-ruler'
import { captureRulerPlace, restoreRulerPlace, type RulerPlace } from '../lib/conversation-ruler-place'
import { projectAgentActivityHistory } from '@agentmux/core/timeline'
import type { DescribeSpeaker } from './ConversationAxis'
import { ConversationView, type AcceptedConversationGroup, type ConversationGroupTargets, type ConversationReadingSequence, type RegisterConversationGroup } from '@agentmux/client-ui/components/ConversationView'
import { ConversationLatestButton } from '@agentmux/client-ui/components/ConversationLatestButton'
import type { ConversationProcessMember, ConversationProcessProps, ConversationRecordInsertion } from '@agentmux/client-ui/components/ConversationRecordSequence'
import { renderConversationQuestionNotice } from './ConversationQuestionNotice'
import type { ConversationAnnotationSelection } from '@agentmux/client-ui/conversation-annotation'
import { SemanticIcon } from './semantic-icons'
import { ConversationProcessObservation } from './ConversationProcessSurface'
import { conversationMessageSourceKey, type ConversationLocateRequest } from '@agentmux/client-ui/conversation-message-location'
import { conversationObservationKind, conversationReadingAnchor, restoreConversationAnchor, useSessionConversationWindow, type ConversationReading } from '../lib/session-conversation-window'
import type { ConversationRevealRequest, RevealConversationItem } from '../lib/mailbox-message-navigation'
import { registerConversationConsumer, conversationFrameObservation, conversationRenderedObservation, conversationInspectionError } from '../lib/conversation-consumer-observation'
import { conversationDiagnosticFrame } from '@agentmux/client-ui/conversation-reading-diagnostics'
import { workbenchDocumentIdentity } from '../lib/workbench-window-registry'
import { useConversationReadAhead } from '@agentmux/client-ui/use-conversation-read-ahead'
import type { ConversationConsumerQuery } from '@agentmux/core/control'
import type { ConversationConsumerSample } from '../../../shared/conversation-consumer-observation'
import { channelProfileKey, useChannelActorProfiles } from '../lib/use-channel-actor-profiles'
import { agentSessionIdsOfUserMessages, createSpeakerResolver, type ConversationChannelScope } from '@agentmux/client-ui/conversation-speaker'
import { conversationAwaitingFirstContent, useConversationView, type ConversationReadProgress } from '@agentmux/client-ui/use-conversation-view'
import { api } from '../lib/api'

const ThemeNavigationUpIcon = semanticIconComponent('navigation.up')
const ThemeNavigationBackIcon = semanticIconComponent('navigation.back')
const ThemeLayoutCollapseAllIcon = semanticIconComponent('layout.collapse-all')

function EarlierReadDetails({ reason }: { reason: string }) {
  const id = useId()
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" className="activity-feed__reading-action activity-feed__read-details-trigger" aria-label="Earlier read details"
      title="Earlier read details" popoverTarget={id} aria-controls={id} aria-expanded={open}>
      <SemanticIcon name="status.info" size={13} aria-hidden="true" />
    </button>
    <section id={id} className="activity-feed__read-details-panel" aria-label="Earlier read details" popover="auto"
      onToggle={event => setOpen(event.newState === 'open')}>
      {open && <>
        <strong>Earlier read details</strong>
        <pre tabIndex={0} aria-label="Full earlier read error">{reason}</pre>
        <ContentCopyButton text={reason} identity={reason} label="Copy earlier read error" />
      </>}
    </section>
  </>
}

function ConversationDirectionActions({ progress, hasEarlier, hasNewer, disabled, pending, error, earlier, newer }: {
  progress: RefObject<ConversationReadProgress | null>; hasEarlier: boolean; hasNewer: boolean;
  disabled: boolean; pending: boolean; error: string | null; earlier(): void; newer(): void
}) {
  const [activity, setActivity] = useState<symbol | null>(null)
  useLayoutEffect(() => {
    progress.current = () => {
      const attempt = Symbol()
      setActivity(attempt)
      return () => setActivity(current => current === attempt ? null : current)
    }
    return () => { progress.current = null }
  }, [progress])
  const busy = pending || activity !== null
  const unavailable = disabled || activity !== null
  const failed = error !== null
  return <>
    {hasEarlier ? <button type="button" className="activity-feed__reading-action" disabled={unavailable}
      title={failed ? undefined : 'Read earlier conversation and process records in the original sequence'}
      data-read-error={failed ? 'true' : undefined} aria-busy={busy || undefined} onClick={earlier}>
      {busy ? <SemanticIcon name="status.loading" animation="spin" size={12} /> : <ThemeNavigationUpIcon size={12} aria-hidden="true" />}
      {failed ? <span role="status" aria-live="polite">{busy ? 'Loading earlier…' : 'Retry loading earlier'}</span> : <span className="activity-feed__earlier-label" data-busy-label="Loading earlier…">
        <span {...(busy ? { role: 'status', 'aria-live': 'polite' as const } : {})}>{busy ? 'Loading earlier…' : 'Earlier'}</span>
      </span>}
    </button> : null}
    {hasEarlier && failed ? <EarlierReadDetails reason={error || 'The original read failed.'} /> : null}
    {hasNewer ? <button type="button" className="activity-feed__reading-action" disabled={unavailable}
      title="Continue reading newer conversation records" onClick={newer}>Newer</button> : null}
  </>
}

/** The ruler and the mounted rows use the same captured order and original item keys. */
function buildActivityEntries(projection: ReturnType<typeof projectConversationWindow> | null) {
  const records = projection?.records ?? []
  const originalRecords = projection?.originalRecords ?? []
  const unifiedItems: AgentTimelineItem[] = []
  let nativeTail = -1
  for (const [index, record] of records.entries()) {
    if (record.source.kind === 'native') nativeTail = index
    if (record.original.kind === 'captured') unifiedItems.push(record.original.item)
  }
  // A coalesced native row can still have a captured contribution.
  let lastCapturedId: string | undefined
  for (let index = originalRecords.length - 1; index >= 0; index--) {
    const record = originalRecords[index]!
    if (record.source.kind === 'captured') {
      lastCapturedId = record.id
      break
    }
  }
  const afterNativeTail = nativeTail < 0 ? undefined : records[nativeTail + 1]
  return {
    records, originalRecords, unifiedItems, coverage: projection?.timeline.coverage ?? [],
    capturedKeys: unifiedItems.map(item => capturedSegmentKey(item.id)),
    nativeTailBeforeRecordId: afterNativeTail?.presentationKey ?? afterNativeTail?.id,
    lastCapturedId
  }
}

/**
 * 「在进行」。
 *
 * 用 aria-live 而不是纯视觉动画：读屏用户同样需要知道 Agent 已经在做事了，否则那一段静默对他们
 * 而言与"没发出去"无法区分。`polite` 是因为这不是需要打断当前朗读的紧急事件。
 */
function WorkingIndicator({ active }: { active: boolean }): JSX.Element {
  return (
    <div className="activity-working" role="status" aria-live="polite">
      <span className="activity-working__dots" aria-hidden="true">
        <SemanticIcon name="status.working" animation={active ? 'work' : 'none'} size={12} />
      </span>
      Working…
    </div>
  )
}

export const ActivityView = memo(function ActivityView({
  sessionId,
  executionHostId,
  nativeHistoryPage: recentNativePage,
  nativeContextItems,
  onReadingSpeakers,
  readingPositionRef,
  conversationReading,
  readingNotice,
  compactUnavailable,
  readingAction,
  revealRequest: externalReveal,
  capability,
  displayState,
  activitySemantic,
  openWorkspaceFile,
  readPastedImage,
  readHistoryResource,
  openHttpLink,
  workspaceRoot = '',
  homeDir = '',
  fileReferenceNotice,
  onContinue,
  onSelectAnnotation,
  describeSpeaker: describeBaseSpeaker,
  originalChannel,
  moteConversation = false, moteMainService = false,
  questionReplyRoute, questionReplyTarget, questionReplyContext, questionDraftNotice, onOpenQuestionTerminal, questionReplyState, questionReplyDraft, onQuestionDraftChange, onQuestionReply,
  renderMessageActions, renderRecordActions, deriveAgent, renderReadingTools, inspectLoadedProse
}: {
  sessionId: string
  executionHostId?: string
  nativeHistoryPage?: AgentSessionHistoryPage | null
  nativeContextItems?: AgentSessionHistoryPage['items']
  onReadingSpeakers?: (owner: string, ids: readonly string[] | null) => void
  conversationReading?: ConversationReading
  readingPositionRef?: RefObject<(() => boolean) | null>
  readingNotice?: ReactNode
  compactUnavailable?: boolean
  readingAction?: ReactNode
  revealRequest?: ConversationRevealRequest | null
  /** Native timeline support may be unobserved while the original Conversation reader is available. */
  capability?: 'unavailable' | 'complete-events' | 'streaming' | undefined
  /** Session 的显示状态——「这个 turn 在不在工作」的唯一真相，不从时间轴形状反推。 */
  displayState?: AgentDisplayState
  /** Original current observation only qualifies decorative motion; retained display state stays intact. */
  activitySemantic?: AgentObservation['semantic']
  /** Absent means file references in agent prose stay plain text. */
  openWorkspaceFile?: OpenWorkspaceFile
  /** Absent means pasted-image references stay plain text (a text link, as before). */
  readPastedImage?: ReadPastedImage
  readHistoryResource?: ComponentProps<typeof ConversationView>['readHistoryResource']
  /** Absent means an http(s) link in agent prose raises no menu. Set by the host that owns the
   *  destination menu and the Region origin (SessionPane), never resolved here. */
  openHttpLink?: (url: string, event: LinkClickModifiers) => void
  workspaceRoot?: string
  homeDir?: string
  fileReferenceNotice?: ReactNode
  onContinue?: (prompt: string) => void
  onSelectAnnotation?: (selection: ConversationAnnotationSelection) => void
  /**
   * Session owner supplies Agent and Mote presentation. Channel metadata follows
   * this accepted reading window; without represented external actors the default stays unchanged.
   */
  describeSpeaker?: DescribeSpeaker
  originalChannel?: ConversationChannelScope
  moteMainService?: boolean
  moteConversation?: boolean
  deriveAgent?: SelectedFocusAgent
  renderRecordActions?: (reference: ConversationItemRef, active: boolean, routeHostId?: string) => ReactNode
  renderReadingTools?: (active: boolean, revealLoaded: RevealConversationItem) => ReactNode
  inspectLoadedProse?: boolean
  renderMessageActions?: (source: ConversationReplySource) => ReactNode
  questionReplyRoute?: ComponentProps<typeof ConversationView>['questionReplyRoute']
  questionReplyTarget?: ComponentProps<typeof ConversationView>['questionReplyTarget']
  questionDraftNotice?: string | undefined
  questionReplyContext?: string
  onOpenQuestionTerminal?: () => void
  questionReplyDraft?: ComponentProps<typeof ConversationView>['questionReplyDraft']
  onQuestionDraftChange?: ComponentProps<typeof ConversationView>['onQuestionDraftChange']
  onQuestionReply?: ComponentProps<typeof ConversationView>['onQuestionReply']
  questionReplyState?: ComponentProps<typeof ConversationView>['questionReplyState']
}) {
  const logRef = useRef<HTMLDivElement>(null)
  const [feedEl, setFeedEl] = useState<HTMLDivElement | null>(null)
  const visibleShells = useRef<ConversationVisibleShells | null>(null)
  const anchorRef = useRef<ReturnType<typeof conversationReadingAnchor>>(null)
  const followRef = useRef(initFollowState())
  const [showJump, setShowJump] = useState(false)
  // Position is presentation only; a layout move must not grant follow/read intent.
  const [atLoadedTail, setAtLoadedTail] = useState(true)
  const revealReadGeneration = useRef<number | null>(null)
  const returnRef = useRef<HTMLButtonElement>(null)
  const earlierRef = useRef<HTMLDivElement>(null)
  const directionProgress = useRef<ConversationReadProgress | null>(null)
  const nativeTailRef = useRef<HTMLDivElement>(null)
  const nativeTailMarker = useMemo(() => <div ref={nativeTailRef} data-conversation-native-tail aria-hidden="true" />, [])
  const readingTailRef = useRef<HTMLDivElement>(null)
  // The shared reading tail excludes clearance for floating controls.
  const readingContentEnd = useCallback((el: HTMLElement): number => readingTailRef.current
    ? el.scrollTop + readingTailRef.current.getBoundingClientRect().top - el.getBoundingClientRect().top
    : el.scrollHeight, [])
  const physicalScrollRef = useRef<ScrollGeometry | null>(null)
  const [rulerWindow, setRulerWindow] = useState<RulerWindow>('24h')
  const presentation = useRef<ConversationPresentationController | null>(null)
  const consumerDocument = useWorkbenchDocument()
  const documentVisible = useWorkbenchDocumentVisibility(consumerDocument)
  const openingFitsViewport = useCallback(() => {
    if (!feedEl?.isConnected) return false
    const height = feedEl.clientHeight
    return height > 0 && readingContentEnd(feedEl) <= height
  }, [feedEl, readingContentEnd])
  const followLayout = () => followRef.current.following && !hasReadingSelection(feedEl)
  const readingWindow = useSessionConversationWindow(conversationReading, (frame, intent, beforeRecordId) => {
    const paging = intent === 'earlier' || intent === 'newer'
    if (paging || intent === 'record') followRef.current = { ...followRef.current, following: false }
    const keepAnchor = intent !== 'current' && intent !== 'record' && !followLayout()
    if (presentation.current?.canPresent(frame, { ...(beforeRecordId ? { beforeRecordId } : {}), preserveAnchor: keepAnchor && !paging }) === false) return false
    anchorRef.current = keepAnchor && feedEl ? captureLayoutAnchor(feedEl) : null
    if (intent === 'current') {
      followRef.current = { ...followRef.current, following: true }
    }
    return true
  }, RULER_WINDOWS[rulerWindow], {
    coverageDocument: feedEl?.ownerDocument ?? null, documentVisible, openingFitsViewport,
    followingTail: () => followRef.current.following,
    readingPosition: () => {
      if (!hasProtectedReadingPosition()) return 'tail'
      return (feedEl && captureLayoutAnchor(feedEl)) ?? anchorRef.current
    }
  })
  function readEarlierRecords(): void {
    readAhead.cancel()
    if (feedEl) takeReadingPosition(feedEl)
    followRef.current = { ...followRef.current, following: false }
    if (feedEl) anchorRef.current = captureReadingAnchor(feedEl)
    if (!readingWindow.canReadDirection('earlier')) readingWindow.readEarlier()
    else readAhead.request('earlier', { force: true, allowWindowShift: true })
  }
  function readNewerRecords(): void {
    readAhead.cancel()
    if (feedEl) takeReadingPosition(feedEl)
    followRef.current = { ...followRef.current, following: false }
    if (feedEl) anchorRef.current = captureReadingAnchor(feedEl)
    if (!readingWindow.canReadDirection('newer')) readingWindow.readNewer()
    else readAhead.request('newer', { force: true, allowWindowShift: true })
  }
  const followingCurrent = (): boolean => !readingWindow.historical && followRef.current.following
  const handleReadingKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    // Portalled summaries belong to the Composer's DOM surface, not this Reader.
    if (!event.currentTarget.contains(event.target as Node)) return
    const interactive = event.target instanceof Element && event.target.closest('input, textarea, select, button, a, [contenteditable]:not([contenteditable="false"]), [role="slider"], [role="button"], [role="textbox"], [role="combobox"], [role="menu"]')
    if (!event.defaultPrevented && !interactive) {
      const direction = ['ArrowUp', 'PageUp', 'Home'].includes(event.key) ? -1
        : ['ArrowDown', 'PageDown', 'End'].includes(event.key) ? 1 : 0
      if (direction) {
        takeReadingPosition(event.currentTarget)
        if (event.target !== event.currentTarget && (direction < 0 || !followingCurrent())) {
          anchorRef.current = captureReadingAnchor(event.currentTarget, event.target)
        }
        requestReadingEdge(direction, event.currentTarget)
      }
    }
    if (event.key === 'Escape' && !event.defaultPrevented && conversationReading?.opened && conversationReading.onClose) {
      event.stopPropagation(); conversationReading.onClose()
    }
  }
  useLayoutEffect(() => {
    physicalScrollRef.current = null
  }, [sessionId, conversationReading?.identity, conversationReading?.reference.hostId])
  const nativeHistoryPage = readingWindow.page
  const hasAcceptedFrame = Boolean(conversationReading && readingWindow.snapshot)
  const retainedPage = readingWindow.historical || readingWindow.held
  // Sample only when the parent hides this reader. Scrolling never wakes the workface.
  function hasProtectedReadingPosition(): boolean {
    return hasAcceptedFrame && (retainedPage || !followLayout())
  }
  useImperativeHandle(readingPositionRef, () => hasProtectedReadingPosition,
    [hasAcceptedFrame, retainedPage, feedEl])
  const speakerOwner = useId()
  const readingSpeakers = useMemo(() => agentSessionIdsOfUserMessages(readingWindow.projection?.inputs ?? []), [readingWindow.projection])
  const traceDisclosure = useConversationTraceDisclosure(JSON.stringify([executionHostId, sessionId, conversationReading?.identity,
    nativeHistoryPage?.source.providerId, nativeHistoryPage?.source.nativeSessionId]))
  const [pinnedProcess, setPinnedProcess] = useState<string | null>(null)
  const processScope = JSON.stringify([executionHostId, sessionId, conversationReading?.identity,
    nativeHistoryPage?.source.providerId, nativeHistoryPage?.source.nativeSessionId])
  const traceAnchorPending = useRef(false)
  useLayoutEffect(() => {
    if (!traceAnchorPending.current || !feedEl) return
    traceAnchorPending.current = false
    if (anchorRef.current) anchorRef.current = restoreConversationAnchor(feedEl, anchorRef.current)
    markProgrammaticReadingScroll(feedEl)
    syncTailPosition()
  }, [traceDisclosure.expandedTraces, feedEl])
  const historyBoundary = readingWindow.historyBoundary
  const boundaryTime = historyBoundary?.recordedAt
  const historyDivider = useMemo(() => <div className="activity-feed__history-divider" role="separator">
    以上是历史消息（{boundaryTime === undefined ? '时间未记录' : new Date(boundaryTime).toLocaleString()}）
  </div>, [boundaryTime])
  const groupPinned = useMemo(() => pinnedProcess ? (groupId: string) => pinnedProcess === JSON.stringify([processScope, groupId]) : undefined,
    [pinnedProcess, processScope])
  const capturedItems = readingWindow.captured
  const items = capturedItems ?? []
  const readingEnabled = conversationReading?.enabled !== false
  const referenceScope = JSON.stringify([executionHostId, sessionId, conversationReading?.identity])
  const referenceNavigation = useReferenceReveal(feedEl, readingEnabled && documentVisible, referenceScope, externalReveal)
  const revealRequest = externalReveal ?? referenceNavigation.request
  const readingVisible = readingEnabled && documentVisible && conversationReading?.consumer?.visible !== false &&
    conversationReading?.consumer?.activityShown !== false
  const readingActive = readingVisible && conversationReading?.enabled === true
  useEffect(() => { onReadingSpeakers?.(speakerOwner, readingActive ? readingSpeakers : null) }, [onReadingSpeakers, speakerOwner, readingSpeakers, readingActive])
  useEffect(() => () => onReadingSpeakers?.(speakerOwner, null), [onReadingSpeakers, speakerOwner])
  const sameQuestionSource = (page: AgentSessionHistoryPage) => Boolean(nativeHistoryPage &&
    page.agentSessionId === nativeHistoryPage.agentSessionId && page.sourceHostId === nativeHistoryPage.sourceHostId &&
    page.source.providerId === nativeHistoryPage.source.providerId && page.source.nativeSessionId === nativeHistoryPage.source.nativeSessionId)
  const suppliedAnswerContext = recentNativePage && sameQuestionSource(recentNativePage) ? recentNativePage : null
  const needsCurrentAnswers = readingActive && !conversationReading?.range && (readingWindow.historical || readingWindow.held) && !suppliedAnswerContext &&
    nativeHistoryPage?.items.some(item => item.questionRequest !== undefined) === true
  const answers = useConversationView(conversationReading?.port ?? api.conversation, conversationReading?.reference, needsCurrentAnswers,
    { identity: JSON.stringify([conversationReading?.identity, 'question-answer-context']) })
  const answerPage = answers.reading?.historyPage
  const questionAnswerContext = suppliedAnswerContext
    ? { ...suppliedAnswerContext, items: nativeContextItems ?? suppliedAnswerContext.items }
    : answerPage && sameQuestionSource(answerPage) ? answerPage : nativeHistoryPage
  const readAhead = useConversationReadAhead({
    identity: JSON.stringify([sessionId, conversationReading?.identity, conversationReading?.reference.hostId, nativeHistoryPage?.source]),
    active: readingActive,
    frame: readingWindow.snapshot,
    canRead: readingWindow.canReadDirection,
    readableReserve: direction => feedEl && feedEl.clientHeight > 0
      ? { distance: Math.max(0, readingEdgeDistance(direction, feedEl)), target: Math.max(80, feedEl.clientHeight * 3),
        extent: readingContentEnd(feedEl) }
      : null,
    read: (direction, continuation, allowWindowShift) => {
      const progress: ConversationReadProgress | undefined = continuation && direction === 'earlier' &&
        !readingWindow.error && !readingWindow.automaticReadError && !readingWindow.held ? sourceRead => {
          // Pending original source cards still belong to the record presentation.
          if (sourceRead && submissionReadSources.has(conversationReadSourceKey(sourceRead))) return
          return directionProgress.current?.(sourceRead)
        } : undefined
      const pending = readingWindow.prepareDirection(direction, progress, allowWindowShift)
      if (pending) {
        if (feedEl) anchorRef.current = captureLayoutAnchor(feedEl)
        followRef.current = { ...followRef.current, following: false }
      }
      return pending
    }
  })
  useLayoutEffect(() => {
    const frame = readingWindow.snapshot
    if (!frame || !feedEl?.isConnected) return
    const location = workbenchDocumentIdentity(feedEl.ownerDocument), context = conversationReading?.consumer
    readingWindow.noteDiagnostic({ phase: 'dom-committed', ...conversationDiagnosticFrame(frame),
      ...(location ? { document: location } : {}), ...(context?.regionId ? { regionId: context.regionId } : {}),
      ...(context?.presentationId ? { presentationId: context.presentationId } : {}) })
  }, [readingWindow.snapshot, readingWindow.noteDiagnostic, feedEl, consumerDocument, conversationReading?.consumer?.regionId, conversationReading?.consumer?.presentationId])
  useLayoutEffect(() => {
    if (!conversationReading || conversationReading.enabled) return
    // The layout boundary observes hiding before the reader's passive cleanup.
    readingWindow.noteDiagnostic({ phase: 'consumer-hidden', reason: 'hidden' })
  }, [conversationReading?.enabled, conversationReading?.consumer?.visible, conversationReading?.identity,
    conversationReading?.reference.hostId, conversationReading?.reference.agentSessionId, documentVisible, readingWindow.noteDiagnostic])
  useEffect(() => {
    if (!conversationReading?.enabled) return
    const visible = documentVisible && conversationReading.consumer?.visible !== false
    // Reader setup runs first in the passive phase, even when its first source
    // read never settles. Both initial gates must be recorded without a frame.
    readingWindow.noteDiagnostic({ phase: visible ? 'consumer-visible' : 'consumer-hidden', ...(visible ? {} : { reason: 'hidden' }) })
  }, [conversationReading?.enabled, conversationReading?.consumer?.visible, conversationReading?.identity,
    conversationReading?.reference.hostId, conversationReading?.reference.agentSessionId, documentVisible, readingWindow.noteDiagnostic])
  const consumerId = useId()
  const inspectConsumer = useRef<((query: ConversationConsumerQuery) => ConversationConsumerSample | null) | null>(null)
  useLayoutEffect(() => {
    inspectConsumer.current = query => {
      const reading = conversationReading
      if (!reading || query.hostId !== reading.reference.hostId || query.agentSessionId !== reading.reference.agentSessionId) return null
      const value = readingWindow.inspect(), context = reading.consumer
      const rect = feedEl?.getBoundingClientRect(), runId = context?.runId ?? null
      return { consumerId, reference: { hostId: reading.reference.hostId, agentSessionId: reading.reference.agentSessionId }, runId,
        matchesExpectedRun: query.expectedRunId === undefined || runId === null ? null : query.expectedRunId === runId,
        readingIdentity: reading.identity,
        location: { regionId: context?.regionId ?? null, presentationId: context?.presentationId ?? null,
          document: feedEl ? workbenchDocumentIdentity(feedEl.ownerDocument) : null },
        gates: { enabled: reading.enabled, visible: context?.visible ?? null,
          activityShown: context?.activityShown ?? null, viewMode: context?.viewMode ?? null },
        viewport: { connected: Boolean(feedEl?.isConnected), hidden: Boolean(feedEl?.closest('[hidden], [inert]')),
          width: Math.max(0, rect?.width ?? 0), height: Math.max(0, rect?.height ?? 0) },
        loading: value.loading, held: value.held, historical: value.historical, newerAvailable: value.newerAvailable,
        dirty: value.dirty, inFlight: value.inFlight, directionalReadPending: readAhead.hasDemand(), watch: value.watch,
        error: conversationInspectionError(value.error), sourceError: conversationInspectionError(value.sourceError),
        observationError: conversationInspectionError(value.observationError),
        accepted: conversationFrameObservation(value.snapshot, query.records), pending: conversationFrameObservation(value.pending, query.records),
        rendered: conversationRenderedObservation(feedEl, sessionId, query.records, value.snapshot?.sourceHostId) }
    }
  })
  useLayoutEffect(() => {
    if (!conversationReading) return
    return registerConversationConsumer(consumerId, query => inspectConsumer.current?.(query) ?? null)
  }, [consumerId, Boolean(conversationReading)])
  const windowId = readingWindow.snapshot?.window.id
  const positionedFrame = useRef<{ windowId: typeof windowId; page: typeof nativeHistoryPage; items: typeof capturedItems;
    error: typeof readingWindow.error; newerOutside: boolean;
    feed: HTMLElement; document: Document; phase: 'parked' | 'awaiting-layout' | 'positioned' } | null>(null)
  function takeReadingPosition(viewport: HTMLElement): void {
    const placement = positionedFrame.current
    if (placement?.phase !== 'awaiting-layout' || placement.feed !== viewport) return
    placement.phase = 'positioned'
    anchorRef.current = null
    physicalScrollRef.current = null
    followRef.current = { ...followRef.current, lastScrollTop: viewport.scrollTop }
  }
  function acceptObservedLayout(): boolean {
    const placement = positionedFrame.current
    if (placement?.phase !== 'awaiting-layout') return true
    if (!feedEl?.clientHeight) return false
    placement.phase = 'positioned'
    return true
  }
  function restoreAfterObservedLayout(cause?: 'resize'): void {
    const reopening = positionedFrame.current?.phase === 'awaiting-layout'
    if (!feedEl || !acceptObservedLayout()) return
    const resized = cause === 'resize'
    if (anchorRef.current) anchorRef.current = restoreConversationAnchor(feedEl, anchorRef.current, cause)
    if (anchorRef.current || reopening || resized) markProgrammaticReadingScroll(feedEl)
    if (reopening || resized) {
      physicalScrollRef.current = null
      followRef.current = { ...followRef.current, lastScrollTop: feedEl.scrollTop }
    }
  }
  useEffect(() => {
    if (!conversationReading?.enabled || !conversationReading.opened || !conversationReading.onClose) return
    returnRef.current?.focus({ preventScroll: true })
  }, [conversationReading?.opened, conversationReading?.identity])
  const { records: conversationRecords, originalRecords: originalConversationRecords, coverage: conversationCoverage, nativeTailBeforeRecordId, unifiedItems, capturedKeys, lastCapturedId } = useMemo(
    () => buildActivityEntries(readingWindow.projection), [readingWindow.projection])
  const nativeHandle = conversationReading?.nativeSourceFacts?.nativeHandle
  const showWorking = useMemo(() => !readingWindow.historical &&
    showWorkingIndicator(displayState, conversationRecords, readingWindow.workingTurnId, nativeHandle),
    [readingWindow.historical, displayState, conversationRecords, readingWindow.workingTurnId, nativeHandle])
  const submissionReadSources = useMemo(() => unreadSubmissionReadSources(conversationCoverage, conversationRecords, originalConversationRecords),
    [conversationCoverage, conversationRecords, originalConversationRecords])
  const channelAuthors = useMemo(() => [...conversationRecords, ...originalConversationRecords].flatMap(record =>
    record.author?.kind === 'external' ? [record.author] : []), [conversationRecords, originalConversationRecords])
  const channelOwner = useMemo(() => {
    const snapshot = readingWindow.snapshot
    return snapshot && [...conversationRecords, ...originalConversationRecords].every(record => record.author?.kind !== 'external' ||
      record.executionHostId === snapshot.hostId && record.sourceHostId === snapshot.sourceHostId) ? snapshot : undefined
  }, [readingWindow.snapshot, conversationRecords, originalConversationRecords])
  const channelProfiles = useChannelActorProfiles(channelAuthors, channelOwner, readingEnabled && documentVisible &&
    conversationReading?.consumer?.visible !== false && conversationReading?.consumer?.activityShown !== false)
  const describeSpeaker = useMemo(() => {
    if (!channelAuthors.length) return describeBaseSpeaker
    const external = createSpeakerResolver({ originalChannel, lookupExternal: author => channelProfiles.get(channelProfileKey(author)) })
    return ((speaker, size) => speaker.role === 'external' ? external(speaker) :
      describeBaseSpeaker?.(speaker, size) ?? external(speaker)) satisfies DescribeSpeaker
  }, [describeBaseSpeaker, channelProfiles, channelAuthors.length, originalChannel])

  const segmentEls = useRef(new Map<string, HTMLElement>())
  function captureLayoutAnchor(viewport: HTMLElement): ReturnType<typeof conversationReadingAnchor> {
    const previous = positionedFrame.current
    const sameWindow = windowId && previous?.windowId === windowId && previous.feed === viewport && previous.document === viewport.ownerDocument
    return captureReadingAnchor(viewport, undefined, sameWindow ? anchorRef.current : null)
  }
  function captureReadingAnchor(viewport: HTMLElement, target?: EventTarget | null,
    retained?: ReturnType<typeof conversationReadingAnchor>): ReturnType<typeof conversationReadingAnchor> {
    const node = target instanceof Node ? target : conversationSelectedRange(viewport.ownerDocument.getSelection())?.startContainer
    const element = node instanceof Element ? node : node?.parentElement
    const segment = element?.closest<HTMLElement>('[data-segment-key]')
    if (segment && viewport.contains(segment)) return { kind: 'segment', id: segment.dataset.segmentKey!, offset: segment.getBoundingClientRect().top - viewport.getBoundingClientRect().top }
    const observed = visibleShells.current
    return conversationReadingAnchor(viewport, undefined, false, observed?.feed === viewport && observed.sessionId === sessionId ? observed.shells : undefined, retained)
  }
  const readEntryImage = useCallback<ReadPastedImage>(path => readingEnabled && readPastedImage
    ? readPastedImage(path) : Promise.resolve(null), [readingEnabled, readPastedImage])
  const origin = useMemo(() => {
    for (const it of unifiedItems) {
      const t = it.createdAt
      if (t !== undefined) return t
    }
    return 0
  }, [unifiedItems])
  const [rulerSequence, setRulerSequence] = useState<ConversationReadingSequence | null>(null)
  const [acceptedGroups, setAcceptedGroups] = useState<ReadonlyMap<string, AcceptedConversationGroup>>(() => new Map())
  const currentAcceptedGroups = useRef(acceptedGroups)
  currentAcceptedGroups.current = acceptedGroups
  const registerGroup = useCallback<RegisterConversationGroup>(group => {
    setAcceptedGroups(previous => new Map(previous).set(group.id, group))
    return () => setAcceptedGroups(previous => {
      if (previous.get(group.id) !== group) return previous
      const next = new Map(previous)
      next.delete(group.id)
      return next
    })
  }, [])
  const rulerParent = rulerSequence?.records ?? conversationRecords
  const parentRulerRecords = useMemo(() => conversationRulerRecords(sessionId, nativeHistoryPage, unifiedItems, rulerParent),
    [sessionId, nativeHistoryPage, unifiedItems, rulerParent])
  const rulerRecords = useMemo(() => withAcceptedProcessSteps(parentRulerRecords, rulerSequence, acceptedGroups),
    [parentRulerRecords, rulerSequence, acceptedGroups])
  const activity = useMemo(() => projectAgentActivityHistory(items), [items])
  const [selectedRecordId, setSelectedRecordId] = useState<string | null>(null)
  const readingScope = JSON.stringify([executionHostId, sessionId, conversationReading?.identity])
  const [previousPlace, setPreviousPlace] = useState<{
    scope: string; place: RulerPlace; selected: string | null; following: boolean; unavailable?: boolean
  } | null>(null)
  useEffect(() => { setPreviousPlace(null) }, [readingScope])


  const [locateRequest, setLocateRequest] = useState<(ConversationLocateRequest & { passage?: ReadingPassage }) | null>(null)
  const locatedMessageKey = locateRequest?.sourceKey
  useEffect(() => {
    if (!locateRequest) return
    const timer = window.setTimeout(() => setLocateRequest(null), 2200)
    return () => window.clearTimeout(timer)
  }, [locateRequest])
  useEffect(() => { setLocateRequest(null) }, [sessionId])
  // 跟随状态是一个**值**，判定全在 lib 里；组件只负责把几何量喂进去、把决定执行掉。
  // 这样"什么时候该贴底"能被断言，而不是埋在一个 effect 里——本仓库测试不跑 effect。
  const lastSessionIdRef = useRef<string | null>(null)
  const currentSessionId = sessionId

  useEffect(() => {
    if (!readingEnabled) return
    if (currentSessionId && lastSessionIdRef.current !== currentSessionId) {
      lastSessionIdRef.current = currentSessionId
      followRef.current = initFollowState()
      setShowJump(false)
      pinToBottom()
    }
  }, [currentSessionId, readingEnabled])

  const readingHeight = (el: HTMLElement, clientHeight: number): number => Math.max(clientHeight, readingContentEnd(el))
  const feedGeometry = (): ScrollGeometry | null => {
    const el = feedEl ?? logRef.current?.closest('.activity-feed')
    if (!(el instanceof HTMLElement)) return null
    const { scrollTop, clientHeight } = el
    return { scrollTop, scrollHeight: readingHeight(el, clientHeight), clientHeight }
  }
  function syncTailPosition(): void {
    const geometry = feedGeometry()
    if (geometry) setAtLoadedTail(isAtReadingTail(geometry))
  }
  function syncTailAfterLayout(cause?: 'resize', pinned = false): void {
    // Only a pin in this same layout already sampled the tail. Historical restore can still have follow intent.
    if (pinned || positionedFrame.current?.phase === 'awaiting-layout') return
    if (followRef.current.following || atLoadedTail) { syncTailPosition(); return }
    if (cause !== 'resize' || !feedEl) return
    // Only a resize close to the physical end can expose the last row.
    // Check the actual marker there, excluding the feed's bottom padding.
    const { scrollTop, scrollHeight, clientHeight } = feedEl
    if (isNearBottom({ scrollTop, scrollHeight, clientHeight })) {
      setAtLoadedTail(isAtReadingTail({ scrollTop, scrollHeight: readingHeight(feedEl, clientHeight), clientHeight }))
    }
  }

  const pinToBottom = (): ScrollGeometry | null => {
    const el = feedEl ?? logRef.current?.closest('.activity-feed')
    if (!(el instanceof HTMLElement)) return null
    anchorRef.current = null
    const clientHeight = el.clientHeight, scrollHeight = readingHeight(el, clientHeight)
    const target = Math.max(0, scrollHeight - clientHeight)
    if (el.scrollTop !== target) el.scrollTop = target
    markProgrammaticReadingScroll(el)
    // The button can leave and expand the scrollport before the first scroll
    // event arrives. Compare its clamp against the pin, not the old page.
    const scrollTop = el.scrollTop
    physicalScrollRef.current = { scrollTop, scrollHeight: el.scrollHeight, clientHeight }
    followRef.current = { ...followRef.current, lastScrollTop: scrollTop }
    const geometry = { scrollTop, scrollHeight, clientHeight }
    setAtLoadedTail(isAtReadingTail(geometry))
    return geometry
  }

  const jumpToLatest = (): void => {
    readAhead.cancel()
    if (feedEl) takeReadingPosition(feedEl)
    anchorRef.current = null
    const geometry = pinToBottom()
    if (geometry) followRef.current = onScroll(followRef.current, geometry)
    followRef.current = { ...followRef.current, following: true }
    setShowJump(shouldShowJumpToLatest(followRef.current))
  }

  const needsCurrentWindow = readingWindow.historical || readingWindow.held || Boolean(readingWindow.error && readingWindow.currentOutside)
  const returnToLatest = (): void => {
    readAhead.cancel()
    if (needsCurrentWindow) {
      readingWindow.showCurrent()
    } else jumpToLatest()
  }

  const handleReadingWheel = (event: WheelEvent<HTMLDivElement>): void => {
    if (!event.currentTarget.contains(event.target as Node)) return
    const el = event.currentTarget
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? el.clientHeight : 1)
    if (delta) takeReadingPosition(el)
    if (delta < 0 || delta > 0 && !followingCurrent()) anchorRef.current = captureReadingAnchor(el, event.target)
    requestReadingEdge(Math.sign(delta), el, delta)
  }
  const requestReadingEdge = (direction: number, el: HTMLElement, delta = 0): void => {
    if (!readingActive || !direction) return
    readingWindow.cancelCoverage()
    const edge = direction < 0 ? 'earlier' : 'newer'
    if (!readingWindow.canReadDirection(edge)) {
      readAhead.cancel()
      return
    }
    const full = readingWindow.windowFullDirection === edge
    const atEdge = readingEdgeDistance(edge, el, delta) <= 1 &&
      (readingEdgeDistance(edge === 'earlier' ? 'newer' : 'earlier', el) > 1 ||
        // A folded history can expose both markers. Actual lower-edge motion
        // still authorizes its adjacent page on this first input.
        edge === 'newer' && el.scrollTop > 1 && el.scrollHeight - el.clientHeight - el.scrollTop - delta <= 1)
    if (full ? !atEdge : !readingEdgeIsNear(edge, el, delta)) {
      readAhead.cancel(); return
    }
    readAhead.request(edge, { force: true, allowWindowShift: atEdge })
  }
  function readingEdgeIsNear(direction: 'earlier' | 'newer', el: HTMLElement, delta = 0): boolean {
    return readingEdgeDistance(direction, el, delta) <= Math.max(80, el.clientHeight * 2)
  }
  function readingEdgeDistance(direction: 'earlier' | 'newer', el: HTMLElement, delta = 0): number {
    const { clientHeight, scrollTop } = el
    const nextTop = Math.max(0, scrollTop + delta)
    if (direction === 'earlier') {
      const boundary = earlierRef.current
      const boundaryTop = boundary ? scrollTop + boundary.getBoundingClientRect().bottom - el.getBoundingClientRect().top : 0
      return nextTop - boundaryTop
    }
    const tail = readingHeight(el, clientHeight)
    return tail >= scrollTop ? tail - clientHeight - nextTop : Infinity
  }

  // 用户主动往上滚才脱离；内容变长不算——两者都会让"离底部的距离"变大，能区分它们的证据是
  // scrollTop 本身有没有减少。判定在 lib 里，这里只把事件折进去。
  useEffect(() => {
    if (!readingEnabled) return
    const el = feedEl ?? logRef.current?.closest('.activity-feed')
    if (!(el instanceof HTMLElement)) return
    const handle = (): void => {
      if (positionedFrame.current?.phase === 'awaiting-layout') return
      const { geometry: physical, origin } = observeReadingScroll(el, physicalScrollRef)
      const geometry = { ...physical, scrollHeight: readingHeight(el, physical.clientHeight) }
      const direction = Math.sign(geometry.scrollTop - followRef.current.lastScrollTop)
      followRef.current = onScroll(followRef.current, geometry, origin)
      if (geometry.scrollTop > Math.max(0, geometry.scrollHeight - geometry.clientHeight) + FOLLOW_THRESHOLD_PX)
        followRef.current = { ...followRef.current, following: false }
      if (origin !== 'restore' && direction) {
        anchorRef.current = followingCurrent() ? null : captureReadingAnchor(el)
      }
      setAtLoadedTail(isAtReadingTail(geometry))
      setShowJump(shouldShowJumpToLatest(followRef.current))
      if (origin === 'user' && direction) {
        // Returning to a retained tail cancels further backfill. The in-flight
        // page can still contribute earlier rows without a second latest read.
        if (direction > 0 && followRef.current.following && !readingWindow.historical && !readingWindow.held && readingWindow.loadingEarlier) returnToLatest()
        else requestReadingEdge(direction, el)
      }
    }
    el.addEventListener('scroll', handle, { passive: true })
    return () => el.removeEventListener('scroll', handle)
  }, [feedEl, readingWindow.historical, readingWindow.loading, readingWindow.hasMore, readingWindow.hasNewer, readingWindow.error, readingWindow.coverageLoading, readingWindow.loadingEarlier, readingWindow.windowFullDirection, conversationReading?.enabled, readingEnabled])

  // The frame's layout effect owns its pin. The shared BodyWork handles later mounted or resized bodies.
  useEffect(() => {
    if (!readingEnabled || readingWindow.historical || positionedFrame.current?.phase === 'awaiting-layout') return
    if (!followRef.current.following || !conversationReading?.enabled) syncTailAfterLayout()
    setShowJump(shouldShowJumpToLatest(followRef.current))
  }, [unifiedItems, nativeHistoryPage, sessionId, feedEl, readingWindow.historical, readingEnabled, conversationReading?.enabled])

  // Current readers should not repeatedly click Current after the shared source
  // advances beyond this local window. Historical reading and selection own their position.
  useEffect(() => {
    if (!conversationReading?.enabled || !readingWindow.newerOutside || readingWindow.historical
      || readingWindow.loading || !followRef.current.following || !feedEl) return
    const attempt = (): void => {
      if (!followRef.current.following || !conversationReading.enabled) return
      if (hasReadingSelection(feedEl)) return
      readingWindow.showLatestAutomatically()
    }
    attempt()
  }, [conversationReading?.enabled, readingWindow.newerOutside, readingWindow.historical,
    readingWindow.loading, readingWindow.error, recentNativePage, showJump, feedEl])

  function deferredReadingTarget(step: HTMLElement): HTMLElement | null {
    const title = step.querySelector<HTMLElement>('[data-observation-step-id]')
    return title?.hidden ? step.querySelector(':scope > .wf-native-process__body') : title
  }

  // This same exact rendered-record owner also serves closed Sessions with no Run.
  function locateLoadedRecord(sourceKey: string, isCurrent: () => boolean, {
    focus = true, reference, findText
  }: { focus?: boolean; reference?: ConversationItemRef; findText?: string | undefined } = {}): boolean {
    if (!readingEnabled || !feedEl?.isConnected || !isCurrent()) return false
    const exact = reference && JSON.stringify(reference)
    const matches = Array.from(feedEl.querySelectorAll<HTMLElement>('.log-turn[data-message-source-key], .conversation-a2a-notice[data-message-source-key], .conversation-reply-observation[data-message-source-key], .conversation-original-record[data-message-source-key], [data-conversation-process-source-key], [data-deferred-process-id][data-message-source-key], [data-turn-failure-record-id][data-message-source-key]'))
      .filter(node => node.dataset.messageSourceKey === sourceKey && (!exact || node.dataset.conversationItemRef === exact) && (node.matches('.conversation-reply-observation') || !node.closest('.conversation-reply-observation')))
    const owners = matches.filter(node => !matches.some(parent => parent !== node && parent.contains(node)))
    if (owners.length !== 1) return false
    const node = owners[0]!
    if (node.closest('[hidden], [inert], [aria-hidden="true"]')) return false
    const head = node.hasAttribute('data-deferred-process-id') ? deferredReadingTarget(node) ?? node
      : node.matches('.conversation-reply-observation')
      ? node.querySelector<HTMLElement>('[data-observation-step-id]') ?? node
      : node.querySelector<HTMLElement>('.log-turn__head, .wf-tool-row') ?? node
    if (head.closest('[hidden], [inert], [aria-hidden="true"]')) return false
    followRef.current = { ...followRef.current, following: false }
    head.scrollIntoView({ block: 'center', behavior: 'instant' })
    anchorRef.current = captureReadingAnchor(feedEl, node)
    markProgrammaticReadingScroll(feedEl, 'navigation')
    if (!isCurrent()) return false
    // A native disclosure's summary is its keyboard focus target.
    const focusTarget = node.hasAttribute('data-deferred-process-id') ? head : node.querySelector<HTMLElement>(':scope > summary, :scope > .conversation-turn-failure__details > summary') ?? node
    if (focus) focusTarget.focus({ preventScroll: true })
    const r = head.getBoundingClientRect(), viewport = feedEl.getBoundingClientRect()
    const inView = r.width > 0 && r.height > 0 && r.bottom > viewport.top && r.top < viewport.bottom
    if (inView) {
      const body = findText && node.matches('.log-turn') ? node.querySelector<HTMLElement>('.log-turn__body') : null
      if (body && findText) setLocateRequest({ sourceKey, passage: { node: body, query: findText } })
      else setLocateRequest(current => current?.sourceKey === sourceKey ? current : { sourceKey })
    }
    return inView
  }

  const loadedProse = useContext(LoadedConversationProseContext)
  useLayoutEffect(() => {
    if (!loadedProse || !inspectLoadedProse || !readingActive || !feedEl || !executionHostId) return
    const current = () => loadedProse.current === reader && feedEl.isConnected &&
      !feedEl.closest('[hidden], [inert], [aria-hidden="true"]')
    const reader: LoadedConversationProse = {
      hostId: executionHostId, agentSessionId: sessionId,
      read: () => current() ? inspectLoadedConversationProse(feedEl, conversationRecords, sessionId) : [],
      locate: entry => locateLoadedRecord(entry.sourceKey, current, { reference: entry.reference })
    }
    loadedProse.current = reader
    return () => { if (loadedProse.current === reader) loadedProse.current = null }
  })
  function revealSource(sourceKey: string) {
    setLocateRequest({ sourceKey })
    if (sourceKey !== locatedMessageKey || !feedEl) return
    // The same target may have been closed while its position is still highlighted.
    // Reopen its retained native disclosures before measuring and focusing the original.
    const originals = Array.from(feedEl.querySelectorAll<HTMLDetailsElement>('details[data-original-contribution]'))
      .filter(node => node.dataset.messageSourceKey === sourceKey)
    const original = originals.length === 1 ? originals[0] : undefined
    for (let detail: HTMLDetailsElement | null | undefined = original; detail && feedEl.contains(detail); detail = detail.parentElement?.closest('details')) {
      if (!detail.open) detail.open = true
    }
  }
  function deferredStep(reference: ConversationItemRef) {
    const id = conversationRecordId(reference)
    return conversationRecords.find(record => record.original.kind === 'deferred' && record.sourceHostId === reference.hostId
      && record.deferred?.records.some(member => member.id === id)
      && conversationMessageSourceKey(record.agentSessionId, record.source) === conversationMessageSourceKey(reference.agentSessionId, reference.source))
  }
  const [groupTargets] = useState<ConversationGroupTargets>(() => new Map())
  async function revealOutlineStep(reference: ConversationItemRef, sourceKey: string, signal: AbortSignal, isCurrent: () => boolean): Promise<boolean | 'outside'> {
    if (!readingEnabled || !feedEl?.isConnected || signal.aborted || !isCurrent()) return false
    const snapshot = readingWindow.inspect().snapshot
    if (!snapshot?.window.view || !snapshot.outline?.some(row => row.kind === 'group' && row.group.sources.includes(reference.source.kind))) return 'outside'
    const child = readingWindow.openProcessGroup()
    try {
      const batch = await child.locate(snapshot.window.view, reference, signal)
      const position = batch.window.group, record = projectConversationWindow(batch).records[0]
      const parent = position && snapshot.outline.find(row => row.kind === 'group' && row.group.id === position.id)
      if (signal.aborted || !isCurrent() || !position || parent?.kind !== 'group' || parent.group.revision !== position.revision ||
        parent.group.count !== position.count || position.offset < 0 || position.offset >= position.count || !record?.deferred ||
        !record.deferred.records.some(member => member.id === conversationRecordId(reference)) ||
        !groupTargets.get(position.id)?.(position.revision, position.offset, record)) return false
      return await revealDeferredStep(record, sourceKey, signal, isCurrent, position.id)
    } catch (error) {
      if ((error as { code?: string })?.code === 'AGENT_SESSION_HISTORY_RECORD_UNAVAILABLE') return 'outside'
      throw error
    } finally { child.close() }
  }
  const localReveal = useRef<{ controller: AbortController; records?: readonly ConversationRecord[] } | null>(null)
  useEffect(() => () => localReveal.current?.controller.abort(), [feedEl, readingEnabled, executionHostId, sessionId])
  useEffect(() => {
    const reveal = localReveal.current
    if (reveal?.records && reveal.records !== conversationRecords) reveal.controller.abort()
  }, [conversationRecords])
  function revealDeferredStep(record: ConversationRecord, sourceKey: string, signal: AbortSignal, isCurrent: () => boolean, outlineGroup?: string, focus = true): Promise<boolean> {
    if (!feedEl || signal.aborted || !isCurrent()) return Promise.resolve(false)
    const thread = feedEl.querySelector<HTMLElement>('.conversation-native-thread')
    if (!thread) return Promise.resolve(false)
    const group = [...thread.querySelectorAll<HTMLElement>('[data-conversation-process-members]')].find(node =>
      outlineGroup ? node.dataset.conversationProcessGroup === outlineGroup : (JSON.parse(node.dataset.conversationProcessMembers!) as ConversationProcessMember[]).some(member => member.id === record.id))
    if (!group) return Promise.resolve(locateLoadedRecord(sourceKey, isCurrent, { focus }))
    if (!outlineGroup) group.querySelector<HTMLButtonElement>('.wf-head[aria-expanded="false"]')?.click()
    revealSource(sourceKey)
    const scope = group, viewport = feedEl
    return new Promise(resolve => {
      const observer = new MutationObserver(check)
      const cancel = () => finish(false)
      function finish(located: boolean) {
        observer.disconnect()
        signal.removeEventListener('abort', cancel)
        resolve(located)
      }
      function check() {
        if (signal.aborted || !isCurrent() || !scope.isConnected) { finish(false); return }
        const step = [...scope.querySelectorAll<HTMLElement>('[data-deferred-process-id]')].find(node => node.dataset.messageSourceKey === sourceKey)
        if (!step?.querySelector(':scope > .wf-native-process__body:not([hidden])')) return
        const target = deferredReadingTarget(step)
        if (target && !target.closest('[hidden], [inert], [aria-hidden="true"]') && target.getBoundingClientRect().height > 0)
          finish(locateLoadedRecord(sourceKey, isCurrent, { focus }))
      }
      observer.observe(viewport, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-expanded', 'hidden', 'inert'] })
      signal.addEventListener('abort', cancel, { once: true })
      check()
    })
  }
  const revealLoadedRecord: RevealConversationItem = async (reference, routeHostId = executionHostId) => {
    if (routeHostId !== executionHostId || reference.agentSessionId !== sessionId) return { kind: 'unavailable', message: 'This point belongs to another original conversation. Its reference is kept.' }
    const sourceKey = conversationMessageSourceKey(reference.agentSessionId, reference.source)
    localReveal.current?.controller.abort()
    const deferred = deferredStep(reference)
    const present = originalConversationRecords.some(record => record.sourceHostId === reference.hostId && conversationMessageSourceKey(record.agentSessionId, record.source) === sourceKey)
    if (sourceKey && (deferred || !present)) {
      const current = new AbortController()
      localReveal.current = { controller: current, records: conversationRecords }
      try {
        const located = deferred ? await revealDeferredStep(deferred, sourceKey, current.signal, () => !current.signal.aborted)
          : await revealOutlineStep(reference, sourceKey, current.signal, () => !current.signal.aborted)
        return current.signal.aborted ? { kind: 'cancelled' } : located === true ? { kind: 'located' } : { kind: 'unavailable', message: 'The original process step could not be located in the current reading window.' }
      } catch (error) { return current.signal.aborted ? { kind: 'cancelled' } : { kind: 'unavailable', message: String(error) } }
      finally { if (localReveal.current?.controller === current) localReveal.current = null }
    }
    if (!present) return { kind: 'unavailable', message: 'The original source Host is unconfirmed or does not match this record. Its reference and content are kept.' }
    if (sourceKey) { revealSource(sourceKey); await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))) }
    return sourceKey && locateLoadedRecord(sourceKey, () => readingEnabled)
      ? { kind: 'located' } : { kind: 'unavailable', message: 'The exact original record is not in this loaded reading window. The point is kept; read earlier records or reconnect its original source, then try again.' }
  }

  const outlineReveal = useRef<{ generation: number; controller: AbortController } | null>(null)
  useEffect(() => () => {
    outlineReveal.current?.controller.abort()
    outlineReveal.current = null
  }, [revealRequest?.generation, feedEl, readingEnabled, executionHostId, sessionId])
  useEffect(() => {
    if (!revealRequest) { revealReadGeneration.current = null; return }
    if (!readingEnabled || !feedEl || outlineReveal.current?.generation === revealRequest.generation) return
    if (!revealRequest.isCurrent()) { revealRequest.complete(false); return }
    const reading = readingWindow.inspect()
    if (conversationReading && (reading.loading || reading.inFlight || reading.watch.binding || reading.held || !reading.snapshot && !reading.error)) return
    // A mounted Reader speaks in its original Host namespace, independently of the display route.
    const readerHostId = conversationReading?.reference.hostId ?? executionHostId
    const target = revealRequest.record, source = target.source
    const sourceChanged = ['AGENT_SESSION_HISTORY_SOURCE_CHANGED', 'native-source-changed'].includes(
      (reading.error as (Error & { code?: string }) | null)?.code ?? '')
    if (source.kind === 'native' && (sourceChanged || nativeHistoryPage &&
      (nativeHistoryPage.source.providerId !== source.providerId || nativeHistoryPage.source.nativeSessionId !== source.nativeSessionId))) {
      revealRequest.complete(false, '原生来源已变化，当前阅读窗口保留；请刷新来源后再定位。'); return
    }
    const snapshot = reading.snapshot
    const deferred = !revealRequest.inputId && deferredStep(target)
    const present = Boolean(deferred) || originalConversationRecords.some(record => record.sourceHostId === target.hostId &&
      (!revealRequest.inputId || record.input?.id === revealRequest.inputId) &&
      conversationMessageSourceKey(record.agentSessionId, record.source) === revealRequest.sourceKey)
    const targetCoverage = snapshot?.coverage.filter(coverage => coverage.source.kind === source.kind &&
      (source.kind === 'captured' || coverage.source.kind === 'native' &&
        coverage.source.providerId === source.providerId && coverage.source.nativeSessionId === source.nativeSessionId)) ?? []
    // A partial cut can contain the exact record. Another source's failure
    // stays visible without vetoing a location in the accepted frame.
    const withinOutline = !revealRequest.inputId && snapshot?.outline?.some(row => row.kind === 'group' && row.group.sources.includes(source.kind))
    const acceptedTargetAvailable = (current: typeof reading) => current.snapshot === snapshot &&
      current.error === current.sourceError && current.errorOperation === null &&
      (present || withinOutline) &&
      snapshot !== null && snapshot.hostId === readerHostId && snapshot.agentSessionId === target.agentSessionId && snapshot.sourceHostId === target.hostId &&
      targetCoverage.length === 1 && (targetCoverage[0]!.current === 'complete-through-cut' || targetCoverage[0]!.current === 'partial')
    if (reading.error && !acceptedTargetAvailable(reading)) { revealRequest.complete(false, `读取对话失败：${reading.error.message}`); return }
    if (!snapshot || snapshot.hostId !== readerHostId || snapshot.agentSessionId !== target.agentSessionId ||
      snapshot.sourceHostId !== target.hostId) {
      revealRequest.complete(false, '记录关系未确认，无法定位。'); return
    }
    const id = conversationRecordId(target)
    const loaded = Boolean(deferred) || originalConversationRecords.some(record => record.records?.some(original => original.id === id)
      || record.deferred?.records.some(original => original.id === id))
    if (conversationReading && revealReadGeneration.current !== revealRequest.generation && !loaded) {
      readAhead.cancel()
      if (snapshot.outline?.some(row => row.kind === 'group') && !revealRequest.inputId) {
        if (conversationReading.consumer?.activityShown === false) { if (!revealRequest.present()) revealRequest.complete(false); return }
        const controller = new AbortController()
        outlineReveal.current = { generation: revealRequest.generation, controller }
        const signal = AbortSignal.any([controller.signal, revealRequest.signal])
        void revealOutlineStep(target, revealRequest.sourceKey, signal, revealRequest.isCurrent).then(result => {
          if (signal.aborted || !revealRequest.isCurrent()) return
          if (result !== 'outside') { revealRequest.complete(result, undefined); return }
          outlineReveal.current = null
          revealReadGeneration.current = revealRequest.generation
          void readingWindow.selectRecord(target, { signal: revealRequest.signal })
        }).catch(error => { if (!signal.aborted && revealRequest.isCurrent()) revealRequest.complete(false, String(error)) })
        return
      }
      revealReadGeneration.current = revealRequest.generation
      void readingWindow.selectRecord(target, { signal: revealRequest.signal })
      return
    }
    if (!present) { revealRequest.complete(false, '当前有界对话窗口中没有这条记录，无法确认位置。'); return }
    if (conversationReading?.consumer?.activityShown === false) {
      if (!revealRequest.present()) revealRequest.complete(false)
      return
    }
    if (deferred) {
      const controller = new AbortController()
      const signal = AbortSignal.any([controller.signal, revealRequest.signal])
      void revealDeferredStep(deferred, revealRequest.sourceKey, signal, revealRequest.isCurrent).then(located => {
        if (!signal.aborted && revealRequest.isCurrent()) revealRequest.complete(located, undefined)
      })
      return () => controller.abort()
    }
    revealSource(revealRequest.sourceKey)
    const frame = requestAnimationFrame(() => {
      if (!revealRequest.isCurrent() || !feedEl.isConnected) { revealRequest.complete(false); return }
      const current = readingWindow.inspect()
      if (conversationReading && (current.loading || current.inFlight || current.watch.binding || current.held)) return
      if (current.snapshot !== snapshot) return
      if (current.error && !acceptedTargetAvailable(current)) { revealRequest.complete(false, `读取对话失败：${current.error.message}`); return }
      const located = locateLoadedRecord(revealRequest.sourceKey, revealRequest.isCurrent, { findText: revealRequest.findText })
      revealRequest.complete(located, located ? undefined : current.error ? `读取对话失败：${current.error.message}` : undefined)
    })
    return () => cancelAnimationFrame(frame)
  }, [revealRequest, feedEl, originalConversationRecords, nativeHistoryPage, readingEnabled, executionHostId,
    conversationReading?.reference.hostId, conversationReading?.consumer?.activityShown,
    readingWindow.snapshot, readingWindow.settledReads, readingWindow.loading, readingWindow.held, readingWindow.error])

  const locateRef = useRef<{ frame: number | null; source: readonly ConversationRecord[]; enabled: boolean }>({ frame: null, source: rulerParent, enabled: readingEnabled })
  locateRef.current.source = rulerParent
  locateRef.current.enabled = readingEnabled
  useEffect(() => () => { if (locateRef.current.frame !== null) cancelAnimationFrame(locateRef.current.frame) }, [sessionId])
  function selectRulerRecord(record: RulerRecord, rememberPlace = false): void {
    if (locateRef.current.frame !== null) cancelAnimationFrame(locateRef.current.frame)
    if (!readingEnabled || !feedEl) return
    const observed = visibleShells.current
    const place = rememberPlace && observed?.feed === feedEl && observed.sessionId === sessionId
      ? captureRulerPlace(feedEl, observed.shells) : undefined
    const startTop = feedEl.scrollTop
    const following = followingCurrent()
    const didLocate = () => {
      if (place && Math.abs(feedEl.scrollTop - startTop) > 1)
        setPreviousPlace({ scope: readingScope, place, selected: selectedRecordId, following })
    }
    const target = record.target
    if (target.kind === 'outline') {
      const page = currentAcceptedGroups.current.get(target.groupId)
      const step = page?.byPosition.get(target.position)
      const sourceKey = record.sourceKey
      if (!page || page.revision !== target.revision || page.count !== target.count || !step || !sourceKey) return
      if (!page.reveal(target.position, target.reference)) return
      localReveal.current?.controller.abort()
      const controller = new AbortController()
      localReveal.current = { controller }
      setSelectedRecordId(record.id)
      const isCurrent = () => {
        const current = currentAcceptedGroups.current.get(target.groupId)
        return !controller.signal.aborted && current?.revision === target.revision && current.count === target.count && current.byPosition.get(target.position) === step
      }
      void revealDeferredStep(step, sourceKey, controller.signal, isCurrent, page.id, false).then(located => {
        if (located && isCurrent()) didLocate()
        if (localReveal.current?.controller === controller) localReveal.current = null
      })
      return
    }
    const accepted = rulerParent.find(member => member.id === record.id)
    if (!accepted) return
    localReveal.current?.controller.abort()
    setSelectedRecordId(record.id)
    const source = rulerParent
    const thread = feedEl.querySelector<HTMLElement>('.conversation-native-thread')
    if (!thread) return
    const current = () => locateRef.current.source === source && locateRef.current.enabled && thread.isConnected
    const group = [...thread.querySelectorAll<HTMLElement>('[data-conversation-process-members]')]
      .find(node => (JSON.parse(node.dataset.conversationProcessMembers ?? '[]') as ConversationProcessMember[]).some(member => member.id === record.id))
    const toggle = group?.querySelector<HTMLButtonElement>('.wf-head[aria-expanded="false"]')
    toggle?.click()
    const sourceKey = conversationMessageSourceKey(accepted.agentSessionId, accepted.source)
    if (sourceKey) setLocateRequest({ sourceKey })
    const findNode = (): HTMLElement | undefined => {
      const key = target.kind === 'observed' ? capturedKeys[target.index] : undefined
      const node = target.kind === 'observed' ? (key === undefined ? undefined : segmentEls.current.get(key))
        : [...thread.querySelectorAll<HTMLElement>('[data-native-record-id], [data-native-step-id]')]
          .find(node => node.closest<HTMLElement>('[data-native-source]')?.dataset.nativeSource === target.source && (node.dataset.nativeRecordId === target.recordId || node.dataset.nativeStepId === target.recordId))
      return node ?? [...thread.querySelectorAll<HTMLElement>('[data-deferred-process-id][data-message-source-key]')]
        .find(node => node.dataset.messageSourceKey === sourceKey)
    }
    locateRef.current.frame = requestAnimationFrame(() => {
      locateRef.current.frame = null
      if (!current()) return
      if (target.kind === 'observed' && source !== conversationRecords && sourceKey) {
        if (locateLoadedRecord(sourceKey, current, { focus: false })) didLocate()
        return
      }
      findNode()?.querySelector<HTMLButtonElement>('.wf-tool-row[aria-expanded="false"]')?.click()
      locateRef.current.frame = requestAnimationFrame(() => {
        locateRef.current.frame = null
        if (!current()) return
        const node = findNode()
        if (!node) return
        followRef.current = { ...followRef.current, following: false }
        node.scrollIntoView({ block: 'nearest' })
        anchorRef.current = captureReadingAnchor(feedEl, node)
        markProgrammaticReadingScroll(feedEl, 'navigation')
        didLocate()
      })
    })
  }

  const hasConversationRecords = Boolean(readingWindow.snapshot?.outline?.length) || conversationRecords.length > 0 || Boolean(readingWindow.projection?.inputs.length)
    || nativeHistoryPage?.agentSessionId === sessionId && nativeHistoryPage.items.length > 0
  const hasConversationContent = hasConversationRecords || conversationCoverage.some(source => source.gaps.some(isCapturedProcessDetailGap))
  useLayoutEffect(() => {
    const previous = positionedFrame.current
    if (!readingActive || !feedEl) {
      if (previous) previous.phase = 'parked'
      return
    }
    const sameViewport = previous?.feed === feedEl && previous.document === feedEl.ownerDocument
    const frameChanged = !sameViewport || previous.page !== nativeHistoryPage || previous.items !== capturedItems
    const noticeChanged = previous?.error !== readingWindow.error || previous?.newerOutside !== readingWindow.newerOutside
    // A retained cut needs position repair after the browser places the real viewport.
    // Reuse the body observer; changed frames and notices still restore in their commit.
    const awaitingLayout = !frameChanged && !noticeChanged && previous.phase !== 'positioned' &&
      hasConversationContent && !moteConversation && Boolean(feedEl.ownerDocument.defaultView?.ResizeObserver)
    positionedFrame.current = { windowId, page: nativeHistoryPage, items: capturedItems, error: readingWindow.error,
      newerOutside: readingWindow.newerOutside, feed: feedEl, document: feedEl.ownerDocument,
      phase: awaitingLayout ? 'awaiting-layout' : 'positioned' }
    if (awaitingLayout) return
    if (anchorRef.current) {
      anchorRef.current = restoreConversationAnchor(feedEl, anchorRef.current)
      markProgrammaticReadingScroll(feedEl)
    } else if (frameChanged || previous?.phase === 'parked') {
      if (!followLayout()) markProgrammaticReadingScroll(feedEl)
      // Mote can already display its own messages while the original Reader waits.
      else if (hasAcceptedFrame || moteConversation) pinToBottom()
    }
  }, [windowId, nativeHistoryPage, capturedItems, readingWindow.error, readingWindow.newerOutside, feedEl, consumerDocument,
    readingActive, hasAcceptedFrame, hasConversationContent, moteConversation])
  const readPending = readingEnabled && readingWindow.loading
  const initialReadPending = readPending && !hasAcceptedFrame || readingEnabled && conversationAwaitingFirstContent(readingWindow.snapshot)
  const earlierReadPending = readingWindow.loadingEarlier || readingWindow.coverageLoading
  const hasReadContent = hasConversationContent || rulerRecords.length > 0
  usePublishConversationContent(executionHostId ?? conversationReading?.reference.hostId, sessionId, readingActive && hasConversationRecords)
  const readingIssues: ConversationReadIssue[] = []
  const savedInputIssue = hasReadContent && readingWindow.issue?.kind === 'saved-input' ? readingWindow.issue : null
  const coverageNotice = savedInputIssue ? { message: `部分已保存的输入待核实。${savedInputIssue.message}`,
    action: { label: '重新核实已保存的输入', disabled: readingWindow.loading || !readingEnabled, run: readingWindow.retry } } : undefined
  const coverageSummary = savedInputIssue ? '阅读范围与来源 · 有输入待核实' : '阅读范围与来源'
  if (!savedInputIssue && (readingWindow.error || !hasReadContent && readingWindow.automaticReadError)) {
    const kind = readingWindow.issue?.kind ?? 'read'
    readingIssues.push({
      id: 'conversation-records', label: 'Conversation records', kind,
      reasons: [readingWindow.error ?? readingWindow.automaticReadError!.message], loading: readingWindow.issueLoading,
      ...(kind === 'read' ? { actionLabel: readingWindow.retryLabel === 'Retry' ? 'Retry conversation records' : readingWindow.retryLabel } : {}),
      onAction: kind === 'source' ? readingWindow.showCurrentSource : readingWindow.retry,
      ...(kind !== 'source' && !needsCurrentWindow && readingWindow.canOpenFreshCurrent ? { openCurrent: readingWindow.showCurrent } : {})
    })
  }
  if (needsCurrentAnswers && (answers.error || answers.observationError)) readingIssues.push({
    id: 'question-answers', label: 'Current question answers',
    kind: answers.error ? 'read' : conversationObservationKind(answers.observationError!, answers.inspect().watch.closed),
    reasons: [(answers.error ?? answers.observationError)!.message], loading: answers.loading,
    ...(answers.error ? { actionLabel: answers.retry ? 'Retry current question answers' : 'Read current question answers' } : {}),
    onAction: answers.retry ?? answers.returnToLatest
  })
  const readFailure = conversationReading && readingIssues.length > 0 ? <ConversationReadingFeedback phase="interrupted"
    scope={JSON.stringify(['conversation-reading', executionHostId, sessionId, conversationReading.identity])}
    issues={readingIssues} hasContent={hasReadContent} visible={readingEnabled} /> : null
  const emptyInterruption = Boolean(readFailure && !hasReadContent)
  const initialReading = !hasReadContent && !readFailure && !earlierReadPending && initialReadPending
  const initialReadingInFeed = initialReading && (!moteConversation || !moteMainService)
  const emptyReadStatus = initialReading ? <ConversationReadingFeedback phase="opening" visible={readingActive} /> : null
  const hasEarlier = emptyInterruption ? !readingWindow.loading && readingWindow.canReadDirection('earlier')
    : Boolean(readingWindow.hasMore || readingWindow.automaticReadError)
  const hasNewer = emptyInterruption ? !readingWindow.loading && readingWindow.canReadDirection('newer') : readingWindow.hasNewer
  // Reading navigation belongs to the message flow; the ruler keeps temporal facts only.
  const canRefreshOriginal = conversationReading?.opened && !conversationReading.range
  const readingEntry = conversationReading && (hasEarlier || hasNewer ||
    canRefreshOriginal || conversationReading.opened && conversationReading.onClose || readingAction || conversationReading.nativeSourceFacts?.nativeConfirmation) ? (
    <div ref={earlierRef} className="activity-feed__reading" data-conversation-reading={readingWindow.historical ? 'earlier' : 'current'}>
      <div className="activity-feed__reading-entry">
        <ConversationDirectionActions progress={directionProgress} hasEarlier={hasEarlier}
          hasNewer={hasNewer} disabled={readingWindow.loading && !readingWindow.coverageLoading || !conversationReading.enabled}
          pending={earlierReadPending} error={readingWindow.automaticReadError?.message ?? null}
          earlier={readingWindow.automaticReadError ? readingWindow.retry : readEarlierRecords} newer={readNewerRecords} />
        {conversationReading.nativeSourceFacts?.nativeConfirmation ? <>
          <span className="activity-feed__reading-status">{readingWindow.previousSource ? 'Previous native source' : 'Current native source'}</span>
          <button type="button" className="activity-feed__reading-action" disabled={!conversationReading.enabled}
            onClick={() => { readAhead.cancel(); readingWindow.showCurrentSource() }}>Current source</button>
          <button type="button" className="activity-feed__reading-action" disabled={!conversationReading.enabled}
            onClick={() => { readAhead.cancel(); readingWindow.showPreviousSource() }}>Previous source</button>
        </> : null}
        {canRefreshOriginal ? <button type="button" className="activity-feed__reading-action"
          disabled={readingWindow.loading || !readingEnabled}
          onClick={() => { readAhead.cancel(); readingWindow.refreshOriginal() }}>重读原对话</button> : null}
        {conversationReading.opened && conversationReading.onClose ? <button ref={returnRef} type="button"
          className="activity-feed__reading-action" aria-label={`Return to ${conversationReading.returnLabel ?? 'Activity'}`}
          onClick={conversationReading.onClose}><ThemeNavigationBackIcon size={12} aria-hidden="true" />Return</button> : null}
        {!moteConversation || moteMainService ? readingAction : null}
      </div>
    </div>
  ) : null
  const collapseTraces = (nativeHistoryPage?.items.some(item => item.contentParts.some(part =>
    part.kind === 'reasoning' || part.kind === 'tool-call' || part.kind === 'tool-result')) || conversationRecords.some(record =>
    record.original.kind === 'deferred' && record.original.item.kind === 'native' && record.original.item.parts.some(part =>
      part.kind === 'reasoning' || part.kind === 'tool-call' || part.kind === 'tool-result'))) ? <button type="button"
    className="conversation-process-collapse" aria-label="收起已展开的过程详情"
    title={traceDisclosure.expandedTraces.size ? '收起本页已展开的工具与思考详情；保留答案和过程摘要' : '本页没有已展开的工具或思考详情'}
    disabled={!readingEnabled} aria-disabled={traceDisclosure.expandedTraces.size === 0}
    onMouseDown={event => event.preventDefault()} onClick={event => {
      if (traceDisclosure.expandedTraces.size === 0) return
      followRef.current = { ...followRef.current, following: false }
      if (feedEl) {
        anchorRef.current = captureReadingAnchor(feedEl)
        const focused = feedEl.ownerDocument.activeElement
        const payload = focused instanceof Element ? focused.closest('.conversation-tool-trace__payload, .log-turn__trace-payload') : null
        if (payload && feedEl.querySelector('.conversation-native-thread')?.contains(payload)) event.currentTarget.focus({ preventScroll: true })
      }
      traceAnchorPending.current = true
      setShowJump(true)
      traceDisclosure.collapse()
    }}><ThemeLayoutCollapseAllIcon size={13} aria-hidden="true" /></button> : null

  // A recent source update can lead the committed window for one render. It is
  // independent of the reader's position and must not flash a scroll affordance.
  const needsReturnToLatest = !emptyInterruption && (showJump && (!atLoadedTail || readingWindow.currentOutside)
    || needsCurrentWindow)
  const currentActionLabel = needsCurrentWindow && readingWindow.error ? '读取当前记录' : '滚动到最新'
  const floatingFailure = moteMainService ? null : readFailure
  const returnPlace = previousPlace?.scope === readingScope && readingEnabled ? previousPlace : null
  function returnToReadingPlace(): void {
    if (!returnPlace || !feedEl) return
    const original = restoreRulerPlace(feedEl, returnPlace.place)
    if (!original) {
      setPreviousPlace({ ...returnPlace, unavailable: true })
      return
    }
    if (locateRef.current.frame !== null) cancelAnimationFrame(locateRef.current.frame)
    localReveal.current?.controller.abort()
    readAhead.cancel()
    const geometry = feedGeometry()!
    const following = returnPlace.following && !readingWindow.historical && isAtReadingTail(geometry)
    followRef.current = { ...followRef.current, following, lastScrollTop: geometry.scrollTop }
    anchorRef.current = following ? null : conversationReadingAnchor(feedEl, undefined, false, [original])
    markProgrammaticReadingScroll(feedEl)
    setShowJump(!following)
    setAtLoadedTail(isAtReadingTail(geometry))
    setSelectedRecordId(returnPlace.selected)
    setLocateRequest(null)
    setPreviousPlace(null)
    const track = feedEl.querySelector<HTMLElement>('.activity-ruler__track')
    const focusTarget = track?.getClientRects().length ? track : feedEl
    focusTarget.focus({ preventScroll: true })
  }
  const readingOverlay = (floatingFailure || needsReturnToLatest || returnPlace) ? (
    <div className="activity-feed__overlay">
      {floatingFailure}
      {returnPlace ? <div className="conversation-ruler__return">
        <button type="button" onClick={returnToReadingPlace}><SemanticIcon name="navigation.back" size={14} />返回刚才阅读处</button>
        {returnPlace.unavailable ? <span role="status">原位置当前未显示。回到该段记录后可重试。</span> : null}
      </div> : null}
      {needsReturnToLatest ? <ConversationLatestButton className="activity-feed__jump" data-conversation-current-entry
        label={currentActionLabel} disabled={!readingEnabled}
        title={readingWindow.held ? '原阅读位置和选区已保留，取消选择或移开当前阅读位置后可滚动到最新' : currentActionLabel}
        onClick={() => { if (feedEl && clearSelectionForReadingNavigation(feedEl)) returnToLatest() }} /> : null}
    </div>
  ) : null

  const renderReadingHeader = (tools: ReactNode, rulerContent?: ReactNode): JSX.Element => {
    const moteInitialReading = moteConversation && initialReading
    const header = <div key="reading-header" className="activity-feed__reading-header" data-has-ruler={rulerContent ? 'true' : undefined}
      data-initial-reading={initialReading && !moteConversation || undefined}>
      {moteMainService ? <>{readingNotice}{readFailure}</> : null}
      {rulerContent ?? (moteInitialReading ? null : emptyReadStatus)}
      {readingEntry}
      {!rulerContent ? <div className="reading-find__floating-trigger">
        {readingActive && hasAcceptedFrame && hasConversationContent && !conversationReading?.range
          ? <ConversationHistoryWindowMenu window={rulerWindow} onWindow={setRulerWindow} /> : null}
        {tools}
      </div> : null}
    </div>
    return moteConversation ? <>{readingAction && !moteMainService ? <div className="activity-feed__session-actions" aria-label="原 Agent 会话操作" data-original-session-actions><span>原 Agent 会话</span>{readingAction}</div> : null}{moteInitialReading && !moteMainService ? <div className="activity-feed__reading-header" data-mote-initial-reading data-initial-reading={initialReading || undefined}>{emptyReadStatus}</div> : null}<details className="mote-conversation__reading-tools"><summary>{moteMainService ? '详情与原会话' : '阅读与来源'}</summary>{header}</details></> : header
  }

  const messageRecordActions: NonNullable<ComponentProps<typeof ConversationView>['renderRecordActions']> = (reference, active, hostId, record) => <>
    {renderRecordActions?.(reference, active, hostId)}
    {deriveAgent && active && record.source.kind === 'native' && record.kind === 'assistant-message' &&
      <ConversationDeriveAction agent={deriveAgent} reference={reference} record={record} />}
    <ConversationReferenceAction reference={reference} record={record} routeHostId={hostId} describeSpeaker={describeSpeaker} />
  </>
  const renderSurface = (content: (findTrigger: ReactNode) => JSX.Element): JSX.Element => {
    return <ConversationDeriveScope agent={deriveAgent}><ConversationLandmarkScope><ConversationSideReference source={referenceScope}
      active={readingEnabled && documentVisible} onReveal={conversationReading ? referenceNavigation.reveal : revealLoadedRecord}
      readHistoryResource={readHistoryResource} readPastedImage={readPastedImage} workspaceRoot={workspaceRoot} homeDir={homeDir}
      preserveReading={() => {
        const anchor = feedEl && captureReadingAnchor(feedEl)
        return () => {
          if (!feedEl || !anchor) return
          anchorRef.current = restoreConversationAnchor(feedEl, anchor, 'resize')
          markProgrammaticReadingScroll(feedEl)
        }
      }}><ReadingFind
    passage={locateRequest?.passage}
    active={readingEnabled} source={JSON.stringify([executionHostId, sessionId, conversationReading?.identity])}
    renderMore={conversationReading && readingVisible && !conversationReading.range ? query =>
      <ConversationHistoryFind key={JSON.stringify([conversationReading.identity, query])} query={query}
        reference={conversationReading.reference} routed={!conversationReading.port && conversationReading.reference.hostId === executionHostId && conversationReading.reference.agentSessionId === sessionId} /> : undefined}
    label="loaded conversation" bodySelector=".log-turn__body, .log-row__prose, .conversation-tool-trace__payload, .wf-native-process__body, .log-diff__body" scrollSelector=".activity-feed"
    onOpen={() => {
      followRef.current = { ...followRef.current, following: false }
      if (feedEl) anchorRef.current = captureReadingAnchor(feedEl)
    }}>
    {findTrigger => <>{content(findTrigger)}{readingOverlay}</>}
  </ReadingFind></ConversationSideReference></ConversationLandmarkScope></ConversationDeriveScope>
  }

  // Native reading and the original Mote dialogue/dispatches are independent
  // sources. Keep both inside this same feed, including before a native window
  // has been accepted; a missing native cut must not remove healthy work rows.
  const renderMoteBody = (body: (entries: readonly ConversationRecordInsertion[]) => ReactNode, unlocated = false) => !moteConversation && unlocated ? body([]) : (
    <div ref={logRef}>
      <MoteActivityConversation records={conversationRecords} historical={readingWindow.historical} sessionId={sessionId} executionHostId={executionHostId} enabled={moteConversation} visible={readingEnabled && documentVisible}
        {...(describeSpeaker ? { describeSpeaker } : {})} sourceRevision={JSON.stringify([activitySemantic, lastCapturedId])}
        geometry={{ viewport: () => feedEl, content: () => logRef.current, following: () => false, pinToBottom: () => pinToBottom() !== null,
          captureAnchor: () => { if (feedEl) anchorRef.current = captureLayoutAnchor(feedEl) },
          restoreAnchor: () => { if (feedEl && anchorRef.current) { anchorRef.current = restoreConversationAnchor(feedEl, anchorRef.current); markProgrammaticReadingScroll(feedEl) } } }}>
        {body}
      </MoteActivityConversation>
    </div>
  )

  if (compactUnavailable && emptyInterruption) {
    return <div className="activity-feed--compact-unavailable">{readFailure}</div>
  }

  if (!hasConversationContent) {
    let emptyBody: ReactNode = null
    if (!initialReading && !emptyInterruption) {
      if (capability === 'unavailable') emptyBody = <div className="activity-feed__empty">This executor does not provide structured activity. Terminal remains available.</div>
      else if (!showEmptyState(displayState, items)) emptyBody = <WorkingIndicator active={activitySemantic === 'active'} />
      else if ((!readPending || hasAcceptedFrame) && !readingWindow.error) emptyBody = <div className="activity-feed__empty">{conversationReading?.opened ? '此读取范围尚无对话记录。' : 'No structured activity yet. Terminal remains available.'}</div>
    }
    return renderSurface(findTrigger => (
      <div className="activity-feed" role="region" tabIndex={0} aria-label="对话消息" data-workbench-reading-scroll data-initial-reading={initialReadingInFeed || undefined} onKeyDown={handleReadingKey} data-mote-conversation={moteConversation ? 'true' : undefined} ref={setFeedEl}
        onWheel={handleReadingWheel}>
        {moteMainService ? null : readingNotice}
        <ConversationCoverage coverage={conversationCoverage} summary={savedInputIssue ? coverageSummary : undefined} notice={coverageNotice} onLocate={revealLoadedRecord} />
        {fileReferenceNotice}
        {renderReadingHeader(findTrigger)}
        {renderMoteBody(entries => entries.length ? entries.map(entry => <div key={entry.key}>{entry.content}</div>) : emptyBody, true)}
      </div>
    ))
  }

  const registerSegment = (key: string) => (el: HTMLDivElement | null): void => {
    if (el) {
      el.dataset.segmentKey = key
      segmentEls.current.set(key, el)
    } else {
      segmentEls.current.delete(key)
    }
  }

  const renderCaptured = (record: ConversationRecord, item: AgentTimelineItem, disclosure?: ConversationProcessProps['disclosure'], capturedPresentation?: CapturedMessagePresentation): JSX.Element => {
    const key = capturedSegmentKey(item.id)
    // Identity is resolved once here; the shared message only renders that verdict.
    const reference = conversationItemRef(record)
    const speaker = record.speaker ?? speakerOf(item)
    const described = speaker ? describeSpeaker?.(speaker) : undefined
    return (
      // One wrapper per segment carries the scroll target, the observer key, and the selection
      // marker, so the three log registers below stay unaware of the ruler wiring.
      <div
        key={key}
        className="activity-log__segment"
        {...(record.role === 'process' ? { 'data-conversation-process-source-key': conversationMessageSourceKey(sessionId, record.source), 'data-message-source-key': conversationMessageSourceKey(sessionId, record.source) } : {})}
        ref={registerSegment(key)}
      >
        {record.role !== 'process' && record.role !== 'interaction' && speaker ? (
          <CapturedConversationMessage
            active={readingEnabled}
            item={item}
            {...capturedPresentation}
            record={record}
            messageActions={<>{reference && messageRecordActions(reference, readingEnabled, executionHostId, record)}{item.kind === 'assistant_message' && item.agentSessionId === sessionId &&
              !item.authorAgentSessionId && item.authorHuman !== true && item.authorExternal === undefined && item.source !== 'user'
              ? renderMessageActions?.({ kind: 'captured', agentSessionId: sessionId, recordId: item.id }) : null}</>}
            conversationSessionId={sessionId}
            {...(executionHostId ? { executionHostId } : {})}
            {...(item.kind === 'user_message' ? { publicContent: item.publicContent ?? 'unknown' } : {})}
            {...(item.kind === 'user_message' || speaker.role === 'system' || item.sourceDevice || item.sourceChannel ? { inputSource: { kind: 'captured' as const, submissionId: item.id, ...(item.sourceChannel ? { channel: item.sourceChannel } : {}), ...(item.sourceDevice ? { device: item.sourceDevice } : {}) } } : {})}
            located={locatedMessageKey === conversationMessageSourceKey(sessionId, { kind: 'captured', recordId: item.id })}
            locatedSourceKey={locatedMessageKey}
            {...(describeSpeaker ? { describeSpeaker } : {})}
            {...(speaker.role === 'system' ? { recordTitle: item.title } : {})}
            origin={origin}
            speaker={speaker}
            workspaceRoot={workspaceRoot}
            homeDir={homeDir}
            {...(described ?? {})}
            {...(openWorkspaceFile ? { openWorkspaceFile } : {})}
            {...(readPastedImage ? { readPastedImage: readEntryImage } : {})}
            {...(openHttpLink ? { openHttpLink } : {})}
            {...(onContinue ? { onContinue: () => onContinue(buildContinuationPrompt(unifiedItems, item)) } : {})}
            {...(onSelectAnnotation ? { onSelectAnnotation } : {})}
          />
        ) : (
          <CapturedProcessRecord record={record} origin={origin} workspaceRoot={workspaceRoot}
            located={locatedMessageKey === conversationMessageSourceKey(sessionId, record.source)}
            {...(disclosure ? { disclosure } : {})} />
        )}
      </div>
    )
  }

  return renderSurface(findTrigger => {
    const tools = <>{collapseTraces}{findTrigger}{renderReadingTools?.(readingEnabled, revealLoadedRecord)}</>
    return <div className="activity-feed" role="region" tabIndex={0} aria-label="对话消息" data-workbench-reading-scroll data-initial-reading={initialReadingInFeed || undefined} onKeyDown={handleReadingKey} data-mote-conversation={moteConversation ? 'true' : undefined} ref={setFeedEl}
      onWheel={handleReadingWheel} onPointerDownCapture={event => {
        if (event.currentTarget.contains(event.target as Node)) takeReadingPosition(event.currentTarget)
      }}>
      {moteMainService ? null : readingNotice}
      {fileReferenceNotice}
      {capability === 'unavailable' ? (
        <div className="activity-feed__empty" role="status">
          This executor does not provide structured activity. Terminal remains available.
        </div>
      ) : null}
      {renderReadingHeader(tools, rulerRecords.length > 0 ? <ConversationReadingRuler
        feedEl={feedEl} sessionId={sessionId} readingEnabled={readingEnabled} rulerRecords={rulerRecords} capturedKeys={capturedKeys}
        visibleShells={visibleShells} rulerWindow={rulerWindow} onWindow={setRulerWindow} selectedRecordId={selectedRecordId}
        atCurrentTail={readingEnabled && atLoadedTail && !readingWindow.historical && !readingWindow.currentOutside}
        selectRulerRecord={record => selectRulerRecord(record, true)} hasMore={conversationReading ? readingWindow.hasMore : undefined}
        pending={readPending && !earlierReadPending} activity={activity.segments} describeSpeaker={describeSpeaker}
        tools={tools} /> : undefined)}
      {renderMoteBody(entries =>
      <ConversationView detailsOnlyMetadata sourceLabelsInDetails showInputSource={false} coverageSummary={coverageSummary} coverageNotice={coverageNotice}
        readingGeometry={{ viewport: () => feedEl, content: () => logRef.current,
          following: () => !readingWindow.historical && followLayout(), pinToBottom: () => acceptObservedLayout() && pinToBottom() !== null,
          captureAnchor: () => {
            if (feedEl && positionedFrame.current?.phase !== 'awaiting-layout') anchorRef.current = captureLayoutAnchor(feedEl)
          },
          restoreAnchor: restoreAfterObservedLayout,
          onLayout: syncTailAfterLayout }}
        presentation={{ controller: presentation, pending: readingWindow.held, onRelease: readingWindow.showLatestAutomatically,
          watchSelection: readingWindow.newerOutside && !readingWindow.historical && followRef.current.following,
          intent: readingWindow.presentationIntent }}
        page={nativeHistoryPage}
        readActivity={readingWindow.readActivity}
        outline={readingWindow.snapshot?.outline} groupTargets={groupTargets} registerGroup={registerGroup}
        {...(acceptedGroups.size ? { onReadingSequence: setRulerSequence } : {})}
        openProcessGroup={readingWindow.openProcessGroup} readProcessDetail={readingWindow.readProcessDetail}
        groupPinned={groupPinned}
        records={conversationRecords}
        originalRecords={originalConversationRecords}
        coverage={conversationCoverage}
        onLocateRecord={revealLoadedRecord}
        renderCapturedRecord={(record, disclosure, presentation) => record.original.kind === 'captured'
          ? renderCaptured(record, record.original.item, disclosure, presentation) : null}
        insertions={[...entries, { key: 'native-reading-tail', role: 'anchor', ...(nativeTailBeforeRecordId ? { beforeRecordId: nativeTailBeforeRecordId } : {}), content: nativeTailMarker }]}
        traceDisclosure={traceDisclosure}
        questionAnswerContext={questionAnswerContext}
        {...(historyBoundary ? {
          recordBoundary: { ...historyBoundary, content: historyDivider }
        } : {})}
        renderQuestionNotice={renderConversationQuestionNotice}
        {...(questionDraftNotice ? { questionDraftNotice } : {})}
        {...(questionReplyRoute ? { questionReplyRoute } : {})}
        {...(questionReplyTarget ? { questionReplyTarget } : {})}
        {...(questionReplyContext ? { questionReplyContext } : {})}
        {...(onOpenQuestionTerminal ? { onOpenQuestionTerminal } : {})}
        {...(questionReplyState ? { questionReplyState } : {})}
        {...(questionReplyDraft ? { questionReplyDraft } : {})}
        {...(onQuestionReply ? { onQuestionReply } : {})}
        {...(onQuestionDraftChange ? { onQuestionDraftChange } : {})}
        active={readingVisible}
        renderRecordActions={messageRecordActions}
        {...(renderMessageActions ? { renderMessageActions } : {})}
        renderProcess={props => <ConversationProcessObservation process={props} scope={processScope}
          selected={pinnedProcess} onSelect={setPinnedProcess} onLocate={revealLoadedRecord} active={readingEnabled && documentVisible} />}
        sessionId={sessionId}
        {...(executionHostId ? { executionHostId } : {})}
        locateRequest={locateRequest}
        {...(onContinue ? { onContinue } : {})}
        workspaceRoot={workspaceRoot}
        homeDir={homeDir}
        {...(describeSpeaker ? { describeSpeaker } : {})}
        {...(openWorkspaceFile ? { openWorkspaceFile } : {})}
        {...(readPastedImage ? { readPastedImage } : {})}
        {...(readHistoryResource ? { readHistoryResource } : {})}
        {...(openHttpLink ? { openHttpLink } : {})}
        {...(onSelectAnnotation ? { onSelectAnnotation } : {})}
      />)}
      {/* The working signal is part of the readable extent: following pins to the tail
          marker, so the indicator sits above it and stays visible at the bottom. */}
      {showWorking ? <WorkingIndicator active={activitySemantic === 'active'} /> : null}
      <div ref={readingTailRef} data-conversation-reading-tail aria-hidden="true" />
    </div>
  })
}, (previous, current) => sameActivityProps(previous, current))
