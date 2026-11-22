import { Button } from '@agentmux/client-ui/components/Button'
import { MoteActivityConversation } from './MoteActivityConversation'
import { CapturedProcessRecord } from '@agentmux/client-ui/components/CapturedProcessRecord'
import { conversationItemRef, conversationRecordId } from '@agentmux/core/conversation'
import { ConversationCoverage } from '@agentmux/client-ui/components/ConversationCoverage'
import type { ConversationPresentationController } from '@agentmux/client-ui/use-conversation-record-layout'
import { type AgentConversationRecord, type ConversationItemRef } from '@agentmux/core/conversation'
import { projectConversationWindow, type ConversationRecord } from '@agentmux/client-ui/conversation-records'
import { conversationReadSourceKey, unreadSubmissionReadSource } from '@agentmux/client-ui/conversation-sources'
import { consumeProgrammaticReadingScroll, markProgrammaticReadingScroll } from '@agentmux/client-ui/reading-scroll'
import { CapturedConversationMessage, type CapturedMessagePresentation } from '@agentmux/client-ui/components/CapturedConversationMessage'
import { ReadingFind } from '@agentmux/client-ui/components/ReadingFind'
import { useConversationTraceDisclosure } from '@agentmux/client-ui/conversation-trace-disclosure'
import type { ConversationReplySource } from '@agentmux/core/prompt-reaction'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type JSX, type ReactNode, type ComponentProps, type KeyboardEvent, type RefObject, type WheelEvent } from 'react'
import type { AgentDisplayState, AgentSessionHistoryPage } from '@agentmux/core'
import type { AgentObservation } from '@agentmux/core/agent-status'
import type { AgentTimelineItem } from '../../../shared/contracts'
import {
  initFollowState,
  FOLLOW_THRESHOLD_PX,
  onScroll,
  shouldShowJumpToLatest,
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
import { FullPageLoadingSurface } from './FullPageLoadingSurface'
import { ConversationLoadingFlow } from './ConversationLoadingFlow'
import { ConversationReadFailure, type ConversationReadIssue } from './ConversationReadFailure'
import { useWorkbenchDocument } from '../lib/workbench-document'
import { useWorkbenchDocumentVisibility } from '../lib/workbench-window-registry'
import { ConversationReadingRuler, type ConversationVisibleShells } from './ConversationReadingRuler'
export { Ruler } from './ConversationRuler'
import { RULER_WINDOWS, conversationRulerRecords, type RulerRecord, type RulerWindow } from '../lib/conversation-ruler'
import { projectAgentActivityHistory } from '@agentmux/core/timeline'
import type { DescribeSpeaker } from './ConversationAxis'
import { ConversationView } from '@agentmux/client-ui/components/ConversationView'
import { ConversationLatestButton } from '@agentmux/client-ui/components/ConversationLatestButton'
import type { ConversationProcessMember, ConversationProcessProps } from '@agentmux/client-ui/components/ConversationRecordSequence'
import { renderConversationQuestionNotice } from './ConversationQuestionNotice'
import type { ConversationAnnotationSelection } from '@agentmux/client-ui/conversation-annotation'
import { SemanticIcon } from './semantic-icons'
import { ConversationProcessObservation } from './ConversationProcessSurface'
import { conversationMessageSourceKey } from '@agentmux/client-ui/conversation-message-location'
import { conversationReadingAnchor, restoreConversationAnchor, useSessionConversationWindow, type ConversationReading } from '../lib/session-conversation-window'
import type { ConversationRevealRequest, RevealConversationItem } from '../lib/mailbox-message-navigation'
import { registerConversationConsumer, conversationFrameObservation, conversationRenderedObservation, conversationInspectionError } from '../lib/conversation-consumer-observation'
import { conversationDiagnosticFrame } from '@agentmux/client-ui/conversation-reading-diagnostics'
import { workbenchDocumentIdentity } from '../lib/workbench-window-registry'
import { useConversationReadAhead } from '@agentmux/client-ui/use-conversation-read-ahead'
import type { ConversationConsumerQuery } from '@agentmux/core/control'
import type { ConversationConsumerSample } from '../../../shared/conversation-consumer-observation'
import { channelProfileKey, useChannelActorProfiles } from '../lib/use-channel-actor-profiles'
import { agentSessionIdsOfUserMessages, createSpeakerResolver } from '@agentmux/client-ui/conversation-speaker'
import { conversationAwaitingFirstContent, useConversationView, type ConversationReadProgress } from '@agentmux/client-ui/use-conversation-view'
import { api } from '../lib/api'

const ThemeNavigationUpIcon = semanticIconComponent('navigation.up')
const ThemeNavigationBackIcon = semanticIconComponent('navigation.back')
const ThemeLayoutCollapseAllIcon = semanticIconComponent('layout.collapse-all')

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
      {failed ? <span className="activity-feed__reading-failure" role="status" aria-live="polite">
        <span>{busy ? 'Loading earlier…' : 'Retry loading earlier'}</span>
        <span>{error || 'The original read failed.'}</span>
      </span> : <span className="activity-feed__earlier-label" data-busy-label="Loading earlier…">
        <span {...(busy ? { role: 'status', 'aria-live': 'polite' as const } : {})}>{busy ? 'Loading earlier…' : 'Earlier'}</span>
      </span>}
    </button> : null}
    {hasNewer ? <button type="button" className="activity-feed__reading-action" disabled={unavailable}
      title="Continue reading newer conversation records" onClick={newer}>Newer</button> : null}
  </>
}

/**
 * A run of consecutive machine-reported steps between two turns the user can read. Collapsing the run
 * is the second level of folding: level one expands one step's payload, level two hides the whole
 * stretch of lifecycle noise that sits between a prompt and its answer.
 */
type Segment = { kind: 'item'; item: AgentTimelineItem; record: ConversationRecord }

/** Source payloads for the existing leaf renderer and ruler; sequence order stays canonical. */
function buildActivityEntries(projection: ReturnType<typeof projectConversationWindow> | null) {
  const records = projection?.records ?? []
  const nativeTail = records.reduce((last, record, index) => record.source.kind === 'native' ? index : last, -1)
  const afterNativeTail = nativeTail < 0 ? undefined : records[nativeTail + 1]
  const segments: Segment[] = records.flatMap(record => record.original.kind === 'captured'
    ? [{ kind: 'item' as const, item: record.original.item, record }] : [])
  return { records, nativeTailBeforeRecordId: afterNativeTail?.presentationKey ?? afterNativeTail?.id, originalRecords: projection?.originalRecords ?? [], coverage: projection?.timeline.coverage ?? [],
    unifiedItems: segments.map(entry => entry.item), segments }
}

/** A segment paired with the half-open range of event indices it covers, so a position on the ruler
 *  can find the row that hosts that event and the band can read which events are on screen. */
type PlacedSegment = { entry: Segment; key: string; from: number; to: number }

function placeSegments(segments: Segment[]): PlacedSegment[] {
  const placed: PlacedSegment[] = []
  let index = 0
  for (const entry of segments) {
    const size = 1
    const identity = entry.item.id
    const key = JSON.stringify([entry.kind, identity])
    placed.push({ entry, key, from: index, to: index + size - 1 })
    index += size
  }
  return placed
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

export function ActivityView({
  sessionId,
  executionHostId,
  nativeHistoryPage: recentNativePage,
  nativeContextItems,
  onReadingSpeakers,
  conversationReading,
  readingNotice,
  compactUnavailable,
  readingAction,
  revealRequest,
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
  moteConversation = false, moteMainService = false,
  questionReplyRoute, questionReplyTarget, questionReplyContext, questionDraftNotice, onOpenQuestionTerminal, questionReplyState, questionReplyDraft, onQuestionDraftChange, onQuestionReply,
  renderMessageActions, renderRecordActions, renderReadingTools
}: {
  sessionId: string
  executionHostId?: string
  nativeHistoryPage?: AgentSessionHistoryPage | null
  nativeContextItems?: AgentSessionHistoryPage['items']
  onReadingSpeakers?: (owner: string, ids: readonly string[] | null) => void
  conversationReading?: ConversationReading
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
  moteMainService?: boolean
  moteConversation?: boolean
  renderRecordActions?: (reference: ConversationItemRef, active: boolean, routeHostId?: string) => ReactNode
  renderReadingTools?: (active: boolean, revealLoaded: RevealConversationItem) => ReactNode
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
  const readingTailRef = useRef<HTMLDivElement>(null)
  const readingSpaceRef = useRef<HTMLDivElement>(null)
  const earlierSpaceAllowed = useRef(false)
  const earlierCommitPending = useRef(false)
  const physicalScrollRef = useRef<ScrollGeometry | null>(null)
  const [rulerWindow, setRulerWindow] = useState<RulerWindow>('24h')
  const presentation = useRef<ConversationPresentationController | null>(null)
  const readingWindow = useSessionConversationWindow(conversationReading, (frame, intent, beforeRecordId) => {
    if (intent === 'earlier' || intent === 'newer' || intent === 'record') followRef.current = { ...followRef.current, following: false }
    const keepAnchor = intent !== 'record' && (intent === 'earlier' || intent === 'newer' || (intent !== 'current' && !followRef.current.following))
    if (presentation.current?.canPresent(frame, { ...(beforeRecordId ? { beforeRecordId } : {}), preserveAnchor: keepAnchor }) === false) return false
    anchorRef.current = keepAnchor && feedEl ? captureReadingAnchor(feedEl) : null
    if (intent === 'earlier') earlierCommitPending.current = true
    if (!keepAnchor) clearEarlierSpace()
    if (intent === 'current') {
      followRef.current = { ...followRef.current, following: true }
    }
    return true
  }, RULER_WINDOWS[rulerWindow], feedEl?.ownerDocument ?? null, () => followRef.current.following)
  function readEarlierRecords(): void {
    readAhead.cancel()
    followRef.current = { ...followRef.current, following: false }
    if (feedEl) anchorRef.current = captureReadingAnchor(feedEl)
    if (!readingWindow.canReadDirection('earlier')) readingWindow.readEarlier()
    else readAhead.request('earlier', true)
  }
  function readNewerRecords(): void {
    readAhead.cancel()
    followRef.current = { ...followRef.current, following: false }
    if (feedEl) anchorRef.current = captureReadingAnchor(feedEl)
    if (!readingWindow.canReadDirection('newer')) readingWindow.readNewer()
    else readAhead.request('newer', true)
  }
  const handleReadingKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    // Portalled summaries belong to the Composer's DOM surface, not this Reader.
    if (!event.currentTarget.contains(event.target as Node)) return
    const interactive = event.target instanceof Element && event.target.closest('input, textarea, select, button, a, [contenteditable]:not([contenteditable="false"]), [role="slider"], [role="button"], [role="textbox"], [role="combobox"], [role="menu"]')
    if (!event.defaultPrevented && !interactive) {
      if (event.target !== event.currentTarget) anchorRef.current = captureReadingAnchor(event.currentTarget, event.target)
      if (['ArrowUp', 'PageUp', 'Home'].includes(event.key)) requestReadingEdge(-1, event.currentTarget)
      if (['ArrowDown', 'PageDown', 'End'].includes(event.key)) requestReadingEdge(1, event.currentTarget)
    }
    if (event.key === 'Escape' && !event.defaultPrevented && conversationReading?.opened && conversationReading.onClose) {
      event.stopPropagation(); conversationReading.onClose()
    }
  }
  useLayoutEffect(() => {
    physicalScrollRef.current = null
    clearEarlierSpace()
  }, [sessionId, conversationReading?.identity, conversationReading?.reference.hostId])
  const nativeHistoryPage = readingWindow.page
  const hasAcceptedFrame = Boolean(conversationReading && readingWindow.snapshot)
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
    if (anchorRef.current) restoreReadingPosition(feedEl, anchorRef.current)
    markProgrammaticReadingScroll(feedEl)
    syncTailPosition()
  }, [traceDisclosure.expandedTraces, feedEl])
  const historyBoundary = readingWindow.historyBoundary
  const boundaryTime = historyBoundary?.recordedAt
  const capturedItems = readingWindow.captured
  const items = capturedItems ?? []
  const readingEnabled = conversationReading?.enabled !== false
  const consumerDocument = useWorkbenchDocument()
  const documentVisible = useWorkbenchDocumentVisibility(consumerDocument)
  const readingActive = conversationReading?.enabled === true && documentVisible && conversationReading.consumer?.visible !== false &&
    conversationReading.consumer?.activityShown !== false
  useEffect(() => { onReadingSpeakers?.(speakerOwner, readingActive ? readingSpeakers : null) }, [onReadingSpeakers, speakerOwner, readingSpeakers, readingActive])
  useEffect(() => () => onReadingSpeakers?.(speakerOwner, null), [onReadingSpeakers, speakerOwner])
  const sameQuestionSource = (page: AgentSessionHistoryPage) => Boolean(nativeHistoryPage &&
    page.agentSessionId === nativeHistoryPage.agentSessionId && page.sourceHostId === nativeHistoryPage.sourceHostId &&
    page.source.providerId === nativeHistoryPage.source.providerId && page.source.nativeSessionId === nativeHistoryPage.source.nativeSessionId)
  const suppliedAnswerContext = recentNativePage && sameQuestionSource(recentNativePage) ? recentNativePage : null
  const needsCurrentAnswers = readingActive && (readingWindow.historical || readingWindow.held) && !suppliedAnswerContext &&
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
    get loading() {
      const { inFlight, backgroundEarlier } = readingWindow.inspect()
      return inFlight && !backgroundEarlier
    },
    frame: readingWindow.snapshot,
    canRead: readingWindow.canReadDirection,
    nearEdge: direction => Boolean(feedEl && feedEl.clientHeight > 0 && readingEdgeIsNear(direction, feedEl, 0, 3)),
    read: (direction, continuation) => {
      if (feedEl) anchorRef.current = captureReadingAnchor(feedEl)
      followRef.current = { ...followRef.current, following: false }
      const progress: ConversationReadProgress | undefined = continuation && direction === 'earlier' &&
        !readingWindow.error && !readingWindow.automaticReadError && !readingWindow.held ? sourceRead => {
          // Pending original source cards still belong to the record presentation.
          if (sourceRead && submissionReadSources.has(conversationReadSourceKey(sourceRead))) return
          return directionProgress.current?.(sourceRead)
        } : undefined
      return readingWindow.prepareDirection(direction, progress)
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
  const positionedFrame = useRef<{ page: typeof nativeHistoryPage; items: typeof capturedItems; feed: HTMLElement; enabled: boolean } | null>(null)
  useLayoutEffect(() => {
    if (earlierCommitPending.current) {
      earlierCommitPending.current = false
      earlierSpaceAllowed.current = true
    }
    const previous = positionedFrame.current, enabled = conversationReading?.enabled === true
    positionedFrame.current = feedEl ? { page: nativeHistoryPage, items: capturedItems, feed: feedEl, enabled } : null
    if (!enabled || !feedEl) return
    const frameChanged = !previous?.enabled || previous.feed !== feedEl || previous.page !== nativeHistoryPage || previous.items !== capturedItems
    // A notice alone can move a retained anchor; the same commit may also contain a new frame.
    if (anchorRef.current) {
      restoreReadingPosition(feedEl, anchorRef.current)
      markProgrammaticReadingScroll(feedEl)
    } else if (frameChanged) {
      if (!followRef.current.following) markProgrammaticReadingScroll(feedEl)
      // Mote can already display its own messages while the original Reader waits.
      else if (hasAcceptedFrame || moteConversation) pinToBottom()
    }
  }, [nativeHistoryPage, capturedItems, readingWindow.error, readingWindow.newerOutside, feedEl, conversationReading?.enabled, hasAcceptedFrame, moteConversation])
  useEffect(() => {
    if (!conversationReading?.enabled || !conversationReading.opened || !conversationReading.onClose) return
    returnRef.current?.focus({ preventScroll: true })
  }, [conversationReading?.opened, conversationReading?.identity])
  const { records: conversationRecords, originalRecords: originalConversationRecords, coverage: conversationCoverage, nativeTailBeforeRecordId, unifiedItems, segments } = useMemo(
    () => buildActivityEntries(readingWindow.projection), [readingWindow.projection])
  const submissionReadSources = useMemo(() => {
    const sources = new Set<string>()
    for (const records of [conversationRecords, originalConversationRecords]) for (const record of records) {
      const source = unreadSubmissionReadSource(record, conversationCoverage)
      if (source) sources.add(source)
    }
    return sources
  }, [conversationRecords, originalConversationRecords, conversationCoverage])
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
    const external = createSpeakerResolver({ lookupExternal: author => channelProfiles.get(channelProfileKey(author)) })
    return ((speaker, size) => speaker.role === 'external' ? external(speaker) :
      describeBaseSpeaker?.(speaker, size) ?? external(speaker)) satisfies DescribeSpeaker
  }, [describeBaseSpeaker, channelProfiles, channelAuthors.length])

  const placed = useMemo(() => placeSegments(segments), [segments])
  const segmentEls = useRef(new Map<string, HTMLElement>())
  function captureReadingAnchor(viewport: HTMLElement, target?: EventTarget | null): ReturnType<typeof conversationReadingAnchor> {
    const selection = viewport.ownerDocument.defaultView?.getSelection()
    const node = target instanceof Node ? target : selection && !selection.isCollapsed && selection.rangeCount ? selection.getRangeAt(0).startContainer : null
    const element = node instanceof Element ? node : node?.parentElement
    const segment = element?.closest<HTMLElement>('[data-segment-key]')
    if (segment && viewport.contains(segment)) return { kind: 'segment', id: segment.dataset.segmentKey!, offset: segment.getBoundingClientRect().top - viewport.getBoundingClientRect().top }
    const observed = visibleShells.current
    return conversationReadingAnchor(viewport, undefined, false, observed?.feed === viewport && observed.sessionId === sessionId ? observed.shells : undefined)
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
  const rulerRecords = useMemo(() => conversationRulerRecords(sessionId, nativeHistoryPage, unifiedItems, conversationRecords),
    [sessionId, nativeHistoryPage, unifiedItems])
  const activity = useMemo(() => projectAgentActivityHistory(items), [items])
  const [selectedRecordId, setSelectedRecordId] = useState<string | null>(null)
  const selectedRecord = rulerRecords.find(record => record.id === selectedRecordId)
  const selectedIndex = selectedRecord?.target.kind === 'observed' ? selectedRecord.target.index : null


  const [locatedMessageKey, setLocatedMessageKey] = useState<string | null>(null)
  useEffect(() => {
    if (!locatedMessageKey) return
    const timer = window.setTimeout(() => setLocatedMessageKey(null), 2200)
    return () => window.clearTimeout(timer)
  }, [locatedMessageKey])
  useEffect(() => { setLocatedMessageKey(null) }, [sessionId])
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

  // The unified sequence owns both pagination edges. Tail padding added only
  // for anchor restoration is outside the readable extent.
  const readingHeight = (el: HTMLElement): number => Math.max(el.clientHeight, readingTailRef.current
    ? el.scrollTop + readingTailRef.current.getBoundingClientRect().top - el.getBoundingClientRect().top
    : el.scrollHeight)
  const feedGeometry = (): ScrollGeometry | null => {
    const el = feedEl ?? logRef.current?.closest('.activity-feed')
    if (!(el instanceof HTMLElement)) return null
    return { scrollTop: el.scrollTop, scrollHeight: readingHeight(el), clientHeight: el.clientHeight }
  }
  function syncTailPosition(): void {
    const geometry = feedGeometry()
    if (geometry) setAtLoadedTail(isNearBottom(geometry))
  }
  function syncTailAfterLayout(cause?: 'resize', pinned = false): void {
    // Only a pin in this same layout already sampled the tail. Historical restore can still have follow intent.
    if (pinned) return
    // Earlier anchor space can extend below the messages. A resize can expose
    // their tail without moving the scrollbar to the end of that empty space.
    if (followRef.current.following || atLoadedTail) { syncTailPosition(); return }
    if (cause !== 'resize' || !feedEl) return
    const anchorSpace = Number.parseFloat(readingSpaceRef.current?.style.height ?? '') || 0
    if (isNearBottom({ scrollTop: feedEl.scrollTop, scrollHeight: feedEl.scrollHeight - anchorSpace, clientHeight: feedEl.clientHeight })) syncTailPosition()
  }

  function clearEarlierSpace(): void {
    earlierSpaceAllowed.current = false
    earlierCommitPending.current = false
    if (readingSpaceRef.current?.style.height) readingSpaceRef.current.style.height = ''
  }
  function restoreReadingPosition(viewport: HTMLElement, anchor: NonNullable<typeof anchorRef.current>): void {
    restoreConversationAnchor(viewport, anchor, earlierSpaceAllowed.current ? readingSpaceRef.current : null)
  }

  const pinToBottom = (): ScrollGeometry | null => {
    clearEarlierSpace()
    const el = feedEl ?? logRef.current?.closest('.activity-feed')
    if (!(el instanceof HTMLElement)) return null
    const clientHeight = el.clientHeight, scrollHeight = readingHeight(el)
    const target = Math.max(0, scrollHeight - clientHeight)
    if (el.scrollTop !== target) el.scrollTop = target
    markProgrammaticReadingScroll(el)
    const geometry = { scrollTop: el.scrollTop, scrollHeight, clientHeight }
    setAtLoadedTail(isNearBottom(geometry))
    return geometry
  }

  const jumpToLatest = (): void => {
    readAhead.cancel()
    anchorRef.current = null
    const geometry = pinToBottom()
    if (geometry) followRef.current = onScroll(followRef.current, geometry)
    followRef.current = { ...followRef.current, following: true }
    setShowJump(shouldShowJumpToLatest(followRef.current))
  }

  const returnToLatest = (): void => {
    readAhead.cancel()
    if (readingWindow.historical || readingWindow.held || readingWindow.error) {
      readingWindow.showCurrent()
    } else jumpToLatest()
  }

  const handleReadingWheel = (event: WheelEvent<HTMLDivElement>): void => {
    if (!event.currentTarget.contains(event.target as Node)) return
    const el = event.currentTarget
    anchorRef.current = captureReadingAnchor(el, event.target)
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? el.clientHeight : 1)
    requestReadingEdge(Math.sign(delta), el, delta)
  }
  const requestReadingEdge = (direction: number, el: HTMLElement, delta = 0): void => {
    if (!readingActive || !direction) return
    readingWindow.cancelCoverage()
    const edge = direction < 0 ? 'earlier' : 'newer'
    if (!readingWindow.canReadDirection(edge) || !readingEdgeIsNear(edge, el, delta)) {
      readAhead.cancel(); return
    }
    // The actual input already qualified its projected edge. Only subsequent
    // pages wait for the completed layout's readable reserve.
    readAhead.request(edge, true)
  }
  function readingEdgeIsNear(direction: 'earlier' | 'newer', el: HTMLElement, delta = 0, screens = 2): boolean {
    const { clientHeight, scrollTop } = el
    const distance = Math.max(80, clientHeight * screens)
    const nextTop = Math.max(0, scrollTop + delta)
    if (direction === 'earlier') {
      const boundary = earlierRef.current
      const boundaryTop = boundary ? scrollTop + boundary.getBoundingClientRect().bottom - el.getBoundingClientRect().top : 0
      return nextTop <= boundaryTop + distance
    }
    const tail = readingHeight(el)
    return tail - scrollTop >= 0 && tail - clientHeight - nextTop <= distance
  }

  // 用户主动往上滚才脱离；内容变长不算——两者都会让"离底部的距离"变大，能区分它们的证据是
  // scrollTop 本身有没有减少。判定在 lib 里，这里只把事件折进去。
  useEffect(() => {
    if (!readingEnabled) return
    const el = feedEl ?? logRef.current?.closest('.activity-feed')
    if (!(el instanceof HTMLElement)) return
    const handle = (): void => {
      const geometry = feedGeometry()
      if (!geometry) return
      const programmatic = consumeProgrammaticReadingScroll(el)
      const direction = Math.sign(geometry.scrollTop - followRef.current.lastScrollTop)
      const physical = { ...geometry, scrollHeight: el.scrollHeight }
      const previous = physicalScrollRef.current
      physicalScrollRef.current = physical
      // A browser clamps the existing position when the viewport or content extent shrinks.
      // That completed layout move cannot borrow a direction for another page request.
      const layoutClamp = previous && (previous.clientHeight !== physical.clientHeight || previous.scrollHeight !== physical.scrollHeight)
        && physical.scrollTop < previous.scrollTop
        && Math.abs(physical.scrollTop - Math.min(previous.scrollTop, Math.max(0, physical.scrollHeight - physical.clientHeight))) <= 1
      if (programmatic !== 'restore' && geometry.scrollTop !== followRef.current.lastScrollTop) anchorRef.current = captureReadingAnchor(el)
      followRef.current = programmatic === 'restore'
        ? { ...followRef.current, lastScrollTop: geometry.scrollTop }
        : onScroll(followRef.current, geometry)
      if (geometry.scrollTop > Math.max(0, geometry.scrollHeight - geometry.clientHeight) + FOLLOW_THRESHOLD_PX)
        followRef.current = { ...followRef.current, following: false }
      if (followRef.current.following && earlierSpaceAllowed.current) {
        clearEarlierSpace()
        followRef.current = { ...followRef.current, lastScrollTop: el.scrollTop }
        markProgrammaticReadingScroll(el)
        syncTailPosition()
      } else setAtLoadedTail(isNearBottom(geometry))
      setShowJump(shouldShowJumpToLatest(followRef.current))
      if (!programmatic && !layoutClamp && direction) {
        // Returning to a retained tail cancels further backfill. The in-flight
        // page can still contribute earlier rows without a second latest read.
        if (direction > 0 && followRef.current.following && !readingWindow.historical && !readingWindow.held && readingWindow.loadingEarlier) returnToLatest()
        else requestReadingEdge(direction, el)
      }
    }
    el.addEventListener('scroll', handle, { passive: true })
    return () => el.removeEventListener('scroll', handle)
  }, [feedEl, readingWindow.historical, readingWindow.loading, readingWindow.hasMore, readingWindow.hasNewer, readingWindow.error, readingWindow.coverageLoading, readingWindow.loadingEarlier, conversationReading?.enabled, readingEnabled])

  // The frame's layout effect owns its pin. The shared BodyWork handles later mounted or resized bodies.
  useEffect(() => {
    if (!readingEnabled || readingWindow.historical) return
    if (!followRef.current.following || !conversationReading?.enabled) syncTailAfterLayout()
    setShowJump(shouldShowJumpToLatest(followRef.current))
  }, [unifiedItems, nativeHistoryPage, sessionId, feedEl, readingWindow.historical, readingEnabled, conversationReading?.enabled])

  // Current readers should not repeatedly click Current after the shared source
  // advances beyond this local window. Historical reading and selection own their position.
  useEffect(() => {
    if (!conversationReading?.enabled || !readingWindow.newerOutside || readingWindow.historical
      || readingWindow.loading || !followRef.current.following || !feedEl) return
    const document = feedEl.ownerDocument
    const attempt = (): void => {
      if (!followRef.current.following || !conversationReading.enabled) return
      const selection = document.defaultView?.getSelection()
      if (selection && !selection.isCollapsed && selection.rangeCount) {
        try { if (selection.getRangeAt(0).intersectsNode(feedEl)) return }
        catch { return }
      }
      readingWindow.showLatestAutomatically()
    }
    attempt()
  }, [conversationReading?.enabled, readingWindow.newerOutside, readingWindow.historical,
    readingWindow.loading, readingWindow.error, recentNativePage, showJump, feedEl])

  // This same exact rendered-record owner also serves closed Sessions with no Run.
  function locateLoadedRecord(sourceKey: string, isCurrent: () => boolean): boolean {
    if (!readingEnabled || !feedEl?.isConnected || !isCurrent()) return false
    const matches = Array.from(feedEl.querySelectorAll<HTMLElement>('.log-turn[data-message-source-key], .conversation-a2a-notice[data-message-source-key], .conversation-reply-observation[data-message-source-key], .conversation-original-record[data-message-source-key], [data-conversation-process-source-key]'))
      .filter(node => node.dataset.messageSourceKey === sourceKey && (node.matches('.conversation-reply-observation') || !node.closest('.conversation-reply-observation')))
    const owners = matches.filter(node => !matches.some(parent => parent !== node && parent.contains(node)))
    if (owners.length !== 1) return false
    const node = owners[0]!
    if (node.closest('[hidden], [inert], [aria-hidden="true"]')) return false
    const head = node.matches('.conversation-reply-observation')
      ? node.querySelector<HTMLElement>('[data-observation-step-id]') ?? node
      : node.querySelector<HTMLElement>('.log-turn__head, .wf-tool-row') ?? node
    followRef.current = { ...followRef.current, following: false }
    head.scrollIntoView({ block: 'center', behavior: 'instant' })
    anchorRef.current = captureReadingAnchor(feedEl, node)
    markProgrammaticReadingScroll(feedEl, 'navigation')
    if (!isCurrent()) return false
    node.focus({ preventScroll: true })
    const r = head.getBoundingClientRect(), viewport = feedEl.getBoundingClientRect()
    const inView = r.width > 0 && r.height > 0 && r.bottom > viewport.top && r.top < viewport.bottom
    if (inView) setLocatedMessageKey(sourceKey)
    return inView
  }
  const revealLoadedRecord: RevealConversationItem = async (reference, routeHostId = executionHostId) => {
    if (routeHostId !== executionHostId || reference.agentSessionId !== sessionId) return { kind: 'unavailable', message: 'This point belongs to another original conversation. Its reference is kept.' }
    const sourceKey = conversationMessageSourceKey(reference.agentSessionId, reference.source)
    if (!originalConversationRecords.some(record => record.sourceHostId === reference.hostId && conversationMessageSourceKey(record.agentSessionId, record.source) === sourceKey)) return { kind: 'unavailable', message: 'The original source Host is unconfirmed or does not match this record. Its reference and content are kept.' }
    if (sourceKey) { setLocatedMessageKey(sourceKey); await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))) }
    return sourceKey && locateLoadedRecord(sourceKey, () => readingEnabled)
      ? { kind: 'located' } : { kind: 'unavailable', message: 'The exact original record is not in this loaded reading window. The point is kept; read earlier records or reconnect its original source, then try again.' }
  }

  useEffect(() => {
    if (!revealRequest) { revealReadGeneration.current = null; return }
    if (!readingEnabled || !feedEl) return
    if (!revealRequest.isCurrent()) { revealRequest.complete(false); return }
    const reading = readingWindow.inspect()
    if (conversationReading && (reading.loading || reading.inFlight || reading.watch.binding || reading.held || !reading.snapshot && !reading.error)) return
    const target = revealRequest.record, source = target.source
    const sourceChanged = ['AGENT_SESSION_HISTORY_SOURCE_CHANGED', 'native-source-changed'].includes(
      (reading.error as (Error & { code?: string }) | null)?.code ?? '')
    if (source.kind === 'native' && (sourceChanged || nativeHistoryPage &&
      (nativeHistoryPage.source.providerId !== source.providerId || nativeHistoryPage.source.nativeSessionId !== source.nativeSessionId))) {
      revealRequest.complete(false, '原生来源已变化，当前阅读窗口保留；请刷新来源后再定位。'); return
    }
    const snapshot = reading.snapshot
    const present = originalConversationRecords.some(record => record.sourceHostId === target.hostId &&
      (!revealRequest.inputId || record.input?.id === revealRequest.inputId) &&
      conversationMessageSourceKey(record.agentSessionId, record.source) === revealRequest.sourceKey)
    const targetCoverage = snapshot?.coverage.filter(coverage => coverage.source.kind === source.kind &&
      (source.kind === 'captured' || coverage.source.kind === 'native' &&
        coverage.source.providerId === source.providerId && coverage.source.nativeSessionId === source.nativeSessionId)) ?? []
    // Another source's service failure cannot take away an accepted healthy target.
    // An actual read failure, unknown coverage or changed target still refuses this request.
    const acceptedTargetAvailable = (current: typeof reading) => current.snapshot === snapshot &&
      current.error === current.sourceError && current.errorOperation === null && present &&
      snapshot !== null && snapshot.hostId === executionHostId && snapshot.agentSessionId === target.agentSessionId && snapshot.sourceHostId === target.hostId &&
      targetCoverage.length === 1 && targetCoverage[0]!.current === 'complete-through-cut'
    if (reading.error && !acceptedTargetAvailable(reading)) { revealRequest.complete(false, `读取对话失败：${reading.error.message}`); return }
    if (!snapshot || snapshot.hostId !== executionHostId || snapshot.agentSessionId !== target.agentSessionId ||
      snapshot.sourceHostId !== target.hostId) {
      revealRequest.complete(false, '记录关系未确认，无法定位。'); return
    }
    const id = conversationRecordId(target)
    const loaded = originalConversationRecords.some(record => record.records?.some(original => original.id === id)
      || record.deferred?.records.some(original => original.id === id))
    if (conversationReading && revealReadGeneration.current !== revealRequest.generation && !loaded) {
      revealReadGeneration.current = revealRequest.generation
      readAhead.cancel()
      void readingWindow.selectRecord(target, { signal: revealRequest.signal })
      return
    }
    if (!present) { revealRequest.complete(false, '当前有界对话窗口中没有这条记录，无法确认位置。'); return }
    if (conversationReading?.consumer?.activityShown === false) {
      if (!revealRequest.present()) revealRequest.complete(false)
      return
    }
    setLocatedMessageKey(revealRequest.sourceKey)
    const frame = requestAnimationFrame(() => {
      if (!revealRequest.isCurrent() || !feedEl.isConnected) { revealRequest.complete(false); return }
      const current = readingWindow.inspect()
      if (conversationReading && (current.loading || current.inFlight || current.watch.binding || current.held)) return
      if (current.snapshot !== snapshot) return
      if (current.error && !acceptedTargetAvailable(current)) { revealRequest.complete(false, `读取对话失败：${current.error.message}`); return }
      const located = locateLoadedRecord(revealRequest.sourceKey, revealRequest.isCurrent)
      revealRequest.complete(located, located ? undefined : current.error ? `读取对话失败：${current.error.message}` : undefined)
    })
    return () => cancelAnimationFrame(frame)
  }, [revealRequest, feedEl, originalConversationRecords, nativeHistoryPage, readingEnabled, executionHostId,
    Boolean(conversationReading), conversationReading?.consumer?.activityShown,
    readingWindow.snapshot, readingWindow.loading, readingWindow.held, readingWindow.error])

  // Segment elements keyed by segment key, so a resolved event index can find its host row and the
  // observer can watch each one.

  const segmentForIndex = (index: number): PlacedSegment | undefined =>
    placed.find((entry) => index >= entry.from && index <= entry.to)

  const selectEvent = (index: number): void => {
    const record = rulerRecords.find(record => record.target.kind === 'observed' && record.target.index === index)
    if (record) selectRulerRecord(record)
  }



  const locateRef = useRef<{ frame: number | null; source: readonly ConversationRecord[]; enabled: boolean }>({ frame: null, source: conversationRecords, enabled: readingEnabled })
  locateRef.current.source = conversationRecords
  locateRef.current.enabled = readingEnabled
  useEffect(() => () => { if (locateRef.current.frame !== null) cancelAnimationFrame(locateRef.current.frame) }, [sessionId])
  function selectRulerRecord(record: RulerRecord): void {
    if (locateRef.current.frame !== null) cancelAnimationFrame(locateRef.current.frame)
    const accepted = conversationRecords.find(member => member.id === record.id)
    if (!accepted || !readingEnabled || !feedEl) return
    setSelectedRecordId(record.id)
    const target = record.target
    const source = conversationRecords
    const thread = feedEl.querySelector<HTMLElement>('.conversation-native-thread')
    if (!thread) return
    const current = () => locateRef.current.source === source && locateRef.current.enabled && thread.isConnected
    const group = [...thread.querySelectorAll<HTMLElement>('[data-conversation-process-members]')]
      .find(node => (JSON.parse(node.dataset.conversationProcessMembers ?? '[]') as ConversationProcessMember[]).some(member => member.id === record.id))
    const toggle = group?.querySelector<HTMLButtonElement>('.wf-head[aria-expanded="false"]')
    toggle?.click()
    const sourceKey = conversationMessageSourceKey(accepted.agentSessionId, accepted.source)
    if (sourceKey) setLocatedMessageKey(sourceKey)
    const findNode = (): HTMLElement | undefined => {
      const host = target.kind === 'observed' ? segmentForIndex(target.index) : undefined
      const node = target.kind === 'observed' ? host && segmentEls.current.get(host.key)
        : [...thread.querySelectorAll<HTMLElement>('[data-native-record-id], [data-native-step-id]')]
          .find(node => node.closest<HTMLElement>('[data-native-source]')?.dataset.nativeSource === target.source && (node.dataset.nativeRecordId === target.recordId || node.dataset.nativeStepId === target.recordId))
      return node ?? [...thread.querySelectorAll<HTMLElement>('[data-deferred-process-id][data-message-source-key]')]
        .find(node => node.dataset.messageSourceKey === sourceKey)
    }
    locateRef.current.frame = requestAnimationFrame(() => {
      locateRef.current.frame = null
      if (!current()) return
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
      })
    })
  }

  const hasUserMessages = Boolean(readingWindow.projection?.inputs.length)
  const hasNativeRecords = nativeHistoryPage?.agentSessionId === sessionId && nativeHistoryPage.items.length > 0
    || conversationRecords.some(record => record.source.kind === 'native')
  const hasItems = unifiedItems.length > 0 || conversationRecords.length > 0
  const readPending = readingEnabled && readingWindow.loading
  const initialReadPending = readPending && !hasAcceptedFrame || readingEnabled && conversationAwaitingFirstContent(readingWindow.snapshot)
  const earlierReadPending = readingWindow.loadingEarlier || readingWindow.coverageLoading
  const hasReadContent = hasUserMessages || hasNativeRecords || hasItems || rulerRecords.length > 0
  const readingIssues: ConversationReadIssue[] = []
  if (readingWindow.error || !hasReadContent && readingWindow.automaticReadError) readingIssues.push({
    id: 'conversation-records', label: 'Conversation records',
    reasons: [readingWindow.error ?? readingWindow.automaticReadError!.message], loading: readingWindow.loading,
    retryLabel: readingWindow.retryLabel === 'Retry' ? 'Retry conversation records' : readingWindow.retryLabel, retry: readingWindow.retry
  })
  if (needsCurrentAnswers && (answers.error || answers.observationError)) readingIssues.push({
    id: 'question-answers', label: 'Current question answers', reasons: [(answers.error ?? answers.observationError)!.message],
    loading: answers.loading, retryLabel: 'Retry current question answers', retry: answers.retry
  })
  const emptyReadFailed = Boolean(readingWindow.error || readingWindow.automaticReadError)
  const readingServiceScope = JSON.stringify(['conversation-reading', executionHostId, sessionId, conversationReading?.identity])
  const fullReadFailure = Boolean(conversationReading && !hasReadContent && readingIssues.length)
  const awaitingFirstFrame = !hasReadContent && !emptyReadFailed && !earlierReadPending && initialReadPending
  const initialReading = awaitingFirstFrame && !fullReadFailure
  const initialReadingInFeed = initialReading && (!moteConversation || !moteMainService)
  const emptyReadStatus = fullReadFailure ? <ConversationReadFailure scope={readingServiceScope} issues={readingIssues}
    hasContent={false} visible={readingEnabled} /> : !hasReadContent && !earlierReadPending && (initialReadPending || emptyReadFailed) ? (
    <FullPageLoadingSurface className="activity-feed__empty-reading" scope="region"
      phase={emptyReadFailed ? 'failed' : 'loading'} eyebrow="Conversation reading"
      title={emptyReadFailed ? 'Reading interrupted' : 'Reading conversation…'} detail="">
      {!emptyReadFailed ? <ConversationLoadingFlow visible={readingActive} /> : null}
      <div className="activity-feed__reading-caption">
        <strong>{emptyReadFailed ? 'Reading interrupted' : 'Reading conversation…'}</strong>
        {emptyReadFailed ? <span>Retry the source above to continue reading.</span> : null}
      </div>
    </FullPageLoadingSurface>
  ) : null
  // Reading navigation belongs to the message flow; the ruler keeps temporal facts only.
  const readingEntry = conversationReading && (readingWindow.hasMore || readingWindow.capturedHasMore || readingWindow.automaticReadError || readingWindow.hasNewer ||
    conversationReading.opened && conversationReading.onClose || readingAction || conversationReading.nativeSourceFacts?.nativeConfirmation) ? (
    <div ref={earlierRef} className="activity-feed__reading" data-conversation-reading={readingWindow.historical ? 'earlier' : 'current'}>
      <div className="activity-feed__reading-entry">
        <ConversationDirectionActions progress={directionProgress} hasEarlier={Boolean(readingWindow.hasMore || readingWindow.capturedHasMore || readingWindow.automaticReadError)}
          hasNewer={readingWindow.hasNewer} disabled={readingWindow.loading && !readingWindow.coverageLoading || !conversationReading.enabled}
          pending={earlierReadPending} error={readingWindow.automaticReadError?.message ?? null}
          earlier={readingWindow.automaticReadError ? readingWindow.retry : readEarlierRecords} newer={readNewerRecords} />
        {conversationReading.nativeSourceFacts?.nativeConfirmation ? <>
          <span className="activity-feed__reading-status">{readingWindow.previousSource ? 'Previous native source' : 'Current native source'}</span>
          <button type="button" className="activity-feed__reading-action" disabled={!conversationReading.enabled}
            onClick={() => { readAhead.cancel(); readingWindow.showCurrentSource() }}>Current source</button>
          <button type="button" className="activity-feed__reading-action" disabled={!conversationReading.enabled}
            onClick={() => { readAhead.cancel(); readingWindow.showPreviousSource() }}>Previous source</button>
        </> : null}
        {conversationReading.opened && conversationReading.onClose ? <button ref={returnRef} type="button"
          className="activity-feed__reading-action" aria-label={`Return to ${conversationReading.returnLabel ?? 'Activity'}`}
          onClick={conversationReading.onClose}><ThemeNavigationBackIcon size={12} aria-hidden="true" />Return</button> : null}
        {!moteConversation || moteMainService ? readingAction : null}
      </div>
    </div>
  ) : null
  const originalReadNotice = <>
    {readingNotice}
    {conversationReading ? (!fullReadFailure || moteConversation) && readingIssues.length > 0 ? <ConversationReadFailure
      scope={readingServiceScope} issues={readingIssues} visible={readingEnabled} /> : null : readingWindow.error ? <div role="status" className="activity-feed__read-notice"><span>{readingWindow.error}</span>
      <Button type="button" disabled={readingWindow.loading} onClick={readingWindow.retry}>{readingWindow.retryLabel}</Button></div> : null}
  </>
  const readNotice = moteMainService ? null : originalReadNotice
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
  const needsReturnToLatest = showJump && (!atLoadedTail || readingWindow.currentOutside) || readingWindow.historical || readingWindow.held || Boolean(readingWindow.error)
  const currentActionLabel = readingWindow.error ? '读取当前记录' : '滚动到最新'
  const latestControl = needsReturnToLatest ? (
    <div className="activity-feed__latest-layer" data-conversation-current-entry>

      <ConversationLatestButton className="activity-feed__jump" label={currentActionLabel} disabled={!readingEnabled}
        title={readingWindow.held ? '原阅读位置和选区已保留，取消选择或移开当前阅读位置后可滚动到最新' : currentActionLabel}
        onClick={returnToLatest} />
    </div>
  ) : null

  const renderReadingHeader = (tools: ReactNode, rulerContent?: ReactNode): JSX.Element => {
    const moteInitialReading = moteConversation && awaitingFirstFrame
    const header = <div key="reading-header" className="activity-feed__reading-header" data-has-ruler={rulerContent ? 'true' : undefined}
      data-initial-reading={initialReading && !moteConversation || undefined}>
      {moteMainService ? originalReadNotice : null}
      {rulerContent ?? (moteInitialReading ? null : emptyReadStatus)}
      {readingEntry}
      {!rulerContent ? <div className="reading-find__floating-trigger">{tools}</div> : null}
    </div>
    return moteConversation ? <>{readingAction && !moteMainService ? <div className="activity-feed__session-actions" aria-label="原 Agent 会话操作" data-original-session-actions><span>原 Agent 会话</span>{readingAction}</div> : null}{moteInitialReading && !moteMainService ? <div className="activity-feed__reading-header" data-mote-initial-reading data-initial-reading={initialReading || undefined}>{emptyReadStatus}</div> : null}<details className="mote-conversation__reading-tools"><summary>{moteMainService ? '详情与原会话' : '阅读与来源'}</summary>{header}</details></> : header
  }

  const renderSurface = (content: (findTrigger: ReactNode) => JSX.Element): JSX.Element => {
    return <ReadingFind className="activity-feed-frame"
    active={readingEnabled} source={JSON.stringify([executionHostId, sessionId, conversationReading?.identity])}
    label="loaded conversation" bodySelector=".log-turn__body, .log-row__prose, .conversation-tool-trace__payload, .wf-native-process__body, .log-diff__body" scrollSelector=".activity-feed"
    onOpen={() => {
      followRef.current = { ...followRef.current, following: false }
      if (feedEl) anchorRef.current = captureReadingAnchor(feedEl)
    }}>
    {findTrigger => <>{content(findTrigger)}{latestControl}</>}
  </ReadingFind>
  }

  // Native reading and the original Mote dialogue/dispatches are independent
  // sources. Keep both inside this same feed, including before a native window
  // has been accepted; a missing native cut must not remove healthy work rows.
  const renderMoteBody = (renderCurrent: ComponentProps<typeof MoteActivityConversation>['renderCurrent'], unlocated = false) => !moteConversation && unlocated ? renderCurrent([]) : (
    <div ref={logRef}>
      <MoteActivityConversation sessionId={sessionId} executionHostId={executionHostId} enabled={moteConversation} visible={readingEnabled && documentVisible}
        records={conversationRecords} {...(describeSpeaker ? { describeSpeaker } : {})} sourceRevision={JSON.stringify([activitySemantic, originalConversationRecords.filter(record => record.source.kind === 'captured').at(-1)?.id])}
        geometry={{ viewport: () => feedEl, content: () => logRef.current, following: () => false, pinToBottom: () => pinToBottom() !== null,
          captureAnchor: () => { if (feedEl) anchorRef.current = captureReadingAnchor(feedEl) },
          restoreAnchor: () => { if (feedEl && anchorRef.current) { restoreReadingPosition(feedEl, anchorRef.current); markProgrammaticReadingScroll(feedEl) } } }}
        renderCurrent={unlocated ? insertions => <>
          {renderCurrent([])}
          {insertions.length ? <section aria-label="未定位的原工作事件">
            <p className="mote-conversation__muted">主对话记录的切点尚未读到；以下工作事件保留其原来源。</p>
            {insertions.map(insertion => <div key={insertion.key}>{insertion.content}</div>)}
          </section> : null}
        </> : renderCurrent} />
    </div>
  )

  if (compactUnavailable && fullReadFailure) {
    return <div className="activity-feed--compact-unavailable">{emptyReadStatus}</div>
  }

  if (capability === 'unavailable' && !hasUserMessages && !hasItems && !hasNativeRecords) {
    return renderSurface(findTrigger => (
      <div className="activity-feed" data-workbench-reading-scroll data-initial-reading={initialReadingInFeed || undefined} onKeyDown={handleReadingKey} data-mote-conversation={moteConversation ? 'true' : undefined} ref={setFeedEl}
        onWheel={handleReadingWheel}>
        {readNotice}
        <ConversationCoverage coverage={conversationCoverage} onLocate={revealLoadedRecord} />
        {fileReferenceNotice}
        {renderReadingHeader(findTrigger)}
        {renderMoteBody(() => !emptyReadStatus ? <div className="activity-feed__empty">
          This executor does not provide structured activity. Terminal remains available.
        </div> : null, true)}
      </div>
    ))
  }
  if (!hasItems && !hasUserMessages && !hasNativeRecords && showEmptyState(displayState, items)) {
    return renderSurface(findTrigger => (
      <div className="activity-feed" data-workbench-reading-scroll data-initial-reading={initialReadingInFeed || undefined} onKeyDown={handleReadingKey} data-mote-conversation={moteConversation ? 'true' : undefined} ref={setFeedEl}
        onWheel={handleReadingWheel}>
        {readNotice}
        <ConversationCoverage coverage={conversationCoverage} onLocate={revealLoadedRecord} />
        {fileReferenceNotice}
        {renderReadingHeader(findTrigger)}
        {renderMoteBody(() => !emptyReadStatus && (!readPending || hasAcceptedFrame) && !readingWindow.error ? <div className="activity-feed__empty">
          No structured activity yet. Terminal remains available.
        </div> : null, true)}
      </div>
    ))
  }
  // 正在想、但首行还没落地：显示"在进行"而不是空状态。一个正在工作的东西显示成空，
  // 比慢更糟——用户会以为自己没发出去，然后再发一遍。
  if (!hasUserMessages && !hasItems && !hasNativeRecords) {
    return renderSurface(findTrigger => (
      <div className="activity-feed" data-workbench-reading-scroll data-initial-reading={initialReadingInFeed || undefined} onKeyDown={handleReadingKey} data-mote-conversation={moteConversation ? 'true' : undefined} ref={setFeedEl}
        onWheel={handleReadingWheel}>
        {readNotice}
        <ConversationCoverage coverage={conversationCoverage} onLocate={revealLoadedRecord} />
        {fileReferenceNotice}
        {renderReadingHeader(findTrigger)}
        {renderMoteBody(() => !emptyReadStatus ? <WorkingIndicator active={activitySemantic === 'active'} /> : null, true)}
      </div>
    ))
  }

  const placedByRecord = new Map(placed.flatMap(segment => segment.entry.kind === 'item' && segment.entry.record ? [[segment.entry.record.id, segment] as const] : []))
  const registerSegment = (key: string) => (el: HTMLDivElement | null): void => {
    if (el) {
      el.dataset.segmentKey = key
      segmentEls.current.set(key, el)
    } else {
      segmentEls.current.delete(key)
    }
  }

  const renderPlaced = ({ entry, key }: PlacedSegment, disclosure?: ConversationProcessProps['disclosure'], capturedPresentation?: CapturedMessagePresentation): JSX.Element => {
  // Identity is resolved once here; the shared message only renders that verdict.
  const speaker = entry.record.speaker ?? speakerOf(entry.item)
  const described = speaker ? describeSpeaker?.(speaker) : undefined
  return (
    // One wrapper per segment carries the scroll target, the observer key, and the selection
    // marker, so the three log registers below stay unaware of the ruler wiring.
    <div
      key={key}
      className="activity-log__segment"
      {...(entry.kind === 'item' && entry.record?.role === 'process' ? { 'data-conversation-process-source-key': conversationMessageSourceKey(sessionId, entry.record.source), 'data-message-source-key': conversationMessageSourceKey(sessionId, entry.record.source) } : {})}
      ref={registerSegment(key)}
    >
      {entry.record?.role !== 'process' && entry.record?.role !== 'interaction' && speaker ? (
        <CapturedConversationMessage
          active={readingEnabled}
          item={entry.item}
          {...capturedPresentation}
          {...(entry.record ? { record: entry.record } : {})}
          messageActions={<>{entry.record && conversationItemRef(entry.record) && renderRecordActions?.(conversationItemRef(entry.record)!, readingEnabled, executionHostId)}{entry.item.kind === 'assistant_message' && entry.item.agentSessionId === sessionId &&
            !entry.item.authorAgentSessionId && entry.item.authorHuman !== true && entry.item.authorExternal === undefined && entry.item.source !== 'user'
            ? renderMessageActions?.({ kind: 'captured', agentSessionId: sessionId, recordId: entry.item.id }) : null}</>}
          conversationSessionId={sessionId}
          {...(executionHostId ? { executionHostId } : {})}
          {...(entry.item.kind === 'user_message' ? { publicContent: entry.item.publicContent ?? 'unknown' } : {})}
          {...(entry.item.kind === 'user_message' || speaker.role === 'system' || entry.item.sourceDevice || entry.item.sourceChannel ? { inputSource: { kind: 'captured' as const, submissionId: entry.item.id, ...(entry.item.sourceChannel ? { channel: entry.item.sourceChannel } : {}), ...(entry.item.sourceDevice ? { device: entry.item.sourceDevice } : {}) } } : {})}
          located={locatedMessageKey === conversationMessageSourceKey(sessionId, { kind: 'captured', recordId: entry.item.id })}
          locatedSourceKey={locatedMessageKey}
          {...(describeSpeaker ? { describeSpeaker } : {})}
          {...(speaker.role === 'system' ? { recordTitle: entry.item.title } : {})}
          origin={origin}
          speaker={speaker}
          workspaceRoot={workspaceRoot}
          homeDir={homeDir}
          {...(described ?? {})}
          {...(openWorkspaceFile ? { openWorkspaceFile } : {})}
          {...(readPastedImage ? { readPastedImage: readEntryImage } : {})}
          {...(openHttpLink ? { openHttpLink } : {})}
          {...(onContinue ? { onContinue: () => onContinue(buildContinuationPrompt(unifiedItems, entry.item)) } : {})}
          {...(onSelectAnnotation ? { onSelectAnnotation } : {})}
        />
      ) : (
        <CapturedProcessRecord record={entry.record} origin={origin} workspaceRoot={workspaceRoot}
          located={locatedMessageKey === conversationMessageSourceKey(sessionId, entry.record.source)}
          {...(disclosure ? { disclosure } : {})} />
      )}
    </div>
  )
  }

  return renderSurface(findTrigger => (
    <div className="activity-feed" data-workbench-reading-scroll data-initial-reading={initialReadingInFeed || undefined} onKeyDown={handleReadingKey} data-mote-conversation={moteConversation ? 'true' : undefined} ref={setFeedEl}
        onWheel={handleReadingWheel}>
      {readNotice}
      {fileReferenceNotice}
      {capability === 'unavailable' ? (
        <div className="activity-feed__empty" role="status">
          This executor does not provide structured activity. Terminal remains available.
        </div>
      ) : null}
      {renderReadingHeader(<>{collapseTraces}{findTrigger}{renderReadingTools?.(readingEnabled, revealLoadedRecord)}</>, rulerRecords.length > 0 ? <ConversationReadingRuler
        feedEl={feedEl} sessionId={sessionId} readingEnabled={readingEnabled} rulerRecords={rulerRecords} placed={placed}
        visibleShells={visibleShells} rulerWindow={rulerWindow} onWindow={setRulerWindow} selectedRecordId={selectedRecordId}
        selectRulerRecord={selectRulerRecord} hasMore={conversationReading ? readingWindow.hasMore : undefined}
        pending={readPending && !earlierReadPending} activity={activity.segments} describeSpeaker={describeSpeaker}
        tools={<>{collapseTraces}{findTrigger}{renderReadingTools?.(readingEnabled, revealLoadedRecord)}</>} /> : undefined)}
      {renderMoteBody(moteInsertions => (
      <ConversationView detailsOnlyMetadata sourceLabelsInDetails showInputSource={false} coverageSummary="阅读范围与来源"
        readingGeometry={{ viewport: () => feedEl, content: () => logRef.current,
          following: () => !readingWindow.historical && followRef.current.following, pinToBottom: () => pinToBottom() !== null,
          captureAnchor: () => { if (feedEl) anchorRef.current = captureReadingAnchor(feedEl) },
          restoreAnchor: () => { if (feedEl && anchorRef.current) { restoreReadingPosition(feedEl, anchorRef.current); markProgrammaticReadingScroll(feedEl) } },
          onLayout: syncTailAfterLayout }}
        presentation={{ controller: presentation, pending: readingWindow.held, onRelease: readingWindow.showLatestAutomatically,
          watchSelection: readingWindow.newerOutside && !readingWindow.historical && followRef.current.following,
          intent: readingWindow.presentationIntent }}
        page={nativeHistoryPage}
        readActivity={readingWindow.readActivity}
        readProcessDetail={readingWindow.readProcessDetail}
        records={conversationRecords}
        originalRecords={originalConversationRecords}
        coverage={conversationCoverage}
        onLocateRecord={revealLoadedRecord}
        renderCapturedRecord={(record, disclosure, capturedPresentation) => {
          const segment = placedByRecord.get(record.id) ?? (record.original.kind === 'captured' ? { entry: { kind: 'item' as const, item: record.original.item, record }, key: JSON.stringify(['item', record.rawId]), from: 0, to: 0 } : undefined)
          return segment ? renderPlaced(record.original.kind === 'captured' ? { ...segment, entry: { kind: 'item', item: record.original.item, record } } : segment, disclosure, capturedPresentation) : null
        }}
        insertions={[...moteInsertions, { key: 'native-reading-tail', role: 'anchor', ...(nativeTailBeforeRecordId ? { beforeRecordId: nativeTailBeforeRecordId } : {}), content: <div ref={nativeTailRef} data-conversation-native-tail aria-hidden="true" /> }]}
        traceDisclosure={traceDisclosure}
        questionAnswerContext={questionAnswerContext}
        {...(historyBoundary ? {
          recordBoundary: { ...historyBoundary, content: <div className="activity-feed__history-divider" role="separator">
            以上是历史消息（{boundaryTime === undefined ? '时间未记录' : new Date(boundaryTime).toLocaleString()}）
          </div> }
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
        active={readingEnabled}
        {...(renderRecordActions ? { renderRecordActions } : {})}
        {...(renderMessageActions ? { renderMessageActions } : {})}
        renderProcess={props => <ConversationProcessObservation process={props} scope={processScope}
          selected={pinnedProcess} onSelect={setPinnedProcess} onLocate={revealLoadedRecord} active={readingEnabled && documentVisible} />}
        sessionId={sessionId}
        {...(executionHostId ? { executionHostId } : {})}
        locatedMessageKey={locatedMessageKey}
        {...(onContinue ? { onContinue } : {})}
        workspaceRoot={workspaceRoot}
        homeDir={homeDir}
        {...(describeSpeaker ? { describeSpeaker } : {})}
        {...(openWorkspaceFile ? { openWorkspaceFile } : {})}
        {...(readPastedImage ? { readPastedImage } : {})}
        {...(readHistoryResource ? { readHistoryResource } : {})}
        {...(openHttpLink ? { openHttpLink } : {})}
        {...(onSelectAnnotation ? { onSelectAnnotation } : {})}
      />
        ))}
      {/* The working signal is part of the readable extent: following pins to the tail
          marker, so the indicator sits above it and stays visible at the bottom. */}
      {!readingWindow.historical && showWorkingIndicator(displayState, items) ? <WorkingIndicator active={activitySemantic === 'active'} /> : null}
      <div ref={readingTailRef} data-conversation-reading-tail aria-hidden="true" />
      <div ref={readingSpaceRef} data-conversation-reading-space aria-hidden="true" />
    </div>
  ))
}
