import { Button } from '@agentmux/client-ui/components/Button'
import { LocalRetainedInputDetails } from './LocalRetainedInputs'
import { SessionRecordDetails } from './SessionRecordDetails'
import { MoteWorkfaceContext } from '../lib/mote-workface'
import { useMoteDialogueView } from '../lib/mote-dialogue-view'
import { MoteInputReceipt } from './MoteInputReceipt'
import { moteInputSource } from '../lib/mote-input-source'
import { AgentToolExecutionNotice } from './AgentToolExecutionNotice'
import { usePendingDeliveryLayout, type PendingDeliveryLayout } from '../lib/pending-delivery-layout'
import { mintObjectId } from '@agentmux/core/object-id'
import { ConversationLandmarkList, renderConversationLandmarkAction } from './ConversationLandmarks'
import { questionReplyKey } from '@agentmux/client-ui/conversation-question-reply'
import { hasLocalNativeWarning, localNativeWarningScope, useObservedAppStore, useObservedConsumerCommit } from '../lib/use-observed-app-store'
import { useSessionLinkOpening } from '../lib/session-link-opening'
import { useConversationReactions } from '../lib/conversation-reactions'
import type { ConversationAnnotationSelection } from '@agentmux/client-ui/conversation-annotation'
import { ConversationMessageAvatar } from './ConversationMessageAvatar'
import { SemanticIcon, semanticIconComponent } from '@agentmux/client-ui/icons'
import { cloneElement, memo, useContext, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode, type ComponentProps, type RefObject } from 'react'
import { agentRegionNameReference, useAppStore, currentCoreSpatialGraph } from '../store'
import { sameAgentControl } from '../lib/agent-menu-target'
import type { AgentDerivedAction } from '@agentmux/core/agent-derived-actions'
import { sessionNameMetadataFor } from '../lib/session-name-metadata'
import { useShallow } from 'zustand/react/shallow'
import { createFirstPromptSelector, createSessionViewModeSelector, createSessionWorkfaceSelector, effectiveSessionViewMode, selectedAgentSession, sessionPresentationById, sessionPresentationSettings, sessionProviderCatalogEntry } from '../lib/session-presentation'
import type { AgentMuxRunExitReason, AgentProviderId, AgentSessionUserMessage } from '@agentmux/core'
import { TERMINAL_FONT_SIZE_DEFAULT, type AgentSessionControl } from '../../../shared/contracts'
import type { OpenHttpLinkOrigin } from '../lib/open-destination'
import { nativeSourceUnconfirmed, projectNativeSourceFacts } from '../../../shared/agent-native-source'
import { CONNECTION_UNRECOVERABLE_DETAIL, pendingAgentLaunchResourceDiagnostic } from '../lib/session-state'
import { originalFrontendRecovery } from '../lib/session-original-recovery'
import { sessionExitPresentation, sessionFrontendPresentation, sessionRecoveryClassName, sessionRecoveryState, runEndedByRuntimeRestart } from '../lib/session-recovery-banner'
import { AgentCloseAction } from './AgentCloseAction'
import { currentContinuitySupervision } from '../lib/continuity-supervision'
import { workspaceRootForPath } from '../lib/workbench-tabs'
import { withSessionFileThumbnails } from './WorkspaceImage'
import { createSessionProjectFileContextSelector, type SessionProjectFileContext } from '../lib/session-project-file-context'
import { api } from '../lib/api'
import { useConversationSelfLabel } from '@agentmux/client-ui/platform'
import { createSpeakerResolver } from '@agentmux/client-ui/conversation-speaker'
import { createConversationSpeakerFactsSelector, currentConversationSenderDetails, currentConversationSpeakerMetadata } from '../lib/conversation-sender-details'
import type { LinkClickModifiers } from '@agentmux/client-ui/components/AgentMarkdown'
import { renderScheduleCopy } from './automation/AutomationEntry'
import { AgentSessionComposer } from './AgentSessionComposer'
import { LoadedConversationProseScope } from '../lib/loaded-conversation-prose'
import { ConversationProcessSurface, ConversationProcessDockSlot } from './ConversationProcessSurface'
import type { ConversationAnnotation } from '@agentmux/client-ui/components/ConversationMessage'
import { ConversationAnnotationNote, type ConversationAnnotationNoteHandle } from './ConversationAnnotationNote'
import { formatConversationQuote } from '@agentmux/core/conversation-quote'
import { forkAnswerDraftOwner, formatForkAnswerQuote, type ConversationQuoteBack } from '../lib/conversation-side-question'
import { SessionConnectingSurface } from './SessionConnectingSurface'
import { ExecutionConnectingSurface, useLegacyExecutionRecovery } from './PendingExecutionRecovery'
import { SourceCoordinatorRequests } from './SourceCoordinatorRequests'
import { ServiceWindowNotice } from './ServiceWindowNotice'
import { ContinuitySupervisionNotice } from './ContinuitySupervisionNotice'
import { TerminalRecoveryNotice } from './TerminalRecoveryNotice'
import { SessionRecoveryActions } from './SessionRecoveryActions'
import { NativeRuntimeRepairAction } from './NativeRuntimeRepairAction'
import { unobservedRecoveryReference, rereadUnobservedSession, type RecoverySource } from '../lib/session-recovery-actions'
import { errorIdentity, presentError } from '@agentmux/client-ui/error-presentation'
import { AgentLifecycleFeedback } from './AgentLifecycleFeedback'
import { storageCapacityNotice } from '../lib/agent-lifecycle-feedback'
import { AgentInteractionCard } from '@agentmux/client-ui/components/AgentInteractionCard'
import { desktopQuestionReplyState, editConversationQuestionDraft, sendConversationQuestionReply } from '../lib/conversation-question'
import { ActivityView } from './ActivityView'
import { OpenDestinationPopover } from './OpenDestinationBar'
import { TerminalView } from './TerminalView'
import {
  canStartNewConversationBeside,
  classifyContinuityFailure,
  continuityRefreshEnabled,
  continuityRetryEnabled
} from '../lib/continuity-failure-notice'
import { sessionRegionProjectionPolicy } from '../lib/session-region-projection'
import { SessionResultReview } from './SessionResultReview'
import { SessionResultReviewContent } from './SessionResultReviewContent'
import { useFocusHistorySources } from '../lib/focus-history-sources'
import { FullPageLoadingSurface } from './FullPageLoadingSurface'
import { SessionRecap } from './SessionRecap'
import { AgentRegionHeader } from './AgentRegionHeader'
import { useAgentCurrentForkControls } from './AgentCurrentForkControls'
import { SessionTakeoverSurface } from './SessionTakeoverSurface'
import { SessionLearningSurface } from './SessionLearningSurface'
import { takeoverExecution } from '../lib/session-takeover'
import { executionHostProjection, regionExecutionHost } from '../lib/region-execution-host'
import { SessionActivityPresentation } from './SessionActivityPresentation'
import { activityCapability, observeAgentSession } from '../lib/agent-observation'
import { useWorkbenchBrowserPresentation, workbenchSessionStageHostId, type WorkbenchViewTarget, type WorkbenchPresentation } from '../lib/workbench-presentation'
import { agentDisplayName } from '../lib/workbench-tabs'
import { agentProviderLabel } from '@agentmux/client-ui/components/AgentProviderIcon'
import { moteConversationIdentity, useMoteConversationOwner, type MoteConversationOwner } from '../lib/mote-conversation-identity'
import { agentContinuityPresentation, currentRunRecoveryOperation, currentUnconfirmedResumeOperation } from '../lib/continuity-presentation'
import { type ConversationItemRef } from '@agentmux/core/conversation'
import { sameWorkbenchProjectionSelection } from '../lib/workbench-projection'
import { conversationMessageSourceKey } from '@agentmux/client-ui/conversation-message-location'
import type { ConversationRevealRequest, MailboxMessageNavigationResult } from '../lib/mailbox-message-navigation'

const ThemeActionRefreshIcon = semanticIconComponent('action.refresh')
const ThemeActionResumeSessionIcon = semanticIconComponent('action.resume-session')
const ThemeActionRestartTerminalIcon = semanticIconComponent('action.restart-terminal')
const ThemeStatusLoadingIcon = semanticIconComponent('status.loading')
const ThemeStatusWarningIcon = semanticIconComponent('status.warning')
const ThemeStatusHostUnavailableIcon = semanticIconComponent('status.host-unavailable')
const ThemeActionStopIcon = semanticIconComponent('action.stop')


const NO_PRESENTATIONS: readonly WorkbenchViewTarget[] = []
const COMPOSER_PROCESS_DOCK = <ConversationProcessDockSlot />
const PaneAgentComposer = memo(AgentSessionComposer)

// The primary editor stays under the same process provider and input slot as
// Core confirms the original Session. The connecting slot has no layout box.
function PrimarySessionSurface({ surfaceRef, mode, composer, children }: {
  surfaceRef: RefObject<HTMLElement | null>
  mode: 'unconfirmed' | 'connecting' | 'terminal' | 'activity'
  composer?: ReactNode
  children: ReactNode
}) {
  const inputMode = mode === 'terminal' || mode === 'activity' ? mode : undefined
  return <LoadedConversationProseScope terminal={mode === 'terminal'}><ConversationProcessSurface><section ref={surfaceRef} className="agent-surface" data-agent-surface-mode={mode}>
    {children}
    {composer ? <div className={inputMode ? 'agent-input-stack' : 'agent-input-stack--connecting'} data-input-surface={inputMode}
      aria-label={inputMode === 'terminal' ? 'Agent input channel' : undefined}>{composer}</div> : null}
  </section></ConversationProcessSurface></LoadedConversationProseScope>
}

// Stable callbacks must not share the render context that owns a full Session.
const readPastedImage = (path: string) => api.ui.readPastedImage(path)

function createOpenTerminal(sessionId: string, regionId: OpenHttpLinkOrigin['regionId'], hideHistory: (open: boolean) => void, selectRegion: () => void) {
  return () => {
    hideHistory(false)
    // Navigation belongs to this presentation. The Store owns terminal view and caret handoff.
    selectRegion()
    useAppStore.getState().openSessionTerminal(sessionId, regionId)
  }
}

function createComposerResultReview(sessionId: string, origin: OpenHttpLinkOrigin) {
  return (onNavigate: () => void) => <SessionResultReviewContent showStatus={false} sessionId={sessionId} origin={origin} onNavigate={onNavigate} />
}

function ProjectedAgentComposer({ target, origin, reveal, ...props }: ComponentProps<typeof AgentSessionComposer> & {
  target: WorkbenchViewTarget
  origin: OpenHttpLinkOrigin
  reveal: (message: AgentSessionUserMessage, reference: ConversationItemRef | null, target: WorkbenchViewTarget) => Promise<MailboxMessageNavigationResult>
}) {
  const { displayWorkspaceId, groupId, tabId } = target.reference!
  const mailboxOrigin = useMemo(() => ({ ...origin, workspaceId: displayWorkspaceId, tabGroupId: groupId, tabId }),
    [origin.regionId, origin.sessionId, displayWorkspaceId, groupId, tabId])
  const onRevealMessage = useCallback((message: AgentSessionUserMessage, reference: ConversationItemRef | null) => reveal(message, reference, target), [reveal, target])
  return <PaneAgentComposer {...props} mailboxOrigin={mailboxOrigin} onRevealMessage={onRevealMessage} />
}

function createPaneSelection(regionId: OpenHttpLinkOrigin['regionId'], onSelectRegion: WorkbenchPresentation['onSelectRegion'],
  survey: WorkbenchPresentation['survey'], surface: WorkbenchPresentation['surface'],
  workspaceId: string, tabId: OpenHttpLinkOrigin['tabId'], tabGroupId: OpenHttpLinkOrigin['tabGroupId']): () => void {
  return () => {
    if (!regionId) return
    // Navigation belongs to this captured presentation, not the Session's home.
    if (onSelectRegion) onSelectRegion(regionId)
    else if (tabId && !survey && (!surface || surface === 'space')) {
      useAppStore.getState().focusRegion(workspaceId, tabId, regionId, 'pointer', tabGroupId)
    }
  }
}

function createAnnotationSelection(note: RefObject<ConversationAnnotationNoteHandle | null>, sessionId: string) {
  return (selection: ConversationAnnotationSelection) => { note.current?.select(selection, sessionId) }
}

type ReadingSpeakers = { source: string; readers: Map<string, readonly string[]> }

function createReadingSpeakersReporter(activitySourceKey: string, currentSourceKey: RefObject<string>,
  setReadingSpeakers: (update: (state: ReadingSpeakers) => ReadingSpeakers) => void) {
  return (owner: string, ids: readonly string[] | null) => {
    if (currentSourceKey.current !== activitySourceKey) return
    setReadingSpeakers(previous => {
      const readers = previous.source === activitySourceKey ? previous.readers : new Map<string, readonly string[]>()
      const current = readers.get(owner)
      if (ids === null ? !current : current?.length === ids.length && current.every((id, index) => id === ids[index])) return previous
      const next = new Map(readers)
      if (ids === null) next.delete(owner)
      else next.set(owner, ids)
      return { source: activitySourceKey, readers: next }
    })
  }
}

function createHistoryClose(resources: {
  surface: RefObject<HTMLElement | null>; returnFocus: RefObject<HTMLButtonElement | null>;
  returnContext: RefObject<string>; visible: RefObject<boolean>; historyOpen: RefObject<boolean>;
  context: string; setOpen(open: boolean): void; selectRegion(): void
}): () => void {
  return () => {
    const document = resources.surface.current?.ownerDocument ?? globalThis.document
    const reader = resources.surface.current?.querySelector('.activity-feed')
    const target = resources.returnFocus.current
    const closingFocus = document.activeElement
    resources.setOpen(false)
    resources.selectRegion()
    document.defaultView?.requestAnimationFrame(() => {
      if (resources.returnContext.current !== resources.context || !resources.visible.current || resources.historyOpen.current ||
        !resources.surface.current?.isConnected || !target?.isConnected || target.disabled) return
      const active = document.activeElement
      if (active && active !== document.body && (active !== closingFocus || !reader?.contains(active))) return
      target.focus()
    })
  }
}

function createObservationRefreshBinding(refreshRef: RefObject<(() => Promise<void>) | null>, setMounted: (mounted: boolean) => void) {
  return (refresh: (() => Promise<void>) | null) => {
    refreshRef.current = refresh
    setMounted(refresh !== null)
  }
}

function navigationCleanup(navigation: RefObject<{ cancel: (() => void) | null }>) {
  return () => { navigation.current.cancel?.() }
}

// Mailbox and Focus retain these callbacks across Session revisions. Keep the
// pending navigation scoped to the original Run and its presentation targets.
function useConversationReveal({ sessionId, activitySourceKey, agentControl, agentProviderId, pendingAgentRestore,
  regionId, presentations, surfaceRef, visibleRef, historyOpenRef, setHistoryOpen }: {
  sessionId: string
  activitySourceKey: string
  agentControl: AgentSessionControl | undefined
  agentProviderId: AgentProviderId | undefined
  pendingAgentRestore: boolean
  regionId: OpenHttpLinkOrigin['regionId']
  presentations: readonly WorkbenchViewTarget[]
  surfaceRef: RefObject<HTMLElement | null>
  visibleRef: RefObject<boolean>
  historyOpenRef: RefObject<boolean>
  setHistoryOpen: (open: boolean) => void
}) {
  const currentSourceKey = useRef(activitySourceKey)
  currentSourceKey.current = activitySourceKey
  const currentPresentations = useRef(presentations)
  currentPresentations.current = presentations
  const navigation = useRef({ generation: 0, cancel: null as (() => void) | null, isCurrent: null as (() => boolean) | null })
  const [revealRequest, setRevealRequest] = useState<(ConversationRevealRequest & { displayId: string | null }) | null>(null)
  useEffect(() => navigationCleanup(navigation), [activitySourceKey])
  useEffect(() => {
    if (navigation.current.isCurrent && !navigation.current.isCurrent()) navigation.current.cancel?.()
  })
  const revealConversationItem = useCallback((itemRef: ConversationItemRef, presentation?: WorkbenchViewTarget, mailboxInputId?: string, isIntentCurrent?: () => boolean, routeHostId = itemRef.hostId): Promise<MailboxMessageNavigationResult> => {
    navigation.current.cancel?.()
    const generation = ++navigation.current.generation
    const control = agentControl
    const sourceKey = conversationMessageSourceKey(control?.agentSessionId, itemRef.source)
    const unavailable = (detail: string): MailboxMessageNavigationResult => ({ kind: 'unavailable', message: `${detail} 原文仍可阅读和复制。` })
    if (!control || routeHostId !== control.hostId || itemRef.agentSessionId !== control.agentSessionId || !sourceKey) return Promise.resolve(unavailable('记录关系未确认，无法定位。'))
    if (pendingAgentRestore) return Promise.resolve(unavailable('当前对话位置尚不可用，Session 已保留。'))
    if (itemRef.source.kind === 'native' && agentProviderId !== itemRef.source.providerId) {
      return Promise.resolve(unavailable('原生来源已变化，当前阅读窗口保留；请刷新来源后再定位。'))
    }
    const displayId = presentation && regionId ? workbenchSessionStageHostId(presentation, regionId) : null
    if (presentation && !displayId) return Promise.resolve(unavailable('当前显示宿主关系未确认，无法定位。'))
    const initialMode = effectiveSessionViewMode(useAppStore.getState(), sessionId)
    const readController = new AbortController()
    let switched = false
    const current = () => {
      if (readController.signal.aborted || isIntentCurrent && !isIntentCurrent()) return false
      const live = sessionPresentationById(useAppStore.getState().sessions).get(sessionId)
      if (live?.kind !== 'agent' || JSON.stringify([live.control.hostId, live.id, live.control.run.runId]) !== activitySourceKey) return false
      if (itemRef.source.kind === 'native' && live.providerId !== itemRef.source.providerId) {
        finish(unavailable('原生来源已变化，当前阅读窗口保留；请刷新来源后再定位。'))
        return false
      }
      const displayVisible = displayId ? currentPresentations.current.some(target => regionId &&
        workbenchSessionStageHostId(target, regionId) === displayId && target.visible !== false) : visibleRef.current
      if (generation !== navigation.current.generation || currentSourceKey.current !== activitySourceKey ||
        !displayVisible || historyOpenRef.current || effectiveSessionViewMode(useAppStore.getState(), sessionId) !== (switched ? 'activity' : initialMode)) return false
      if (live.processState !== 'running') {
        finish(unavailable('当前对话位置尚不可用，Session 已保留。'))
        return false
      }
      if (!useAppStore.getState().config?.appearance.terminalTheme) {
        finish(unavailable('当前对话界面尚未就绪，无法确认位置。'))
        return false
      }
      return true
    }
    let resolveResult: (result: MailboxMessageNavigationResult) => void = () => {}
    const result = new Promise<MailboxMessageNavigationResult>(resolve => { resolveResult = resolve })
    let finished = false
    const finish = (outcome: MailboxMessageNavigationResult) => {
      if (finished) return
      finished = true
      readController.abort()
      for (const event of ['pointerdown', 'keydown', 'wheel', 'touchmove', 'focusin']) document.removeEventListener(event, changedIntent, true)
      if (navigation.current.cancel === cancel) { navigation.current.cancel = null; navigation.current.isCurrent = null }
      setRevealRequest(previous => previous?.generation === generation ? null : previous)
      resolveResult(outcome)
    }
    const changedIntent = (event: Event) => {
      // The one focus handoff belongs to this reveal; any other later user intent cancels it.
      const destination = displayId ? document.getElementById(displayId) : surfaceRef.current
      if (event.type === 'focusin' && event.target instanceof HTMLElement && event.target.dataset.messageSourceKey === sourceKey &&
        destination?.contains(event.target) && event.target.closest('.activity-feed')) return
      ++navigation.current.generation
      finish({ kind: 'cancelled' })
    }
    const cancel = () => { ++navigation.current.generation; finish({ kind: 'cancelled' }) }
    navigation.current.cancel = cancel
    navigation.current.isCurrent = current
    for (const event of ['pointerdown', 'keydown', 'wheel', 'touchmove', 'focusin']) document.addEventListener(event, changedIntent, true)
    // The exact target owns this explicit demand even while Terminal remains
    // visible. The independent current input summary is never a navigation gate.
    setRevealRequest({ generation, record: itemRef, signal: readController.signal, sourceKey, displayId,
      ...(mailboxInputId ? { inputId: mailboxInputId } : {}), isCurrent: current,
      present: () => {
        if (!current()) return false
        switched = true
        setHistoryOpen(false)
        useAppStore.getState().setViewMode(sessionId, 'activity', { focus: false })
        return true
      },
      complete: (located, error) => {
        if (!current()) { finish({ kind: 'cancelled' }); return }
        finish(located ? { kind: 'located' } : unavailable(error ?? '准确记录尚未呈现在对话中，无法确认位置。'))
      } })
    return result
  }, [activitySourceKey, sessionId, agentControl, agentProviderId, pendingAgentRestore, regionId])
  // Mailbox keeps its original user-input identity contract; Focus may reveal genuine replies.
  const revealMailboxMessage = useCallback((message: AgentSessionUserMessage, reference: ConversationItemRef | null, presentation?: WorkbenchViewTarget) => {
    if (!agentControl || !reference) return Promise.resolve<MailboxMessageNavigationResult>({ kind: 'unavailable', message: 'Original record reference is unconfirmed. Recorded text remains readable.' })
    return revealConversationItem(reference, presentation, message.id, undefined, agentControl.hostId)
  }, [agentControl, revealConversationItem])
  return { currentSourceKey, revealRequest, revealConversationItem, revealMailboxMessage }
}

function observationCleanup(active: RefObject<boolean>) {
  return () => { active.current = false }
}

function createProjectFileOpener(selectFileContext: ReturnType<typeof createSessionProjectFileContextSelector>,
  fileContext: SessionProjectFileContext,
  activateFile: ReturnType<typeof useSessionLinkOpening>['activateFile'], setFileLinkIssue: (issue: string) => void) {
  const open = (path: string, location?: { line: number; column?: number }, event?: LinkClickModifiers) => {
    // Freeze the rendered scope and exact display occurrence. Never resolve again from focus.
    if (selectFileContext(useAppStore.getState()) !== fileContext || fileContext.kind === 'unconfirmed') {
      setFileLinkIssue('The rendered file context changed before this click could be confirmed.')
      return
    }
    activateFile(path, location, event)
  }
  return withSessionFileThumbnails(open, fileContext)
}

function createHistoryResourceReader(hostId: string | undefined, agentSessionId: string) {
  return hostId === undefined ? undefined
    : (input: Parameters<typeof api.sessions.historyResource>[1]) => api.sessions.historyResource({ hostId, agentSessionId }, input)
}

function createPaneSpeakerDetailsReader(id: string) {
  return () => {
    const current = useAppStore.getState()
    return currentConversationSenderDetails(id, {
      sessions: current.sessions, workspaces: current.config?.workspaces ?? [],
      agentNames: current.agentNames, timelines: current.timelines, demands: current.demands
    })
  }
}

function createPaneSpeakerResolver(currentSession: NonNullable<Parameters<typeof createSpeakerResolver>[0]>['currentSession'],
  moteOwner: MoteConversationOwner | null, isMoteDialogue: boolean, mainSources: ReadonlySet<string>, speakerIds: readonly string[], selfLabel: string) {
  const knownSpeakers = new Set(speakerIds)
  const metadata = new Map<string, NonNullable<ReturnType<typeof currentConversationSpeakerMetadata>>>()
  const original = createSpeakerResolver({
    selfLabel,
    lookupAgent: (id) => {
      const state = useAppStore.getState()
      const sender = metadata.get(id) ?? currentConversationSpeakerMetadata(id, {
        sessions: state.sessions, workspaces: state.config?.workspaces ?? [],
        agentNames: state.agentNames, timelines: state.timelines
      })
      if (sender && knownSpeakers.has(id)) metadata.set(id, sender)
      return sender ? {
        label: sender.label,
        providerId: sender.providerId,
        ...(sender.project ? { project: sender.project } : {}),
        readDetails: createPaneSpeakerDetailsReader(id)
      } : state.agentNames[id] ? { label: state.agentNames[id] } : undefined
    },
    ...(currentSession ? { currentSession } : {})
  })
  return (speaker: Parameters<typeof original>[0], avatarSize?: number) => {
    const described = original(speaker)
    const author = speaker.role === 'agent' ? sessionPresentationById(useAppStore.getState().sessions).get(speaker.id) : undefined
    const mote = speaker.role !== 'agent' ? undefined : isMoteDialogue
      ? moteOwner && author?.kind === 'agent' && mainSources.has(JSON.stringify([author.control.hostId, author.control.agentSessionId])) ? moteOwner : undefined
      : moteConversationIdentity(moteOwner, author)
    return mote ? { ...described, name: mote.name, avatar: <ConversationMessageAvatar speaker={speaker} name={mote.name} mote={mote} providerId={described.providerId} project={described.project} {...(avatarSize === undefined ? {} : { size: avatarSize })} /> } : described
  }
}

function humanizeDetail(
  interruptionReason: string | undefined,
  detail: string | undefined,
  exited: boolean,
  exitReason: AgentMuxRunExitReason | undefined
): string {
  if (interruptionReason === 'daemon_restart') {
    return 'The Runtime restarted and interrupted this process. Use the recovery action below to continue.'
  }
  // 退出时，先按 Core 合成的原因说清「是你关的还是它崩的」——这正是 T-012 要区分的事。
  if (exited && exitReason) {
    if (exitReason === 'user-stopped') return 'You stopped this session.'
    if (exitReason === 'crashed') return 'The process exited on its own.'
    // unknown：诚实说读不出结论，绝不把裸 0 冒充成干净完成。
    return 'The process is no longer running; the reason could not be determined.'
  }
  if (!detail) return exited ? 'The process is no longer running.' : 'Check the host and try again.'
  return detail
}

export function SessionPane({
  sessionId,
  surfaceKind,
  interactiveResize,
  visible,
  readOnly = false,
  headerPortalTargetId = null,
  presentations = NO_PRESENTATIONS,
  renderPresentationFrame,
  onPresentationSelected,
  linkOrigin
}: {
  sessionId: string
  surfaceKind: 'agent' | 'terminal'
  interactiveResize: boolean
  // 隐藏只停止布局/绘制，原实例与 attachment 继续接收有序输出。
  visible: boolean
  /** Observation projection: no PTY input, Agent composer, interaction response or recovery. */
  readOnly?: boolean
  headerPortalTargetId?: string | null
  presentations?: readonly WorkbenchViewTarget[]
  renderPresentationFrame?: ((content: ReactNode, target: WorkbenchViewTarget) => ReactNode) | undefined
  onPresentationSelected?: ((target: WorkbenchViewTarget) => void) | undefined
  linkOrigin: OpenHttpLinkOrigin
}) {
  const observationVisible = visible || presentations.some(target => target.visible !== false)
  useObservedConsumerCommit('sessionPane', observationVisible)
  const projectionPolicy = sessionRegionProjectionPolicy(readOnly)
  type DerivedAction = 'take-over' | 'mote-promotion' | 'pass-on-experience' | AgentDerivedAction
  const [derivedSelection, setDerivedSelection] = useState<{ action: DerivedAction; key: string; displayId: string | null; origin: OpenHttpLinkOrigin;
    trigger: HTMLElement | null; expectedControl: AgentSessionControl | undefined } | null>(null)
  const primaryPresentation = useWorkbenchBrowserPresentation()
  const primaryReference = primaryPresentation.reference
  // The workbench recreates this address on render. Keep the original Region
  // stable independently of the presentation used to open its mailbox.
  const terminalOrigin = useMemo(() => linkOrigin,
    [linkOrigin.workspaceId, linkOrigin.tabGroupId, linkOrigin.tabId, linkOrigin.regionId, linkOrigin.sessionId])
  const mailboxOrigin = useMemo(() => primaryReference ? { ...terminalOrigin, workspaceId: primaryReference.displayWorkspaceId,
    tabGroupId: primaryReference.groupId, tabId: primaryReference.tabId } : terminalOrigin,
  [terminalOrigin, primaryReference?.displayWorkspaceId, primaryReference?.groupId, primaryReference?.tabId])
  const consumerScope = useMemo(() => ({ sessionIds: [sessionId], navigation: visible && !readOnly,
    pane: { tabId: mailboxOrigin.tabId, regionId: linkOrigin.regionId },
    timeline: observationVisible, liveSessionDisplay: observationVisible, displayNames: observationVisible }),
  [sessionId, visible, readOnly, observationVisible, mailboxOrigin.tabId, linkOrigin.regionId])
  const selectOwnRegion = useMemo(() => createPaneSelection(linkOrigin.regionId, primaryPresentation.onSelectRegion,
    primaryPresentation.survey, primaryPresentation.surface, mailboxOrigin.workspaceId, mailboxOrigin.tabId, mailboxOrigin.tabGroupId),
  [linkOrigin.regionId, primaryPresentation.onSelectRegion, primaryPresentation.survey, primaryPresentation.surface,
    mailboxOrigin.workspaceId, mailboxOrigin.tabId, mailboxOrigin.tabGroupId])
  const selectSession = useMemo(() => createSessionWorkfaceSelector(sessionId, observationVisible), [sessionId, observationVisible])
  const observedSession = useObservedAppStore('sessionPane', observationVisible, consumerScope, selectSession)
  const pendingLaunch = useObservedAppStore('sessionPane', observationVisible, consumerScope, (state) => state.pendingAgentLaunches[sessionId])
  const historyHostId = useObservedAppStore('sessionPane', observationVisible, consumerScope, state => state.config?.workspaces.find(workspace => workspace.id === linkOrigin.workspaceId)?.hostId)
  const historyCatalogue = useFocusHistorySources(!observedSession && !pendingLaunch && surfaceKind === 'agent' && visible,
    historyHostId === undefined ? undefined : [historyHostId])
  const originalHostId = observedSession?.kind === 'agent' ? observedSession.control.hostId : historyHostId
  const retainedHistory = historyCatalogue.sources.find(source => source.agentSessionId === sessionId && source.hostId === originalHostId)
  // One exact Core terminal fact outranks a stale presentation. The original
  // global Session projection and all other consumers retain their own owners.
  const session = surfaceKind === 'agent' && retainedHistory?.state === 'deleted' ? undefined : observedSession
  const agentControl = session?.kind === 'agent' ? session.control : undefined
  const agentProviderId = session?.kind === 'agent' ? session.providerId : undefined
  const composerProviderCatalogEntry = useObservedAppStore('sessionPane', observationVisible, consumerScope, state =>
    sessionProviderCatalogEntry(state, session))
  // All local Composer presentations use this same confirmed original owner.
  const paneSession = useMemo(() => agentControl ? { hostId: agentControl.hostId, agentSessionId: agentControl.agentSessionId } : null,
    [agentControl?.hostId, agentControl?.agentSessionId])
  const composerExecutionProps = { paneSession, renderDraftAction: renderScheduleCopy, ownerKey: session?.id ?? sessionId, providerCatalogEntry: composerProviderCatalogEntry ?? null }
  const currentConversationActions = useAgentCurrentForkControls({ session: session?.kind === 'agent' ? session : null, linkOrigin: mailboxOrigin, readOnly })
  const legacyExecution = useLegacyExecutionRecovery(mailboxOrigin.tabId && mailboxOrigin.regionId
    ? { tabId: mailboxOrigin.tabId, regionId: mailboxOrigin.regionId, agentSessionId: sessionId } : undefined,
    pendingLaunch, !session && surfaceKind === 'agent' && visible)
  const storageDiagnostic = !session ? pendingAgentLaunchResourceDiagnostic(pendingLaunch, sessionId) : undefined
  const storageWait = storageDiagnostic?.code === 'AGENT_CREATION_WAITING_FOR_STORAGE'
  const storageCapacity = storageCapacityNotice(storageDiagnostic?.failure?.storageCapacity, pendingLaunch?.request?.hostId)
  const retainedStorageCause = storageDiagnostic && !storageWait ? pendingLaunch?.events.slice().reverse().find(value =>
    value.hostId === pendingLaunch.request?.hostId && value.event.type === 'agent-error' &&
    value.event.agentSessionId === sessionId && value.event.code === 'AGENT_CREATION_WAITING_FOR_STORAGE')?.event : undefined
  const pendingTerminal = useObservedAppStore('sessionPane', observationVisible, consumerScope, state => {
    const surface = linkOrigin.tabId && linkOrigin.regionId ? state.tabs[linkOrigin.tabId]?.regions[linkOrigin.regionId] : undefined
    return surface?.kind === 'terminal' && surface.phase === 'launching' && surface.sessionId === sessionId
  })
  const recoveryCandidate = useObservedAppStore('sessionPane', observationVisible, consumerScope, (state) => state.recoveryCandidates.find((candidate) => candidate.agentSessionId === sessionId))
  const nameMetadata = useObservedAppStore('sessionPane', observationVisible, consumerScope, state => {
    if (!observationVisible) return undefined
    const reference = linkOrigin.tabId && linkOrigin.regionId ? agentRegionNameReference({ tabId: linkOrigin.tabId, regionId: linkOrigin.regionId, agentSessionId: sessionId }) : undefined
    if (reference && agentControl && reference.agentSessionId !== agentControl.agentSessionId) return undefined
    return sessionNameMetadataFor(state.sessionNameMetadata, reference?.agentSessionId ?? agentControl?.agentSessionId ?? sessionId, [
      reference?.hostId, agentControl?.hostId, pendingLaunch?.request?.hostId, recoveryCandidate?.hostId
    ])
  })
  const unobservedIdentity = !session && retainedHistory?.state !== 'retired' && retainedHistory?.state !== 'deleted' && surfaceKind === 'agent' && visible && linkOrigin.tabId && linkOrigin.regionId
    ? { agentSessionId: sessionId, tabId: linkOrigin.tabId, regionId: linkOrigin.regionId, displayWorkspaceId: linkOrigin.workspaceId,
        ...(linkOrigin.tabGroupId ? { groupId: linkOrigin.tabGroupId } : {}) } : null
  const unobservedReference = unobservedIdentity ? unobservedRecoveryReference(unobservedIdentity) : null
  // Core creation's `local` is local to its server, not this Desktop. The existing
  // submitted request retains the configured endpoint; missing intent stays unknown.
  const executionHostId = session ? session.kind === 'agent' ? session.control.hostId : session.hostId
    : unobservedReference ? unobservedReference.source?.hostId
      : pendingLaunch ? pendingLaunch.request?.hostId
      : retainedHistory && (retainedHistory.state === 'retired' || retainedHistory.state === 'deleted') ? retainedHistory.hostId : recoveryCandidate?.hostId
  const configuredExecutionHost = useObservedAppStore('sessionPane', observationVisible, consumerScope,
    state => sessionPresentationSettings(state)?.hosts.find(host => host.id === executionHostId))
  const observeRepair = unobservedIdentity && executionHostId === 'local'
  const localNativeWarning = useObservedAppStore('sessionPane', observationVisible, observeRepair ? localNativeWarningScope : consumerScope,
    state => Boolean(observeRepair && hasLocalNativeWarning(state)))
  const connectingExecutorId = pendingLaunch?.request?.executorId ?? (session?.kind === 'agent' ? session.executorId : recoveryCandidate?.executorId ?? retainedHistory?.history?.executorId)
  const connectingExecutor = useObservedAppStore('sessionPane', observationVisible, consumerScope,
    state => connectingExecutorId ? sessionPresentationSettings(state)?.executors[connectingExecutorId] : undefined)
  const tabName = useObservedAppStore('sessionPane', observationVisible, consumerScope, (state) => linkOrigin.tabId ? state.tabs?.[linkOrigin.tabId]?.name : undefined)
  const sourceWorkspaceId = useObservedAppStore('sessionPane', observationVisible, consumerScope, state => linkOrigin.tabId ? state.tabs[linkOrigin.tabId]?.workspaceId : undefined)
  const moteOwner = useMoteConversationOwner(linkOrigin.workspaceId, linkOrigin.tabId, observationVisible)
  const moteDialogue = useMoteDialogueView()
  const moteWorkface = useContext(MoteWorkfaceContext)
  const mainSources = useMemo(() => {
    const page = moteDialogue?.page, current = page?.main.current
    return new Set([...(current ? [JSON.stringify([current.hostId, current.sessionId])] : []),
      ...(page?.links.flatMap(link => link.kind === 'main' ? [JSON.stringify([link.reference.hostId, link.reference.sessionId])] : []) ?? [])])
  }, [moteDialogue?.page])
  const firstPromptSelector = useMemo(() => createFirstPromptSelector(sessionId), [sessionId])
  const firstPrompt = useObservedAppStore('sessionPane', observationVisible, consumerScope, state => observationVisible ? firstPromptSelector(state) : null)
  const userName = useObservedAppStore('sessionPane', observationVisible, consumerScope, state => observationVisible ? state.agentNames?.[sessionId] : undefined)
  const questionReplies = useObservedAppStore('sessionPane', observationVisible, consumerScope, state => state.questionReplies?.[sessionId])
  const questionSaveWarning = useObservedAppStore('sessionPane', observationVisible, consumerScope, state => state.workbenchSaveWarning)
  const questionDrafts = useObservedAppStore('sessionPane', observationVisible, consumerScope, state => state.questionReplyDrafts?.[sessionId])
  const appendAgentComposerDraft = useAppStore.getState().appendAgentComposerDraft
  const terminalThemeId = useObservedAppStore('sessionPane', observationVisible, consumerScope, (state) => state.config?.appearance.terminalTheme)
  const autoFocus = useObservedAppStore('sessionPane', observationVisible, consumerScope, state => {
    if (!visible || readOnly || state.retainedSpatialFocus || state.workbenchNavigationInputPolicy || state.mainSurface !== 'workbench' ||
      state.activeWorkspaceId !== mailboxOrigin.workspaceId || !mailboxOrigin.tabId || !linkOrigin.regionId) return false
    const choice = state.workbenchSpaceSelection
    return choice?.workspaceId === mailboxOrigin.workspaceId && choice.groupId === mailboxOrigin.tabGroupId &&
      choice.tabId === mailboxOrigin.tabId && choice.regionId === linkOrigin.regionId
  })
  const terminalFontSize = useObservedAppStore('sessionPane', observationVisible, consumerScope,
    (state) => state.config?.appearance.terminalFontSize ?? TERMINAL_FONT_SIZE_DEFAULT
  )
  const viewModeSelector = useMemo(() => createSessionViewModeSelector(sessionId), [sessionId])
  const viewMode = useObservedAppStore('sessionPane', observationVisible, consumerScope, viewModeSelector)
  const activitySourceKey = session?.kind === 'agent' ? JSON.stringify([session.control.hostId, session.id, session.control.run.runId]) : sessionId
  // Status/time updates do not change the original native reading source.
  const nativeSourceFacts = useMemo(() => session?.kind === 'agent' ? {
    ...(session.nativeHandle ? { nativeHandle: session.nativeHandle } : {}),
    ...(session.nativeBinding ? { nativeBinding: session.nativeBinding } : {}),
    ...(session.observedNativeHandle ? { observedNativeHandle: session.observedNativeHandle } : {}),
    ...(session.nativeSourceObservation ? { nativeSourceObservation: session.nativeSourceObservation } : {}),
    ...(session.nativeConfirmation ? { nativeConfirmation: session.nativeConfirmation } : {})
  } : {}, [session?.kind, session?.kind === 'agent' ? session.nativeHandle : undefined,
    session?.kind === 'agent' ? session.nativeBinding : undefined,
    session?.kind === 'agent' ? session.observedNativeHandle : undefined,
    session?.kind === 'agent' ? session.nativeSourceObservation : undefined,
    session?.kind === 'agent' ? session.nativeConfirmation : undefined])
  const activityLifetime = useRef({ sourceKey: activitySourceKey, opened: false })
  const activityContent = useRef<ComponentProps<typeof ActivityView> | null>(null)
  if (activityLifetime.current.sourceKey !== activitySourceKey) {
    activityLifetime.current = { sourceKey: activitySourceKey, opened: false }
    activityContent.current = null
  }
  if (viewMode !== 'terminal') activityLifetime.current.opened = true
  const [historyOpen, setHistoryOpen] = useState(false)
  const [presentationHistory, setPresentationHistory] = useState<{ displayId: string; trigger: HTMLButtonElement | null } | null>(null)
  useEffect(() => { setPresentationHistory(null) }, [activitySourceKey, viewMode])
  const openTerminal = useMemo(() => createOpenTerminal(sessionId, linkOrigin.regionId, setHistoryOpen, selectOwnRegion),
    [sessionId, linkOrigin.regionId, selectOwnRegion])
  const surfaceRef = useRef<HTMLElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const interactionSourceRef = useRef<HTMLDivElement>(null)
  const interactionRef = useRef<HTMLElement>(null)
  const annotationNoteRef = useRef<ConversationAnnotationNoteHandle>(null)
  const selectAnnotation = useMemo(() => createAnnotationSelection(annotationNoteRef, sessionId), [sessionId])
  const resultAnchorId = useId()
  const resultSurfaceAnchor = `--result-surface-${resultAnchorId.replace(/[^a-zA-Z0-9_-]/g, '')}`
  const historyReturnFocusRef = useRef<HTMLButtonElement | null>(null)
  const historyReturnContext = JSON.stringify([activitySourceKey, primaryPresentation.tabHostId, primaryPresentation.surface,
    mailboxOrigin.workspaceId, mailboxOrigin.tabGroupId, mailboxOrigin.tabId, linkOrigin.regionId])
  const historyReturnContextRef = useRef(historyReturnContext)
  historyReturnContextRef.current = historyReturnContext
  const historyOpenRef = useRef(historyOpen)
  historyOpenRef.current = historyOpen
  const visibleRef = useRef(visible)
  visibleRef.current = visible
  const pendingAgentRestore = session?.kind === 'agent' && session.processState !== 'running'
  const { currentSourceKey, revealRequest, revealConversationItem, revealMailboxMessage } = useConversationReveal({
    sessionId, activitySourceKey, agentControl, agentProviderId, pendingAgentRestore,
    regionId: linkOrigin.regionId, presentations, surfaceRef, visibleRef, historyOpenRef, setHistoryOpen
  })
  useEffect(() => {
    setHistoryOpen(false)
    historyReturnFocusRef.current = null
  }, [sessionId])
  useEffect(() => {
    setHistoryOpen(false)
  }, [viewMode])
  const openHistory = (trigger?: HTMLButtonElement): void => {
    const document = surfaceRef.current?.ownerDocument ?? globalThis.document
    const header = !readOnly && headerPortalTargetId
      ? document.getElementById(headerPortalTargetId)
      : surfaceRef.current
    historyReturnFocusRef.current = trigger ?? header?.querySelector<HTMLButtonElement>('.agent-region-header__more') ?? null
    setHistoryOpen(true)
  }
  const closeHistory = useMemo(() => createHistoryClose({ surface: surfaceRef, returnFocus: historyReturnFocusRef,
    returnContext: historyReturnContextRef, visible: visibleRef, historyOpen: historyOpenRef,
    context: historyReturnContext, setOpen: setHistoryOpen, selectRegion: selectOwnRegion }), [historyReturnContext, selectOwnRegion])
  // Original conversation records do not require a live CLI. Qualify this
  // Mote source by its original main links, never by a member/name/array order.
  const moteHistoryReading = Boolean(moteOwner && session?.kind === 'agent' &&
    mainSources.has(JSON.stringify([session.control.hostId,session.control.agentSessionId])))
  const canReadConversation = !pendingAgentRestore || moteHistoryReading
  const frontendNotice = sessionFrontendPresentation(session)
  const recoverableFrontendNotice = frontendNotice && frontendNotice.kind !== 'unknown' && frontendNotice.kind !== 'connecting' ? frontendNotice : null
  const frontendSurface = frontendNotice?.fullPage === true
  const needsSessionSurface = pendingAgentRestore || frontendSurface
  const [retainedOutputKey, setRetainedOutputKey] = useState<string | null>(null)
  const readingRetainedOutput = needsSessionSurface && retainedOutputKey === activitySourceKey
  const terminalLifetime = useRef({ sourceKey: activitySourceKey, opened: false })
  if (terminalLifetime.current.sourceKey !== activitySourceKey) terminalLifetime.current = { sourceKey: activitySourceKey, opened: false }
  const startupDecision = session?.kind === 'agent' ? session.continuity : undefined
  const inlineHistory = pendingAgentRestore && startupDecision?.reason === 'idle-window-expired'
  const pendingLayout = usePendingDeliveryLayout({ boundaryRef: surfaceRef, bodyRef, interactionSourceRef, interactionRef,
    interactionId: session?.kind === 'agent' ? session.pendingInteraction?.id : undefined,
    terminal: visible && !historyOpen && !inlineHistory && viewMode === 'terminal' && session && linkOrigin.regionId
      ? { regionId: linkOrigin.regionId, sessionId: session.id, runId: session.control.run.runId } : undefined,
    active: visible })
  const incomingReveal = useObservedAppStore('sessionPane', observationVisible, consumerScope, state => {
    const intent = state.conversationRevealIntent
    return !intent?.originalRuntimeId && intent?.presentationSessionId === sessionId && intent.reference.regionId === linkOrigin.regionId &&
      intent.routeHostId === agentControl?.hostId &&
      intent.itemRef.agentSessionId === agentControl.agentSessionId ? intent : null
  })
  // One fact/observation owner, with demand from every actually visible reading stage.
  const activityDemand = canReadConversation &&
    (visible && (viewMode !== 'terminal' || historyOpen) || presentations.some(target => target.visible !== false && (viewMode !== 'terminal' || presentationHistory?.displayId === workbenchSessionStageHostId(target, linkOrigin.regionId!))))
  const [readingSpeakers, setReadingSpeakers] = useState<ReadingSpeakers>(() => ({ source: activitySourceKey, readers: new Map() }))
  const onReadingSpeakers = useMemo(() => createReadingSpeakersReporter(activitySourceKey, currentSourceKey, setReadingSpeakers), [activitySourceKey])
  useEffect(() => {
    if (!incomingReveal || incomingReveal.claimed || !incomingReveal.isCurrent() || readOnly) return
    const reference = incomingReveal.reference
    const target = presentations.find(target => target.visible !== false && target.reference &&
      sameWorkbenchProjectionSelection({ ...target.reference, regionId: linkOrigin.regionId! }, reference))
    const primary = visible && mailboxOrigin.workspaceId === reference.displayWorkspaceId && mailboxOrigin.tabGroupId === reference.groupId && mailboxOrigin.tabId === reference.tabId
    if (!target && !primary) return
    incomingReveal.claimed = true
    void revealConversationItem(incomingReveal.itemRef, target, undefined, incomingReveal.isCurrent, incomingReveal.routeHostId).then(incomingReveal.complete)
  }, [incomingReveal, revealConversationItem, readOnly, visible, presentations, mailboxOrigin.workspaceId, mailboxOrigin.tabGroupId, mailboxOrigin.tabId, linkOrigin.regionId])
  const agentInputIdentity = session?.kind === 'agent'
    ? agentDisplayName({
        userName,
        firstPrompt,
        promptTitle: nameMetadata?.promptTitle,
        fallbackLabel: session.label,
        providerLabel: agentProviderLabel(session.providerId)
      })
    : undefined
  const agentInputExecutor = session?.kind === 'agent'
    ? (connectingExecutor?.label ?? session.executorId)
    : undefined
  // Observe only identity facts for the Agents actually represented in this reading surface.
  // Output/status from unrelated Sessions cannot refresh these descriptors or read sender goals.
  const speakerIds = useMemo(() => [...new Set([sessionId, ...(readingSpeakers.source === activitySourceKey ? [...readingSpeakers.readers.values()].flat() : [])])], [sessionId, activitySourceKey, readingSpeakers])
  const speakerScope = useMemo(() => ({ sessionIds: speakerIds, navigation: false,
    timeline: observationVisible, liveSessionDisplay: observationVisible, displayNames: observationVisible }), [speakerIds, observationVisible])
  const speakerFactsSelector = useMemo(() => createConversationSpeakerFactsSelector(speakerIds), [speakerIds])
  const selectSpeakerFacts = useShallow(speakerFactsSelector)
  const speakerFacts = useObservedAppStore('sessionPane', observationVisible, speakerScope, state => observationVisible ? selectSpeakerFacts(state) : null)
  const selfLabel = useConversationSelfLabel()
  const describeSpeaker = useMemo(() => createPaneSpeakerResolver(session?.kind === 'agent'
    ? { id: session.id, ...(session.label === undefined ? {} : { label: session.label }), providerId: session.providerId } : undefined,
  moteOwner, Boolean(moteDialogue?.target), mainSources, speakerIds, selfLabel),
  [session?.id, session?.label, session?.kind, session?.kind === 'agent' ? session.providerId : undefined, speakerFacts, speakerIds, selfLabel, observationVisible, moteOwner, moteDialogue?.target, mainSources]
  )
  const refreshSession = useAppStore.getState().refreshSession
  const recoverSession = useAppStore.getState().recoverSession
  const respondInteraction = useAppStore.getState().respondInteraction
  const annotateMessage = (annotation: ConversationAnnotation, originalSessionId: string): void => {
    const sourceSessionId = session?.kind === 'agent' ? session.control.agentSessionId : originalSessionId
    appendAgentComposerDraft(originalSessionId, formatConversationQuote({ ...annotation, sourceSessionId }))
  }
  // Topic/Mote Terminal and Activity links share the confirmed physical parsing root,
  // independent of the active Workspace or a moved display. The shared opener translates
  // parsed relative paths to the logical Scratch File address. Other Session, Project
  // and Goal routes retain their existing owners.
  const reportError = useAppStore.getState().reportError
  const activeWorkspaceRoot = useObservedAppStore('sessionPane', observationVisible, consumerScope, (state) =>
    (session ? workspaceRootForPath(state.config ?? null, session) : undefined) ?? ''
  )
  const selectFileContext = useMemo(() => createSessionProjectFileContextSelector(sessionId, mailboxOrigin, currentCoreSpatialGraph),
    [sessionId, mailboxOrigin.workspaceId, mailboxOrigin.tabGroupId, mailboxOrigin.tabId, mailboxOrigin.regionId, mailboxOrigin.sessionId])
  const fileContext = useObservedAppStore('sessionPane', observationVisible, consumerScope, selectFileContext)
  const [fileLinkIssue, setFileLinkIssue] = useState<string | null>(null)
  useEffect(() => { setFileLinkIssue(null) }, [fileContext])
  const fileOrigin = useMemo(() => ({ ...mailboxOrigin, sessionId }), [mailboxOrigin.workspaceId, mailboxOrigin.tabGroupId, mailboxOrigin.tabId, mailboxOrigin.regionId, sessionId])
  const linkOpening = useSessionLinkOpening(fileOrigin, setFileLinkIssue, selectOwnRegion)
  const activateFile = linkOpening.activateFile
  const openProjectFile = useMemo(() => createProjectFileOpener(selectFileContext, fileContext, activateFile, setFileLinkIssue),
    [fileContext, selectFileContext, activateFile])
  const fileReferenceNotice = fileContext.kind !== 'session' || fileLinkIssue ? <>
    {fileContext.kind === 'goal' ? <div className="activity-feed__read-notice" data-file-reference-scope="current-goal">
      <span>File links use current Goal project: {fileContext.project!.name}.{!fileContext.homeDir ? ' Home paths are unconfirmed for this Host; ~/ references stay as written.' : ''} Earlier messages may have another origin.</span>
    </div> : null}
    {fileContext.issue || fileLinkIssue ? <ServiceWindowNotice notice={{
      kind: 'indeterminate', notice: {
        step: fileContext.issue ?? fileLinkIssue!,
        mode: fileContext.kind === 'session' ? 'The original Session keeps running. Its file resource or display occurrence is unconfirmed.'
          : fileContext.kind === 'goal' ? 'Project-relative files remain available; unconfirmed references stay as written. The PMO keeps running.'
          : 'Project file context is unconfirmed; references stay as written. The PMO keeps running.',
        restore: fileContext.kind === 'session' ? 'Check this Session’s original Workspace and Host, then retry the original reference.'
          : 'Check this Goal’s project association and registered Workspace/Host, then retry the original reference.'
      }
    }} /> : null}
  </> : null
  const openWorkspaceFile = openProjectFile
  // A pasted image cited in the conversation is read back through main (the only place that can reach a
  // file outside the workspace) as an <img>-ready data URI. Main confines the read to the pasted
  // directory; a null return means "not a readable pasted image", and the renderer falls back to the
  // plain-text reference. Stable identity so the thumbnail's load effect does not re-fire each render.
  const readHistoryResource = useMemo(() => createHistoryResourceReader(executionHostId, sessionId), [executionHostId, sessionId])
  // File and HTTP links share the saved Focus destination and explicit modifier gestures.
  const linkRequest = linkOpening.request
  const canSplit = linkOpening.canSplit
  const onProseLinkClick = linkOpening.activateHttp
  const onProseLinkSelect = linkOpening.choose
  const [refreshing, setRefreshing] = useState(false)
  const [originalReadError, setOriginalReadError] = useState<{ source: string; message: string } | null>(null)
  const [unobservedReadError, setUnobservedReadError] = useState<string | null>(null)
  const [nativeRepairRecheck, setNativeRepairRecheck] = useState(0)
  const observationScope = JSON.stringify([sessionId, linkOrigin.tabId, linkOrigin.regionId, linkOrigin.workspaceId, linkOrigin.tabGroupId])
  const observationScopeRef = useRef<string | null>(observationScope)
  observationScopeRef.current = visible && !readOnly ? observationScope : null
  const observationActive = useRef(true)
  useEffect(() => { observationActive.current = true; return observationCleanup(observationActive) }, [])
  useEffect(() => { setUnobservedReadError(null) }, [observationScope])
  const creationScope = JSON.stringify([observationScope, pendingLaunch?.request?.hostId, pendingLaunch?.request?.createOperationId])
  const creationScopeRef = useRef(creationScope)
  creationScopeRef.current = creationScope
  const creationInFlight = useRef<{ scope: string } | null>(null)
  const [creationAttempt, setCreationAttempt] = useState<{ scope: string } | null>(null)
  const continuingCreation = creationAttempt?.scope === creationScope
  const [creationFeedback, setCreationFeedback] = useState<{ scope: string; diagnostic: typeof storageDiagnostic; status: 'woken' | 'not-waiting' | 'unknown'; message: string } | null>(null)
  const currentCreationFeedback = creationFeedback?.scope === creationScope && creationFeedback.diagnostic === storageDiagnostic ? creationFeedback : null
  const creationWaiting = storageWait && (!currentCreationFeedback || currentCreationFeedback.status === 'woken')
  const [observationMounted, setObservationMounted] = useState(false)
  const observationRefreshRef = useRef<(() => Promise<void>) | null>(null)
  const bindObservationRefresh = useMemo(() => createObservationRefreshBinding(observationRefreshRef, setObservationMounted), [])
  const [recovering, setRecovering] = useState(false)
  const frontendRecoveryIntent = useRef<{ scope: string; operationId: string } | null>(null)
  const reopenRetiredSession = useAppStore.getState().reopenRetiredSession
  const retainedReopenRef = useRef<object | null>(null)
  const retainedUnconfirmedIntent = useRef<string | null>(null)
  const clearedRetainedIntent = useRef<string | null>(null)
  const [retainedReopenError, setRetainedReopenError] = useState<string | null>(null)
  const [retainedReopenUnconfirmed, setRetainedReopenUnconfirmed] = useState(false)
  const pendingReopen = retainedHistory?.pendingReopen &&
    retainedHistory.pendingReopen.operationId !== clearedRetainedIntent.current ? retainedHistory.pendingReopen : undefined
  const continuationUnconfirmed = retainedReopenUnconfirmed || Boolean(pendingReopen)
  useEffect(() => {
    if (retainedReopenRef.current) setRecovering(false)
    retainedReopenRef.current = null
    retainedUnconfirmedIntent.current = null
    clearedRetainedIntent.current = null
    setRetainedReopenError(null)
    setRetainedReopenUnconfirmed(false)
  }, [sessionId, historyHostId, retainedHistory?.retiredAt])
  // daemon_restart auto-recovery fires at most once per dead session id, so a flapping
  // daemon can't spin us into a relaunch loop. Keyed by the session id we last recovered from.
  const autoRecoveredRef = useRef<string | null>(null)

  const disconnected = session?.processState === 'running' && session.status.state === 'disconnected'
  const missing = session?.processState === 'interrupted'
  const exited = session?.processState === 'exited'
  const terminalRestarted = session?.kind === 'terminal' && runEndedByRuntimeRestart(session)
  const terminalUnobserved = session?.kind === 'terminal' && session.runUnobserved && (missing || exited)
  const continuity = session?.status.continuity
  // Which of Core's reasons this is decides the title, the body and whether retry can work.
  // The conflict class comes along too: its two values ask for opposite actions.
  const pendingResume = session && session.processState !== 'running' ? currentUnconfirmedResumeOperation(session) : undefined
  const originalRecovery = session?.kind === 'agent' ? session.continuity : undefined
  const recoveryStorage = agentControl && originalRecovery?.kind === 'pending' && !originalRecovery.action &&
    originalRecovery.agentSessionId === agentControl.agentSessionId && originalRecovery.previousRun.runId === agentControl.run.runId
    ? storageCapacityNotice(originalRecovery.storageCapacity, agentControl.hostId) : undefined
  const continuityNotice = pendingResume ? {
    title: 'Recovery is not confirmed',
    reason: projectionPolicy.allowsRecovery
      ? 'Your conversation and unsent draft are kept. Choose Continue original to check the last request and resume this conversation.'
      : 'Your conversation and unsent draft are kept.',
    remedy: { kind: 'retry' as const }, actionLabel: 'Continue original'
  } : classifyContinuityFailure(
    continuity,
    session?.status.continuityReason,
    session?.status.continuityConflict
  )
  const takeoverOriginal = takeoverExecution(sessionId, historyCatalogue.sources)
  const takeoverKey = JSON.stringify([activitySourceKey, agentControl?.agentSessionId, takeoverOriginal?.hostId, takeoverOriginal?.cwd])
  useEffect(() => {
    if (derivedSelection && derivedSelection.key !== takeoverKey) setDerivedSelection(null)
  }, [derivedSelection, takeoverKey])
  function openDerivedAt(origin: OpenHttpLinkOrigin, displayId: string | null = null) {
    if (surfaceKind !== 'agent' || !projectionPolicy.allowsRecovery || !origin.tabId || !origin.regionId) return undefined
    return (action: DerivedAction, trigger?: HTMLElement, reviewedControl = agentControl) => {
      currentConversationActions.cancel()
      setDerivedSelection({
      action, key: takeoverKey, displayId, origin, trigger: trigger ?? null,
      expectedControl: typeof action === 'object' && reviewedControl ? { ...reviewedControl, run: { ...reviewedControl.run } } : undefined
      })
    }
  }
  function takeOverAt(origin: OpenHttpLinkOrigin, displayId: string | null = null) {
    return openDerivedAt(origin, displayId)?.bind(null, 'take-over')
  }
  const onTakeOver = takeOverAt(mailboxOrigin)
  // A Focus card hands its derived action to this exact Region; only a matching Session and Run opens it here.
  const derivedRequest = useObservedAppStore('sessionPane', observationVisible, consumerScope, state => {
    const request = state.regionDerivedActionRequest
    return request && request.regionId === linkOrigin.regionId && request.tabId === mailboxOrigin.tabId ? request : null
  })
  useEffect(() => {
    if (!derivedRequest || !visible) return
    useAppStore.getState().clearRegionDerivedAction(derivedRequest.nonce)
    const expected = derivedRequest.control
    if (session?.kind !== 'agent' || session.id !== derivedRequest.sessionId || !sameAgentControl(session.control, expected)) {
      useAppStore.getState().reportError(new Error('The original Agent or Run in this Region changed. Its work is kept; reopen the Agent menu to review its current source.'), { kind: 'indeterminate' })
      return
    }
    const open = openDerivedAt(mailboxOrigin)
    const { actionId } = derivedRequest
    if (derivedRequest.forkReview) {
      setDerivedSelection(null)
      currentConversationActions.openReview(derivedRequest.forkReview)
      return
    }
    if (actionId === 'take-over' || actionId === 'mote-promotion' || actionId === 'pass-on-experience') {
      if (actionId !== 'pass-on-experience' || takeoverOriginal?.hostId) open?.(actionId)
      return
    }
    const action = derivedRequest.derived
    if (action?.id === actionId && action.base === 'new-agent') open?.(action)
    else useAppStore.getState().reportError(new Error('The original action instruction is unavailable. Reopen Derive to review the action.'), { kind: 'indeterminate' })
  }, [derivedRequest?.nonce, visible])
  function selectedDerivedAt(origin: OpenHttpLinkOrigin, displayId: string | null) {
    return derivedSelection?.key === takeoverKey && derivedSelection.displayId === displayId &&
      JSON.stringify(derivedSelection.origin) === JSON.stringify(origin) ? derivedSelection : null
  }
  function promotionCovers(origin: OpenHttpLinkOrigin, displayId: string | null = null) {
    return selectedDerivedAt(origin, displayId)?.action === 'mote-promotion'
  }
  const promotionCoversPrimary = promotionCovers(mailboxOrigin)
  function takeoverAt(origin: OpenHttpLinkOrigin, active: boolean, displayId: string | null = null) {
    const label = agentInputIdentity ?? userName ?? tabName ?? session?.label ?? sessionId
    const fork = currentConversationActions.reviewAt(origin, label, active, displayId)
    if (fork) return fork
    const selected = selectedDerivedAt(origin, displayId)
    if (!selected) return null
    const { action, trigger } = selected
    const close = () => setDerivedSelection(null)
    if (action === 'pass-on-experience') return takeoverOriginal?.hostId ? <SessionLearningSurface key={takeoverKey} active={active}
      source={{ hostId: takeoverOriginal.hostId, agentSessionId: session?.kind === 'agent' ? session.control.agentSessionId : sessionId }} label={label}
      sourceExecutorId={takeoverOriginal.executorId} sourceProviderId={session?.kind === 'agent' ? session.providerId : undefined}
      returnTrigger={trigger} returnRegion={origin.regionId ? { sessionId, regionId: origin.regionId } : undefined} onClose={close} /> : null
    return <SessionTakeoverSurface key={JSON.stringify([takeoverKey, typeof action === 'string' ? action : action.id])} active={active}
      returnTrigger={trigger} onClose={close} source={{
        ...(action === 'mote-promotion' ? { destinationKind: 'club' } : {}),
        ...(typeof action === 'object' ? { derived: action } : {}),
        ...(selected.expectedControl ? { expectedControl: selected.expectedControl } : {}),
        agentSessionId: sessionId, hostId: takeoverOriginal?.hostId, cwd: takeoverOriginal?.cwd, label, executorId: takeoverOriginal?.executorId, origin,
        diagnostic: JSON.stringify({ status: session?.status ?? null, processState: session?.processState ?? 'unobserved',
          interruptionReason: session?.interruptionReason, projectionFailures: pendingLaunch?.projectionFailures ?? [],
          recovery: recoveryCandidate ?? null, pendingRequest: pendingLaunch?.request ?? null }, null, 2)
      }} />
  }
  const takeoverSurface = takeoverAt(mailboxOrigin, visible)
  const presentationOrigin = (target: WorkbenchViewTarget): OpenHttpLinkOrigin => ({ ...linkOrigin,
    workspaceId: target.reference!.displayWorkspaceId, tabGroupId: target.reference!.groupId, tabId: target.reference!.tabId })
  const recoveryActionSource: RecoverySource | null = unobservedReference ? unobservedReference.source : executionHostId && sourceWorkspaceId && linkOrigin.tabId && linkOrigin.regionId ? {
    hostId: executionHostId, agentSessionId: sessionId, workspaceId: sourceWorkspaceId,
    tabId: linkOrigin.tabId, regionId: linkOrigin.regionId, displayWorkspaceId: linkOrigin.workspaceId,
    ...(linkOrigin.tabGroupId ? { groupId: linkOrigin.tabGroupId } : {}),
    diagnostic: session?.status.detail ?? continuityNotice?.reason ?? 'Original Session state is not confirmed.'
  } : null
  const startNew = recoveryActionSource && canStartNewConversationBeside(session)
    ? { executorId: session.executorId, runId: session.control.run.runId } : undefined
  const noNativeConversation = Boolean(startNew && session?.status.continuityReason === 'native-conversation-absent')

  async function refreshUnobserved(): Promise<void> {
    if (!unobservedIdentity || refreshing) return
    const scope = observationScope
    const current = () => observationActive.current && observationScopeRef.current === scope
    setRefreshing(true); setUnobservedReadError(null)
    try { await legacyExecution.check(); if (current()) await rereadUnobservedSession(unobservedIdentity, current) }
    catch (error) { if (current()) setUnobservedReadError(presentError(error)) }
    finally {
      if (current() && executionHostId === 'local') setNativeRepairRecheck(value => value + 1)
      if (observationActive.current) setRefreshing(false)
    }
  }

  async function continueOriginalCreation(): Promise<void> {
    const request = pendingLaunch?.request
    // Only duplicate clicks in this mount are excluded. Core validates the exact original request.
    if (creationInFlight.current?.scope === creationScope || !projectionPolicy.allowsRecovery || !unobservedIdentity || !request?.hostId || !request.createOperationId) return
    const scope = creationScope, attempt = { scope }, diagnostic = storageDiagnostic
    const current = () => observationActive.current && creationScopeRef.current === scope &&
      useAppStore.getState().pendingAgentLaunches[sessionId]?.request === request &&
      !useAppStore.getState().sessions.some(item => item.id === sessionId)
    creationInFlight.current = attempt
    setCreationAttempt(attempt)
    try {
      const receipt = await api.sessions.continueCreation({ hostId: request.hostId, createOperationId: request.createOperationId, agentSessionId: sessionId })
      if (current()) setCreationFeedback({ scope, diagnostic, status: receipt.status, message: receipt.status === 'woken'
        ? 'Continue requested. Waiting for the original result.'
        : receipt.status === 'not-waiting' ? 'The original request has no active wait. Its result is not confirmed.'
          : 'The original continuation result is unknown. Check its current state.' })
    } catch (error) {
      if (current()) setCreationFeedback({ scope, diagnostic, status: 'unknown', message: `Continue result is unconfirmed: ${presentError(error)}` })
    } finally {
      if (creationInFlight.current === attempt) {
        creationInFlight.current = null
        if (observationActive.current) setCreationAttempt(null)
      }
    }
  }

  const unobservedActionsAt = (origin = mailboxOrigin, displayId: string | null = null) => {
    const canAct = projectionPolicy.allowsRecovery && unobservedIdentity
    const checkOriginal = <Button type="button" disabled={refreshing} onClick={() => void refreshUnobserved()}>
      <ThemeActionRefreshIcon size={12} /> {refreshing ? 'Reading…' : 'Check original'}
    </Button>
    const continueOriginal = <Button type="button" disabled={continuingCreation}
      onClick={() => void continueOriginalCreation()}>{continuingCreation ? 'Requesting…' : 'Continue now'}</Button>
    const recoveryActions = recoveryActionSource ? <SessionRecoveryActions source={recoveryActionSource}
      hideRestore={Boolean(storageDiagnostic && !creationWaiting)} onTakeOver={takeOverAt(origin, displayId)} restoring={refreshing}
      workingLabel="Reading…" restoreLabel="Check original" restoreIcon="action.refresh" onRestore={() => void refreshUnobserved()} /> : checkOriginal
    if (storageDiagnostic) return <div className="session-connecting__recovery">
      {canAct ? creationWaiting && pendingLaunch?.request?.createOperationId ? continueOriginal : checkOriginal : null}
      <details className="surface-state__details" aria-live="off">
        <summary><SemanticIcon name="navigation.forward" size={12} />Details and options</summary>
        <div className="session-connecting__diagnostic">
          {retainedStorageCause?.type === 'agent-error' ? <p>{retainedStorageCause.message}</p> : null}
          <p>{storageDiagnostic.message}</p>
          {currentCreationFeedback ? <p>{currentCreationFeedback.message}</p> : null}
          {unobservedReadError ? <p>Latest read: {unobservedReadError}</p> : null}
          {unobservedReference?.issue ? <p>{unobservedReference.issue}</p> : null}
        </div>
        <dl>
          <dt>Host</dt><dd>{pendingLaunch?.request?.hostId ?? 'Unknown'}</dd>
          <dt>Creation</dt><dd>{pendingLaunch?.request?.createOperationId ?? 'Unknown'}</dd>
          <dt>Session</dt><dd>{sessionId}</dd>
        </dl>
        {canAct ? <>{!creationWaiting && storageWait && pendingLaunch?.request?.createOperationId ? continueOriginal : null}{recoveryActions}</> : null}
      </details>
    </div>
    return <>{canAct ? <>
      {unobservedReadError || unobservedReference?.issue ? <ServiceWindowNotice notice={{ kind: 'indeterminate', notice: {
        step: unobservedReadError ?? unobservedReference!.issue!,
        mode: 'The original Region and drafts are retained. Current Session facts are not confirmed.',
        restore: 'Re-read this original owner. This action does not start a Run or send input.'
      } }} /> : null}
      {recoveryActions}
      {unobservedIdentity && unobservedReference?.source?.hostId === 'local'
        ? <NativeRuntimeRepairAction key={observationScope} tabId={unobservedIdentity.tabId}
          regionId={unobservedIdentity.regionId} agentSessionId={unobservedIdentity.agentSessionId}
          observationVersion={`${localNativeWarning}:${nativeRepairRecheck}`} /> : null}
    </> : null}</>
  }

  const unobservedActions = unobservedActionsAt()

  const retryFrontend = !pendingResume && Boolean(recoverableFrontendNotice)
  const recover = useCallback(async (trigger: 'manual' | 'startup' = 'manual', inspectTerminal = false): Promise<void> => {
    if (recovering) return
    setRecovering(true)
    let operationId: string | undefined
    try {
      if (session?.kind === 'agent') {
        // A click can arrive between a Store replacement and the next paint.
        // Only continue the operation shown on this button.
        const live = selectedAgentSession(useAppStore.getState().sessions, {
          presentationSessionId: sessionId, hostId: session.hostId, sessionId: session.control.agentSessionId
        })
        if (!live || !sameAgentControl(live.control, session.control) || live.processState !== session.processState) return
        const shownResume = currentUnconfirmedResumeOperation(session)
        const liveResume = currentUnconfirmedResumeOperation(live)
        if (liveResume?.operationId !== shownResume?.operationId ||
            liveResume?.resolution?.operationId !== shownResume?.resolution?.operationId ||
            liveResume?.resolution?.outcome !== shownResume?.resolution?.outcome) return
        if (retryFrontend) {
          const shown = session.terminalFrontend, current = live.terminalFrontend
          if (!shown || !current || current.run.runId !== live.control.run.runId || current.frontendId !== shown.frontendId ||
              current.state !== shown.state || current.initialization?.lifecycleOperationId !== shown.initialization?.lifecycleOperationId) return
          const scope = JSON.stringify([live.control.hostId, live.id, live.control.agentSessionId, live.control.run.runId,
            current.frontendId, current.initialization?.lifecycleOperationId])
          if (frontendRecoveryIntent.current?.scope !== scope) frontendRecoveryIntent.current = { scope, operationId: originalFrontendRecovery(live)?.operationId ?? mintObjectId() }
          operationId = frontendRecoveryIntent.current.operationId
          await recoverSession(sessionId, operationId)
          return
        }
      }
      await recoverSession(sessionId, undefined, { trigger, inspectTerminal })
    } catch (error) {
      useAppStore.getState().reportError(error, session?.kind === 'agent' ? { kind: 'indeterminate', subject: session.control,
        ...(frontendSurface ? { lifecycle: { step: 'resume', subject: session.control, lastProcessState: session.processState,
          ...(operationId ? { operationId } : {}) } as const } : {}) } : undefined)
    } finally { setRecovering(false) }
  }, [recovering, retryFrontend, session, recoverSession, sessionId, frontendSurface])

  const canRetry = projectionPolicy.allowsRecovery && (!continuityNotice || continuityRetryEnabled(continuityNotice))
  const resumeFeedback = useMemo(() => agentControl ? {
    owner: { subject: agentControl }, visible, busy: recovering || refreshing,
    ...(canRetry ? { retry: () => void recover() } : {})
  } : undefined, [agentControl, visible, recovering, refreshing, canRetry, recover])

  async function reopenRetained(): Promise<void> {
    const source = retainedHistory
    if (!projectionPolicy.allowsRecovery || !source || retainedReopenRef.current) return
    const attempt = {}
    const retainedOperationId = retainedUnconfirmedIntent.current ?? pendingReopen?.operationId
    if (pendingReopen && !retainedOperationId) {
      setRetainedReopenError('Core retains an original continue operation, but its correlation is unavailable. Its result remains unknown.')
      setRetainedReopenUnconfirmed(true)
      historyCatalogue.refresh()
      return
    }
    const observeOnly = retainedOperationId !== undefined
    const operationId = retainedOperationId ?? mintObjectId()
    retainedUnconfirmedIntent.current = operationId
    retainedReopenRef.current = attempt
    setRecovering(true)
    try {
      const reopened = await reopenRetiredSession(source, operationId, observeOnly)
      if (retainedReopenRef.current !== attempt) return
      if (reopened) {
        setHistoryOpen(false)
        setRetainedReopenError(null)
        retainedUnconfirmedIntent.current = null
        setRetainedReopenUnconfirmed(false)
      }
    } catch (error) {
      if (retainedReopenRef.current === attempt) {
        // Electron transport failure cannot prove a native launch was not applied. Only the
        // Core's structured disposition authorizes a later, new explicit launch intent.
        const notApplied = error instanceof Error &&
          'controlFailure' in error &&
          (error.controlFailure as { disposition?: unknown } | undefined)?.disposition === 'not_applied'
        if (notApplied) {
          retainedUnconfirmedIntent.current = null
          clearedRetainedIntent.current = operationId
          historyCatalogue.refresh()
        }
        setRetainedReopenUnconfirmed(!notApplied)
        setRetainedReopenError(presentError(error))
      }
    } finally {
      if (retainedReopenRef.current === attempt) {
        retainedReopenRef.current = null
        setRecovering(false)
      }
    }
  }

  // Core owns the durable replacement. Remount only reenters that original intent;
  // this automatic observer never authorizes continuing an uncertain creation.
  useEffect(() => {
    if (!terminalRestarted) return
    if (autoRecoveredRef.current === session.id) return
    autoRecoveredRef.current = session.id
    void recover('startup')
    // recover()/recovering are stable enough; we intentionally key only on the dead-session signal.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.id, terminalRestarted])

  const renderMessageActions = useConversationReactions(sessionId, observationVisible && !readOnly && surfaceKind === 'agent')

  const mailboxReading = useMemo(() => ({
    workspaceRoot: fileContext.workspaceRoot, homeDir: fileContext.homeDir,
    ...(fileContext.kind !== 'unconfirmed' && fileContext.kind !== 'unassigned' ? { openWorkspaceFile: openProjectFile } : {}),
    readPastedImage, openHttpLink: onProseLinkClick, describeSpeaker
  }), [fileContext, openProjectFile, onProseLinkClick, describeSpeaker])
  const composerReview = useMemo(() => createComposerResultReview(sessionId, linkOrigin),
    [sessionId, linkOrigin.workspaceId, linkOrigin.tabGroupId, linkOrigin.tabId, linkOrigin.regionId, linkOrigin.sessionId])

  const acceptedLaunch = pendingLaunch?.created && (!session || session.control.run.runId === pendingLaunch.created.run.runId)
    ? pendingLaunch.created : undefined
  const preSnapshotHost = session ? regionExecutionHost(session, configuredExecutionHost)
    : unobservedReference ? executionHostProjection(unobservedReference.source?.hostId, pendingLaunch?.request?.workspacePath ?? recoveryCandidate?.workspacePath, configuredExecutionHost)
      : pendingLaunch ? executionHostProjection(pendingLaunch.request?.hostId, pendingLaunch.request?.workspacePath, configuredExecutionHost)
      : retainedHistory && (retainedHistory.state === 'retired' || retainedHistory.state === 'deleted') ? executionHostProjection(retainedHistory.hostId, retainedHistory.history?.workspacePath, configuredExecutionHost)
        : executionHostProjection(recoveryCandidate?.hostId, recoveryCandidate?.workspacePath, configuredExecutionHost)
  const sessionHeader = ({ name = agentInputIdentity ?? (session?.kind === 'terminal' ? session.label : surfaceKind === 'terminal' ? 'Terminal' : agentDisplayName({ userName,
    firstPrompt: pendingLaunch?.request?.prompt, promptTitle: nameMetadata?.promptTitle,
    fallbackLabel: recoveryCandidate?.label ?? nameMetadata?.label ?? 'Agent · name unconfirmed',
    providerLabel: connectingExecutor?.label ?? (nameMetadata ? agentProviderLabel(nameMetadata.providerId) : 'Agent') })),
    executorLabel = agentInputExecutor ?? connectingExecutor?.label ?? 'Executor unknown', origin = mailboxOrigin,
    portalTargetId = headerPortalTargetId, displayId = null, headerVisible = visible, onHistory, resultReview }: {
    name?: string; executorLabel?: string; origin?: OpenHttpLinkOrigin; portalTargetId?: string | null; headerVisible?: boolean
    displayId?: string | null; onHistory?: ((trigger?: HTMLButtonElement) => void) | undefined; resultReview?: ReactNode
  } = {}) =>
    <AgentRegionHeader name={name} executorLabel={surfaceKind === 'terminal' ? 'Shell' : executorLabel}
      sessionId={sessionId} sessionKind={surfaceKind} executionHost={preSnapshotHost} deriveControl={agentControl} visible={headerVisible}
      regionId={origin.regionId} readOnly={readOnly} portalTargetId={portalTargetId} onHistory={onHistory} onTakeOver={retainedHistory?.state === 'deleted' ? undefined : takeOverAt(origin, displayId)}
      onPromotion={openDerivedAt(origin, displayId)?.bind(null, 'mote-promotion')}
      onLearn={retainedHistory?.state === 'deleted' || !takeoverOriginal?.hostId ? undefined : openDerivedAt(origin, displayId)?.bind(null, 'pass-on-experience')} onDerived={retainedHistory?.state === 'deleted' ? undefined : openDerivedAt(origin, displayId)}
      recordDetails={!session && retainedHistory && (retainedHistory.state === 'retired' || retainedHistory.state === 'deleted') ? <SessionRecordDetails key={JSON.stringify([retainedHistory.hostId, retainedHistory.agentSessionId])} target={{ hostId: retainedHistory.hostId, agentSessionId: retainedHistory.agentSessionId }} deleted={retainedHistory.state === 'deleted'} onDeleted={historyCatalogue.acceptDeletion} /> : undefined}
      currentConversationActions={currentConversationActions.actionAt(origin, undefined, displayId, () => { setDerivedSelection(null); return false })}
      forkAction={action => currentConversationActions.actionAt(origin, { id: action.id, label: action.label, instruction: action.instruction }, displayId, () => { setDerivedSelection(null); return false })} resultReview={resultReview}
      onRefreshObservation={session?.kind === 'agent' && observationMounted ? () => void refresh(true) : undefined} refreshing={refreshing}
      nativeSession={retainedHistory?.state === 'deleted' ? undefined : session?.kind === 'agent' ? session : recoveryCandidate ? {
        id: recoveryCandidate.agentSessionId, ...projectNativeSourceFacts(recoveryCandidate),
        control: { kind: 'agent', hostId: recoveryCandidate.hostId, agentSessionId: recoveryCandidate.agentSessionId, run: recoveryCandidate.run }
      } : undefined} />
  const presentationHeader = (target: WorkbenchViewTarget, history = false) => {
    const displayId = workbenchSessionStageHostId(target, linkOrigin.regionId!)
    return sessionHeader({ origin: presentationOrigin(target), portalTargetId: target.headerPortalTargetId ?? null, displayId, headerVisible: target.visible !== false,
      onHistory: history && presentationHistory?.displayId !== displayId
        ? trigger => setPresentationHistory({ displayId, trigger: trigger ?? null }) : undefined })
  }
  const launchFailures = pendingLaunch?.projectionFailures ?? []
  const launchNotice = (
    <div className={acceptedLaunch && launchFailures.length > 0 ? 'agent-launch-notice' : 'service-disclosure-home'}>
      <ServiceWindowNotice disclosure={{ scope: JSON.stringify(['local:projection', acceptedLaunch?.hostId ?? session?.hostId,
        sessionId, acceptedLaunch?.run.runId ?? session?.control.run.runId]),
        id: 'projection', cause: JSON.stringify(launchFailures.map(failure => [failure.step, errorIdentity(failure.message)])),
        available: Boolean(pendingLaunch || session) && !pendingAgentRestore, visible }} notice={acceptedLaunch && launchFailures.length > 0 ? {
        kind: session?.processState === 'running' ? 'process-degraded' : 'indeterminate',
        notice: {
          step: `Agent created; ${launchFailures.map(failure => `${failure.step}: ${failure.message}`).join('; ')}`,
          mode: session?.processState === 'running'
            ? 'The confirmed running Session and its input remain available.'
            : 'Creation is confirmed. Process observation and input availability are not yet confirmed.',
          restore: 'Check again to re-read this same Session and Timeline. No new Agent will be created.'
        }
      } : null} summary={{
        step: 'Agent created; projection unconfirmed',
        mode: session?.processState === 'running' ? 'Confirmed Session running; input remains available.'
          : 'Creation confirmed; process and input unconfirmed.',
        restore: 'Check again for this same Session and Timeline.'
      }} actions={!readOnly && session ? <Button type="button" disabled={refreshing}
        onClick={() => { void refresh() }}><ThemeActionRefreshIcon size={12} /> Check again</Button> : null} />
    </div>
  )
  // Lifecycle, recovery and observation remain owned here. Each confirmed display
  // receives the same original status surface even before Activity can be rendered.
  const retainPresentations = (content: (target: WorkbenchViewTarget) => ReactNode, primary: ReactNode): ReactNode => <>
    {surfaceKind === 'agent' && renderPresentationFrame ? presentations.map(target => <SessionActivityPresentation
      key={JSON.stringify([activitySourceKey, target.hostId, target.reference!.displayWorkspaceId, target.reference!.groupId, target.reference!.tabId, linkOrigin.regionId])}
      target={target} regionId={linkOrigin.regionId!} sourceKey={activitySourceKey}
      header={presentationHeader(target)}
      takeoverSurface={takeoverAt(presentationOrigin(target), target.visible !== false, workbenchSessionStageHostId(target, linkOrigin.regionId!))}
      sessionId={sessionId} name={agentInputIdentity ?? userName ?? tabName ?? sessionId}
      executorLabel={agentInputExecutor ?? connectingExecutor?.label ?? 'Executor unknown'}
      executionHost={preSnapshotHost} eligible={false} recovery={content(target)}
      readOnly={readOnly} resourceOrigin={linkOrigin} renderFrame={renderPresentationFrame}
      selectRegion={() => onPresentationSelected?.(target)}
      {...(projectionPolicy.allowsRecovery && session?.kind === 'agent' ? { renderComposer: (pendingLayout: PendingDeliveryLayout) => <ProjectedAgentComposer {...composerExecutionProps} resourceWorkspaceId={fileContext.workspaceId} pendingLayout={pendingLayout} reading={mailboxReading}
        target={target} origin={linkOrigin} reveal={revealMailboxMessage} sessionId={session.id}
        visible={false} {...(tabName ? { tabName } : {})} /> } : {})} />) : null}
    {primary}
  </>
  const connectingComposer = () => <PaneAgentComposer {...composerExecutionProps}
    pendingDeliveryObscured={promotionCoversPrimary} resourceWorkspaceId={fileContext.workspaceId} pendingLayout={pendingLayout}
    reading={mailboxReading} mailboxOrigin={mailboxOrigin} key={sessionId} sessionId={sessionId} visible={visible} disabled {...(tabName ? { tabName } : {})} />
  if (!session && acceptedLaunch && retainedHistory?.state !== 'deleted') {
    const acceptedSurface = <FullPageLoadingSurface scope="region" phase="parked"
        eyebrow="Original Session" title="Session created"
        detail="Creation is confirmed. Current process and input availability are not yet confirmed."
        actions={unobservedActions} supplement={launchNotice}
        details={{ summary: 'Original reference', content: <dl><dt>Session ID</dt><dd>{acceptedLaunch.agentSessionId}</dd></dl> }} />
    return retainPresentations(target => cloneElement(acceptedSurface, { actions: unobservedActionsAt(presentationOrigin(target), workbenchSessionStageHostId(target, linkOrigin.regionId!)) }),
      <PrimarySessionSurface surfaceRef={surfaceRef} mode="unconfirmed" composer={!readOnly ? connectingComposer() : null}>
        {sessionHeader()}
        {takeoverSurface}
        <div className="agent-body">{acceptedSurface}</div>
      </PrimarySessionSurface>)
  }

  if (!session && retainedHistory?.state === 'deleted') {
    const target = { hostId: retainedHistory.hostId, agentSessionId: retainedHistory.agentSessionId }
    return <section ref={surfaceRef} className="agent-surface" data-agent-surface-mode="deleted-record">
      {sessionHeader()}
      <div className="agent-body session-record-deleted" role="status">
        <h3>AgentMux record deleted</h3>
        <p>Core confirmed deletion of this original closed Session record. Its original Tab and Region are kept.</p>
        <p className="muted">Provider originals and Runtime resources remain with their owners. No physical disk recovery is claimed.</p>
        <LocalRetainedInputDetails key={JSON.stringify([target.hostId, target.agentSessionId])} target={target} visible={visible} />
      </div>
    </section>
  }

  // Retirement is Core's terminal fact, not a missing Runtime observation. Its native history
  // needs only a reading reference; never fabricate a Run or an active Agent to make it readable.
  if (!session && retainedHistory?.state === 'retired' && terminalThemeId) {
    const reference = { hostId: retainedHistory.hostId, agentSessionId: retainedHistory.agentSessionId }
    const metadata = retainedHistory.history
    const label = agentDisplayName({ userName: userName ?? tabName, promptTitle: nameMetadata?.promptTitle,
      fallbackLabel: nameMetadata?.label ?? metadata?.executorId ?? 'Agent · name unconfirmed', providerLabel: 'Agent' })
    const providerLabel = metadata ? agentProviderLabel(metadata.providerId) : null
    const executorLabel = metadata ? connectingExecutor?.label ?? metadata.executorId : null
    const identityLabel = providerLabel && executorLabel && providerLabel.toLowerCase() !== executorLabel.toLowerCase()
      ? `${providerLabel} · ${executorLabel}` : providerLabel
    const resumeActionAt = (origin = mailboxOrigin, displayId: string | null = null) => projectionPolicy.allowsRecovery && recoveryActionSource ? <SessionRecoveryActions source={recoveryActionSource} onTakeOver={takeOverAt(origin, displayId)}
      restoring={recovering} restoreIcon={continuationUnconfirmed ? 'action.refresh' : 'action.resume-session'} workingLabel={continuationUnconfirmed ? 'Checking…' : 'Restoring…'} restoreLabel={continuationUnconfirmed ? 'Check original restore' : 'Restore original'} onRestore={() => void reopenRetained()} /> : null
    const reopenCause = retainedReopenError ?? (pendingReopen
      ? pendingReopen.operationId ? 'Core retains the original continue operation. Its result is not yet confirmed.'
        : 'Core retains the original continue operation, but its correlation is unavailable. Its result remains unknown.' : null)
    const reopenNotice = reopenCause ? <ServiceWindowNotice disclosure={{
      scope: JSON.stringify(['retained-reopen', reference.hostId, reference.agentSessionId, retainedHistory.retiredAt]),
      id: 'reopen', cause: reopenCause, visible
    }} title={continuationUnconfirmed ? 'Continuation unconfirmed' : 'Conversation could not be continued'} notice={{ kind: 'indeterminate', notice: {
      step: `Continuing this conversation was not confirmed: ${reopenCause}`,
      mode: 'The original conversation and Region are kept. Its saved history remains readable.',
      restore: continuationUnconfirmed
        ? pendingReopen && !pendingReopen.operationId && !retainedUnconfirmedIntent.current
          ? 'Check again refreshes the Core correlation. Keep reading the original history while its result is unknown.'
          : 'Check again reads the original Core Session and Run. The unconfirmed operation is not resent.'
        : 'Check the Host and current Executor configuration, then explicitly try again. No new message is sent.'
    } }} /> : null
    const retainedConversation = <ActivityView sessionId={sessionId} executionHostId={reference.hostId} capability="complete-events"
          conversationReading={{ reference, identity: JSON.stringify([reference.hostId, reference.agentSessionId]),
            enabled: visible, opened: true, readCaptured: true }}
          renderRecordActions={renderConversationLandmarkAction}
          renderReadingTools={(active, revealLoaded) => <ConversationLandmarkList reference={reference} active={active} reveal={revealLoaded}/>}
          readingAction={resumeActionAt()} readingNotice={reopenNotice ?? <div className="activity-feed__read-notice" role="status">
            {metadata ? `${identityLabel}. This Session is closed; its original conversation remains readable.`
              : 'Core confirmed this Session was closed. Its saved identity is retained.'}</div>}
          workspaceRoot={metadata?.workspacePath ?? ''} homeDir={fileContext.homeDir}
          readPastedImage={readPastedImage} readHistoryResource={readHistoryResource} openWorkspaceFile={openWorkspaceFile}
          openHttpLink={onProseLinkClick} describeSpeaker={describeSpeaker} onReadingSpeakers={onReadingSpeakers} />
    return retainPresentations(target => cloneElement(retainedConversation, { readingAction: resumeActionAt(presentationOrigin(target), workbenchSessionStageHostId(target, linkOrigin.regionId!)), conversationReading: {
      ...retainedConversation.props.conversationReading, enabled: target.visible !== false
    } }), <section ref={surfaceRef} className="agent-surface" data-agent-surface-mode="retained-history">
      {sessionHeader({ name: label, executorLabel: executorLabel ?? providerLabel ?? 'Executor unknown' })}
      {takeoverSurface}
      <div className="agent-body" data-observation-surface="workflow"><div className="agent-terminal-stage">
        {retainedConversation}

      </div></div>
    </section>)
  }

  // A launching Region exists before Core returns its Session snapshot. Keep that handoff
  // neutral; interrupted and exited Sessions use the explicit recovery banners below.
  if (!session || !terminalThemeId) {
    const recovery = pendingLaunch?.requestIssue?.executionRecovery
    const connectingSurface = <ExecutionConnectingSurface key={`connecting:${sessionId}`}
          {...(recovery && mailboxOrigin.tabId && mailboxOrigin.regionId ? { recovery, origin: { tabId: mailboxOrigin.tabId!, regionId: mailboxOrigin.regionId!, agentSessionId: sessionId } } : {})}
          phase={pendingLaunch ? 'launch' : recoveryCandidate && !unobservedIdentity ? 'restore' : 'connect'}
          unknownTerminalCreation={!session && pendingTerminal}
          creationRecovery={storageDiagnostic ? { waiting: creationWaiting, ...(storageCapacity ? { title: storageCapacity.title } : {}), description: <>
            {storageCapacity ? <span>{storageCapacity.instruction}</span> : null}
            {creationWaiting ? 'Your request is kept. It will continue automatically when storage is available.'
              : 'The original request and initial prompt are kept. Check the original creation status.'}
            {currentCreationFeedback?.status === 'woken' ? <span className="session-connecting__status">{currentCreationFeedback.message}</span> : null}
            {unobservedReadError ? <span className="session-connecting__status">Latest check unavailable; see details.</span> : null}
          </> } : legacyExecution.message ? { waiting: false, title: 'Original request status is unconfirmed', description: legacyExecution.message } : undefined}
          surfaceKind={surfaceKind}
          request={pendingLaunch?.request}
          requestIssue={pendingLaunch?.requestIssue}
          executor={connectingExecutor}
          appearance={connectingExecutor?.avatar}
          session={agentControl ?? { hostId: executionHostId ?? '', agentSessionId: sessionId }}
          presentationId={session?.id}
          actions={unobservedActions}
          visible={visible}
        />
    return retainPresentations(target => cloneElement(connectingSurface, { visible: false, actions: unobservedActionsAt(presentationOrigin(target), workbenchSessionStageHostId(target, linkOrigin.regionId!)) }),
      <PrimarySessionSurface surfaceRef={surfaceRef} mode="connecting" composer={!readOnly && surfaceKind === 'agent' ? connectingComposer() : null}>
          {sessionHeader()}
          {takeoverSurface}
          {mailboxOrigin.tabId && mailboxOrigin.regionId ? <SourceCoordinatorRequests active={visible} coordinatorControls={!pendingLaunch} origin={{ tabId: mailboxOrigin.tabId, regionId: mailboxOrigin.regionId }} /> : null}
          <div className="agent-body">{connectingSurface}</div>
        {surfaceKind === 'agent' && !pendingLaunch && historyCatalogue.error ? <ServiceWindowNotice notice={{
          kind: 'indeterminate', notice: { step: `Retained history metadata could not be read: ${historyCatalogue.error}`,
            mode: 'The original Region and Session reference remain visible. Its current state is unconfirmed.',
            restore: 'Check again to read the same Session identity; no Agent will be started.' }
        }} actions={<Button type="button" disabled={historyCatalogue.loading}
          onClick={historyCatalogue.refresh}><ThemeActionRefreshIcon size={12} /> Check again</Button>} /> : null}
      </PrimarySessionSurface>
    )
  }

  const noun = session.kind === 'agent' ? 'Agent' : 'Terminal'
  // 失联分两类，标题也必须分两类：还在重连 vs 已经放弃。判据取自 detail（连接投影写下的那一对
  // SSOT 常量），而不是另起一个状态位——状态位就是 `disconnected`，两类共用它。只认一个标题的话，
  // 抖动预算用尽后的终局会顶着「Reconnecting…」的皮，用户永远不知道该自己动手了。
  const gaveUpReconnecting =
    disconnected && session.status.detail === CONNECTION_UNRECOVERABLE_DETAIL
  const exitNotice = sessionExitPresentation(session)
  const recoveryTitle = pendingResume || noNativeConversation ? continuityNotice!.title : exitNotice?.title ?? recoverableFrontendNotice?.title ?? (continuityNotice
      ? continuityNotice.title
      : gaveUpReconnecting
        ? `Can’t reach this host`
        : disconnected
          ? 'Remote terminal disconnected'
          : exited
            ? `${noun} process exited`
            : `${noun} session unavailable`)
  const recoveryDetail = pendingResume || noNativeConversation ? continuityNotice!.reason : [exitNotice?.detail ?? recoverableFrontendNotice?.detail,
    startNew ? `${continuityNotice!.reason} A new conversation opens beside this Tab.` : continuityNotice ? session.status.detail ?? continuityNotice.reason : undefined].filter(Boolean).join(' ') ||
    humanizeDetail(session.interruptionReason, session.status.detail, exited || missing, session.status.exitReason)

  async function refreshOriginal(): Promise<void> {
    if (refreshing) return
    const source = activitySourceKey
    setRefreshing(true); setOriginalReadError(null)
    try { await refreshSession(sessionId) }
    catch (error) {
      if (currentSourceKey.current === source) setOriginalReadError({ source, message: presentError(error) })
    } finally { setRefreshing(false) }
  }

  async function refresh(observationOnly = false): Promise<void> {
    if (refreshing) return
    setRefreshing(true)
    try {
      if (observationRefreshRef.current) await observationRefreshRef.current()
      else if (observationOnly) reportError(new Error('No terminal observation is mounted in this Region. Open Terminal to refresh its output connection.'))
      else await refreshSession(sessionId)
    } catch { /* The owning Store/Terminal already retains and presents the actual cause. */ }
    finally { setRefreshing(false) }
  }

  // The history notice and the underlying Session share one Core-reasoned action.
  const agentRecoveryControlsAt = (origin = mailboxOrigin, displayId: string | null = null) => !projectionPolicy.allowsRecovery ? (
    <span>Open this Session in its Project to restore it.</span>
  ) : pendingResume ? (
    <div className="session-recovery-actions"><Button type="button" variant="primary" disabled={recovering || refreshing} onClick={() => void recover()}>
      <ThemeActionResumeSessionIcon size={12} /> {recovering || refreshing ? 'Checking…' : continuityNotice!.actionLabel}
    </Button></div>
  ) : recoverableFrontendNotice ? (
    <button type="button" className={frontendSurface ? 'primary-button' : 'small-button'} disabled={recovering || refreshing} onClick={() => void recover()}>
      <ThemeActionResumeSessionIcon size={12} /> {recovering ? 'Checking…' : recoverableFrontendNotice.actionLabel ?? 'Resume'}
    </button>
  ) : recoveryActionSource ? <SessionRecoveryActions source={recoveryActionSource} onTakeOver={takeOverAt(origin, displayId)} restoring={recovering || refreshing} startNew={startNew}
    hideRestore={noNativeConversation}
    workingLabel={refreshing ? 'Re-reading…' : 'Restoring…'}
    restoreIcon={continuityNotice && continuityRefreshEnabled(continuityNotice) ? 'action.refresh' : continuityNotice?.remedy.kind === 'wait' ? 'status.waiting' : 'action.resume-session'}
    restoreDisabled={continuityNotice ? !(continuityRetryEnabled(continuityNotice) || continuityRefreshEnabled(continuityNotice)) : false}
    restoreLabel={continuityNotice && continuityRefreshEnabled(continuityNotice) ? 'Re-read original' : continuityNotice?.remedy.kind === 'wait' ? 'Waiting for operation' : 'Restore original'}
    onRestore={() => { if (continuityNotice && continuityRefreshEnabled(continuityNotice)) void refreshOriginal(); else void recover() }} /> : continuityRefreshEnabled(continuityNotice) ? (
    <Button type="button" disabled={refreshing} onClick={() => void refreshOriginal()}>
      <ThemeActionRefreshIcon size={12} /> {refreshing ? 'Re-reading…' : 'Re-read original'}
    </Button>
  ) : !continuityNotice || continuityRetryEnabled(continuityNotice) ? (
    <Button type="button" disabled={recovering} onClick={() => void recover()}>
      <ThemeActionResumeSessionIcon size={12} /> {recovering ? 'Resuming…' : 'Resume'}
    </Button>
  ) : null
  const originalReadNotice = originalReadError?.source === activitySourceKey ? <ServiceWindowNotice notice={{ kind: 'indeterminate', notice: {
    step: 'Original Session recheck failed', mode: originalReadError.message,
    restore: 'Re-read original to check again. Your Session and draft are kept.'
  } }} /> : null
  const identityNotice = !pendingResume && !startNew && (exitNotice || frontendSurface) && continuityNotice ? <ServiceWindowNotice notice={{ kind: 'indeterminate', notice: {
    step: continuityNotice.title, mode: session.status.detail ?? continuityNotice.reason,
    restore: continuityNotice.remedy.kind === 'refresh' ? 'Re-read original checks again without restarting the Agent or resending messages.' : 'Recovery remains a separate explicit action.'
  } }} /> : null
  const frontendObservationCause = originalReadError?.source === activitySourceKey ? originalReadError.message
    : frontendNotice?.diagnostic ?? (session.kind === 'agent' ? session.terminalFrontend?.message ?? frontendNotice?.detail : frontendNotice?.detail)
  const frontendObservation = frontendNotice?.kind === 'unknown' || frontendNotice?.kind === 'connecting'
    ? { kind: 'indeterminate' as const, notice: {
        step: frontendObservationCause ?? frontendNotice.title,
        mode: frontendNotice.kind === 'connecting'
          ? 'The original Run is running. Existing input paths are retained while its terminal connects.'
          : 'The last Run observation is running. Existing terminal and input paths are retained; the frontend connection state is unknown.',
        restore: frontendNotice.detail
      } } : null
  const frontendSection = frontendObservation && frontendNotice ? {
    scope: JSON.stringify(['frontend-observation', session.control.hostId, session.id, session.control.run.runId]),
    title: frontendNotice.title,
    item: { id: 'frontend-observation', cause: frontendObservationCause ?? frontendNotice.detail, notice: frontendObservation },
    details: <ServiceWindowNotice notice={frontendObservation} />,
    actions: projectionPolicy.allowsRecovery ? <Button type="button" disabled={refreshing}
      onClick={() => void refreshOriginal()}><ThemeActionRefreshIcon size={12} /> {refreshing ? 'Checking…' : 'Refresh observation'}</Button> : undefined
  } : undefined
  const readOriginalOutputAction = <Button type="button"
    onClick={() => { setRetainedOutputKey(readingRetainedOutput ? null : activitySourceKey); setHistoryOpen(false); useAppStore.getState().setViewMode(sessionId, 'terminal') }}>
    {readingRetainedOutput ? 'Back to recovery' : 'Read original output'}
  </Button>
  const agentRecoveryActionAt = (origin = mailboxOrigin, displayId: string | null = null) => <>{agentRecoveryControlsAt(origin, displayId)}{session.kind === 'agent' && runEndedByRuntimeRestart(session) ? <AgentCloseAction session={session} /> : null}{needsSessionSurface && (!pendingResume || readingRetainedOutput) ? readOriginalOutputAction : null}{!pendingResume && recoverableFrontendNotice?.actionDetail ? <p className="session-startup-action-detail">{recoverableFrontendNotice.actionDetail}</p> : null}</>
  const agentRecoveryAction = agentRecoveryActionAt()
  const coreRestorePresentation = session.kind === 'agent' ? agentContinuityPresentation(session) : null
  const frontendOperation = session.kind === 'agent' && frontendSurface
    ? session.continuityOperations?.[frontendRecoveryIntent.current?.operationId ?? ''] ?? session.continuity : undefined
  const frontendRecovery = frontendOperation?.agentSessionId === session.id &&
    (frontendOperation.newRun ?? frontendOperation.previousRun).runId === session.control.run.runId ? frontendOperation : undefined
  const recoveryOperation = session.kind === 'agent' && exited ? currentRunRecoveryOperation(session) : frontendRecovery
  const recoveryJoin = session.kind === 'agent' && recoveryOperation ? currentContinuitySupervision(session) : null
  const recoverySupervision = recoveryJoin?.attempt.operationId === recoveryOperation?.operationId ? recoveryJoin?.root.supervision : undefined
  const restoreFailed = !noNativeConversation && (continuityNotice || session.status.state === 'error' && coreRestorePresentation?.kind !== 'unconfirmed')
  const restorePresentation = pendingResume ? { phase: recovering ? 'recovering' as const : 'parked' as const,
    title: recovering ? 'Checking recovery' : continuityNotice!.title, detail: continuityNotice!.reason } : coreRestorePresentation?.kind === 'restoring' ? { ...coreRestorePresentation, phase: 'recovering' as const } : pendingAgentRestore ? {
    phase: recovering ? 'recovering' as const : restoreFailed ? 'failed' as const : 'parked' as const,
    title: recovering ? 'Restoring your session' : noNativeConversation ? continuityNotice!.title : exitNotice?.title ?? (continuityNotice ? continuityNotice.title
      : restoreFailed ? recoveryTitle
        : coreRestorePresentation?.title ?? (exited ? 'Agent process exited' : 'Session state unconfirmed')),
    detail: startNew ? recoveryDetail : exitNotice?.detail ?? (continuityNotice ? session.status.detail ?? continuityNotice.reason : undefined) ?? (restoreFailed
      ? humanizeDetail(session.interruptionReason, session.status.detail, exited, session.status.exitReason)
      : coreRestorePresentation?.detail ?? (exited && !session.runUnobserved
        ? humanizeDetail(session.interruptionReason, session.status.detail, exited, session.status.exitReason)
        : 'The saved Session is retained. Its process state is not yet confirmed.'))
  } : null
  // Retained output has the same Run observation as the recovery stage and History.
  const unobservedOutput = terminalUnobserved ? {
    title: 'Terminal state unconfirmed',
    detail: 'The original terminal is kept. Check its current state before restarting it.'
  } : readingRetainedOutput && session.runUnobserved && !continuityNotice ? restorePresentation : null
  const bannerDisconnected = disconnected || Boolean(frontendNotice || unobservedOutput)
  const bannerFailed = !frontendNotice && !unobservedOutput && session.status.state === 'error'
  const hasAgentComposer = projectionPolicy.allowsRecovery && surfaceKind === 'agent' && session.kind === 'agent'
  const quoteBack: ConversationQuoteBack | undefined = hasAgentComposer && session.forkedFrom ? {
    available: selection => forkAnswerDraftOwner(useAppStore.getState().sessions, session, selection) !== null,
    append: selection => {
      const owner = forkAnswerDraftOwner(useAppStore.getState().sessions, session, selection)
      if (!owner) return false
      appendAgentComposerDraft(owner, formatForkAnswerQuote(selection.quote))
      return true
    }
  } : undefined
  const activityShown = historyOpen || inlineHistory || viewMode !== 'terminal' && canReadConversation
  const activityRevealPending = revealRequest?.displayId === null
  const activityObservation = session.kind === 'agent' ? observeAgentSession(session, Date.now()) : undefined
  const mainActivity = activityObservation?.mainSession
  const conversationReading = session.kind === 'agent' ? {
    reference: session.control, identity: activitySourceKey, nativeSourceFacts, enabled: visible && (activityShown || activityRevealPending),
    ...(mainActivity?.semantic === 'active' && mainActivity.nativeTurnId && !session.runUnobserved && !nativeSourceUnconfirmed(session)
      ? { workingTurnId: mainActivity.nativeTurnId } : {}),
    consumer: { runId: session.control.run.runId, ...(linkOrigin.regionId ? { regionId: linkOrigin.regionId } : {}),
      visible, activityShown, viewMode },
    opened: historyOpen || inlineHistory,
    ...(!inlineHistory && historyOpen ? { onClose: closeHistory, returnLabel: pendingAgentRestore ? 'Session' : viewMode === 'terminal' ? 'Terminal' : 'Activity' } : {})
  } : undefined
  // Retain only the displayed content. Each host receives the current reading controls separately.
  const activityProps: Omit<ComponentProps<typeof ActivityView>, 'conversationReading'> = {
    sessionId: session.kind === 'agent' ? session.control.agentSessionId : session.id, onReadingSpeakers, inspectLoadedProse: true,
    ...(session.kind === 'agent' ? { executionHostId: session.control.hostId } : {}),
    ...(restorePresentation ? { readingNotice: <div className="activity-feed__read-notice" role="status"><strong>{restorePresentation.title}</strong><span>{restorePresentation.detail}</span></div> } : {}),
    ...(!restorePresentation && recoverableFrontendNotice ? { readingNotice: <div className="activity-feed__read-notice" role="status"><strong>{recoverableFrontendNotice.title}</strong><span>{recoverableFrontendNotice.detail}</span></div> } : {}),
    ...(pendingAgentRestore || recoverableFrontendNotice ? { readingAction: agentRecoveryAction } : {}),
    capability: session.kind === 'agent' ? activityCapability(session) : 'unavailable',
    displayState: session.status.state, activitySemantic: activityObservation?.semantic ?? 'unsupported',
    workspaceRoot: fileContext.workspaceRoot, homeDir: fileContext.homeDir,
    fileReferenceNotice,
    ...(fileContext.kind !== 'unconfirmed' && fileContext.kind !== 'unassigned' ? { openWorkspaceFile: openProjectFile } : {}),
    readPastedImage, readHistoryResource, openHttpLink: onProseLinkClick,
    ...(hasAgentComposer ? { onSelectAnnotation: selectAnnotation } : {}), describeSpeaker,
    moteConversation: moteOwner !== null,
    moteMainService: Boolean(moteWorkface?.mainService && moteWorkface.bodyVisible && moteWorkface.section === 'discussion' &&
      session.kind === 'agent' && moteWorkface.mainService.hostId === session.control.hostId && moteWorkface.mainService.agentSessionId === session.control.agentSessionId &&
      moteWorkface.mainService.runId === session.control.run.runId), renderMessageActions,
    ...(hasAgentComposer && !readOnly && !moteOwner ? { deriveAgent: {
      hostId: session.control.hostId, sid: session.control.agentSessionId, contextId: session.id, name: agentInputIdentity!
    } } : {}),
    ...(session.kind === 'agent' ? { renderRecordActions: renderConversationLandmarkAction,
      renderReadingTools: (active: boolean) => <ConversationLandmarkList reference={session.control} active={active} reveal={(reference, routeHostId) => revealConversationItem(reference, undefined, undefined, undefined, routeHostId)}/> } : {}),
    ...(hasAgentComposer ? { questionReplyRoute: session.capabilities.asyncQuestionReply,
      questionReplyTarget: !nativeSourceUnconfirmed(session) && session.nativeHandle?.kind === 'provider' ? {
        source: { providerId: session.nativeHandle.providerId, nativeSessionId: session.nativeHandle.sessionId }, run: session.control.run
      } : undefined,
      questionDraftNotice: questionSaveWarning ? `Draft save unconfirmed. Your latest edits are kept in this running app; copy them before closing. ${questionSaveWarning}` : undefined,
      questionReplyContext: JSON.stringify([session.control.hostId, session.id, session.control.run.runId]),
      onOpenQuestionTerminal: openTerminal,
      questionReplyDraft: target => questionDrafts?.[questionReplyKey(sessionId, target)],
      onQuestionReply: input => sendConversationQuestionReply(session.control, input, moteInputSource(session.id, mailboxOrigin)),
      onQuestionDraftChange: (target, answers) => editConversationQuestionDraft(session.control, target, answers),
      questionReplyState: target => desktopQuestionReplyState(questionReplies, sessionId, target) } : {})
  }
  // Covering/hiding a location freezes that location's already-presented elements.
  if (session.kind === 'agent' && visible && (activityShown || activityRevealPending)) {
    activityLifetime.current.opened = true
    activityContent.current = activityProps
  }
  const presentedActivity = activityContent.current && <ActivityView {...activityContent.current}
    {...(conversationReading ? { conversationReading } : {})}
    activitySemantic={activityProps.activitySemantic ?? 'unknown'}
    revealRequest={revealRequest?.displayId === null ? revealRequest : null} />
  const resultReview = session.kind === 'agent'
    ? <SessionResultReview sessionId={sessionId} origin={linkOrigin} visible={visible} surfaceAnchor={resultSurfaceAnchor} />
    : null
  const frontendDiagnostic = frontendSurface && frontendNotice.diagnostic ? <div className="session-frontend-diagnostic">
    <span>{frontendNotice.kind === 'initialization' ? 'Startup diagnostic' : 'Terminal diagnostic'}</span><pre>{frontendNotice.diagnostic}</pre>
  </div> : null

  const creationFailure = session.kind === 'agent' && session.creation?.createdRun?.runId === session.control.run.runId ? session.creation.failure : undefined
  const retainedDetailsAt = (origin = mailboxOrigin, displayId: string | null = null) => <><dl>
                  {pendingResume ? <><dt>Previous process</dt><dd>{exitNotice?.detail ?? session.status.detail ?? 'Original process observation is retained.'}</dd><dt>Original observation</dt><dd>{pendingResume.error || pendingResume.errorCode ? [pendingResume.errorCode, pendingResume.error].filter(Boolean).join(': ') : session.status.detail ?? 'Recovery remains unconfirmed.'}</dd></> : null}
                  <dt>Session</dt><dd>{session.label}</dd>
                  <dt>Session ID</dt><dd>{session.id}</dd>
                  <dt>Retained Run</dt><dd>{session.control.run.runId}</dd>
                  {creationFailure ? <><dt>Startup failure</dt><dd>{creationFailure.message}</dd></> : null}
                  {frontendSurface && session.kind === 'agent' ? <>{session.terminalFrontend?.exitCode !== undefined ? <><dt>Terminal exit code</dt><dd>{session.terminalFrontend.exitCode}</dd></> : null}
                    {session.terminalFrontend?.initialization ? <><dt>Initialization</dt><dd>{session.terminalFrontend.initialization.phase}</dd>
                    <dt>Startup operation</dt><dd>{session.terminalFrontend.initialization.lifecycleOperationId}</dd>
                    {session.terminalFrontend.initialization.failure ? <><dt>Startup step</dt><dd>{session.terminalFrontend.initialization.failure.step}</dd>
                      {session.terminalFrontend.initialization.failure.code !== undefined ? <><dt>Diagnostic code</dt><dd>{session.terminalFrontend.initialization.failure.code}</dd></> : null}</> : null}</> : null}
                    <dt>Backend state</dt><dd>{session.terminalFrontend?.backendState}</dd>
                    <dt>Native conversation</dt><dd>{session.terminalFrontend?.initialization?.native.state === 'not-created' ? 'Not created' : session.terminalFrontend?.initialization?.native.state === 'confirmed' ? session.terminalFrontend.initialization.native.sessionId : session.nativeHandle?.kind === 'provider' ? session.nativeHandle.sessionId : 'Unknown'}</dd></> : null}
                  {recoveryOperation ? <><dt>Recovery operation</dt><dd>{recoveryOperation.operationId}</dd>
                    <dt>Recovery status</dt><dd>{recoveryOperation.kind} · {recoveryOperation.reason}</dd>
                    {recoverySupervision ? <><dt>Recovery phase</dt><dd>{recoverySupervision.phase}</dd>
                      <dt>Recovery attempts</dt><dd>{recoverySupervision.attemptCount} of {recoverySupervision.attemptLimit}</dd></> : null}
                    <dt>Recovery details</dt><dd>{recoveryOperation.error?.trim() || 'The recovery attempt did not report a specific cause. Read the original output for details.'}</dd></> : null}
                </dl>{pendingResume && projectionPolicy.allowsRecovery ? <>
                  {recoveryActionSource ? <SessionRecoveryActions source={recoveryActionSource} restoring={recovering || refreshing} hideRestore onRestore={() => void recover()} onTakeOver={takeOverAt(origin, displayId)} /> : null}
                  {needsSessionSurface ? readOriginalOutputAction : null}
                </> : null}</>

  const restoreSurface = <FullPageLoadingSurface scope="region" phase={pendingResume ? restorePresentation!.phase : frontendSurface ? frontendNotice.phase ?? 'parked' : restorePresentation?.phase ?? 'parked'} eyebrow="Session retained"
                {...(frontendSurface && frontendNotice.kind === 'detached' && frontendNotice.phase === 'failed' ? { className: 'session-frontend-exit' } : {})}
                visible={visible && !historyOpen}
                title={!recovering && recoveryStorage ? recoveryStorage.title
                  : pendingResume ? restorePresentation!.title : frontendSurface ? frontendNotice.title : restorePresentation?.title ?? 'Session state unconfirmed'}
                description={recoveryStorage ? `${recoveryStorage.instruction}${pendingResume && projectionPolicy.allowsRecovery ? ' Then choose Continue original.' : ''}`
                  : noNativeConversation ? continuityNotice!.reason : !pendingResume && frontendSurface ? frontendNotice.description : undefined}
                detail={noNativeConversation ? '' : pendingResume ? restorePresentation!.detail : frontendSurface ? frontendNotice.surfaceDetail ?? frontendNotice.detail : restorePresentation?.detail ?? 'The saved Session is retained. Its process state is not yet confirmed.'}
                actions={!historyOpen ? agentRecoveryAction : null}
                supplement={<>{frontendDiagnostic}{identityNotice}{originalReadNotice}{session.kind === 'agent' && !frontendSurface ? <SessionRecap session={session.control} presentationId={session.id} visible={visible && !historyOpen} context /> : null}</>}
                details={{ summary: frontendSurface ? frontendNotice.kind === 'initialization' ? 'Session and startup details' : 'Session and failure details' : 'Retained session', content: retainedDetailsAt() }} />

  const terminalNoticeSurface = viewMode === 'terminal' && !historyOpen && !inlineHistory &&
    ((!frontendSurface && !pendingAgentRestore) || readingRetainedOutput)
  const deferTerminalHistory = session.kind === 'terminal' && exited && !session.runUnobserved &&
    !visible && !terminalLifetime.current.opened
  const nativeRepairReceipt = visible && projectionPolicy.allowsRecovery && session.kind === 'agent' &&
    session.control.hostId === 'local' && linkOrigin.tabId && linkOrigin.regionId
    ? <NativeRuntimeRepairAction key={`native-repair:${activitySourceKey}`} tabId={linkOrigin.tabId} regionId={linkOrigin.regionId}
      agentSessionId={session.control.agentSessionId} receiptOnly /> : null

  const secondaryReaders: ReactNode[] = []
  if (session.kind === 'agent' && renderPresentationFrame) for (const target of presentations) {
    const displayId = workbenchSessionStageHostId(target, linkOrigin.regionId!)
    const origin = presentationOrigin(target)
    secondaryReaders.push(<SessionActivityPresentation
      key={JSON.stringify([activitySourceKey, target.hostId, target.reference!.displayWorkspaceId, target.reference!.groupId, target.reference!.tabId, linkOrigin.regionId])}
      target={target} regionId={linkOrigin.regionId!} sourceKey={activitySourceKey}
      header={presentationHeader(target, true)}
      historyOpen={presentationHistory?.displayId === displayId}
      historyReturnTrigger={presentationHistory?.trigger} onCloseHistory={() => setPresentationHistory(null)}
      historyReturnLabel={viewMode === 'terminal' ? 'Session' : 'Activity'}
      takeoverSurface={takeoverAt(origin, target.visible !== false, displayId)}
      sessionId={session.id} name={agentInputIdentity!} executorLabel={agentInputExecutor!}
      executionHost={regionExecutionHost(session, configuredExecutionHost)}
      activity={{ ...activityProps, ...(conversationReading ? { conversationReading } : {}),
        onQuestionReply: input => sendConversationQuestionReply(session.control, input, moteInputSource(session.id, origin)),
        renderReadingTools: active => <ConversationLandmarkList reference={session.control} active={active} reveal={(reference, routeHostId) => revealConversationItem(reference, target, undefined, undefined, routeHostId)}/>,
        revealRequest: revealRequest?.displayId === displayId ? revealRequest : null }}
      eligible={presentationHistory?.displayId === displayId || viewMode !== 'terminal' && canReadConversation}
      recovery={pendingAgentRestore && !moteHistoryReading ? cloneElement(restoreSurface, { visible: target.visible !== false, supplement: null, actions: agentRecoveryActionAt(origin, displayId), details: { ...restoreSurface.props.details, content: retainedDetailsAt(origin, displayId) } }) : undefined}
      readOnly={readOnly} resourceOrigin={linkOrigin}
      {...(hasAgentComposer ? { onAnnotate: annotateMessage } : {})}
      sideQuestion={hasAgentComposer ? currentConversationActions.sideQuestionAt(origin, displayId) : undefined}
      quoteBack={quoteBack}
      renderFrame={renderPresentationFrame} selectRegion={() => onPresentationSelected?.(target)}
      {...(hasAgentComposer ? { renderComposer: (pendingLayout: PendingDeliveryLayout) => <ProjectedAgentComposer {...composerExecutionProps} aboveInput={COMPOSER_PROCESS_DOCK} resourceWorkspaceId={fileContext.workspaceId} pendingLayout={pendingLayout} reading={mailboxReading} target={target} origin={linkOrigin} reveal={revealMailboxMessage} sessionId={session.id}
        pendingDeliveryObscured={promotionCovers(origin, displayId)}
        visible={target.visible !== false} projectedReaderVisible={viewMode !== 'terminal' && canReadConversation}
        {...(tabName ? { tabName } : {})} /> } : {})}
    />)
  }
  return (
    <>
    {secondaryReaders}
    <PrimarySessionSurface surfaceRef={surfaceRef} mode={session.kind === 'agent' ? viewMode : 'terminal'}
      composer={hasAgentComposer && session.kind === 'agent'
        ? <PaneAgentComposer {...composerExecutionProps} pendingDeliveryObscured={promotionCoversPrimary} aboveInput={COMPOSER_PROCESS_DOCK}
          resourceWorkspaceId={fileContext.workspaceId} pendingLayout={pendingLayout} reading={mailboxReading}
          mailboxOrigin={mailboxOrigin} onRevealMessage={revealMailboxMessage} onOpenTerminal={openTerminal}
          key={sessionId} sessionId={session.id} resultReview={composerReview} visible={visible} {...(tabName ? { tabName } : {})} />
        : null}
    >
      {sessionHeader({
        onHistory: session.kind === 'agent' && !historyOpen && !inlineHistory ? () => openHistory() : undefined,
        resultReview: session.kind === 'agent' && !hasAgentComposer ? resultReview : null
      })}
      {takeoverSurface}
      {launchNotice}
      {nativeRepairReceipt}
      <ContinuitySupervisionNotice session={session.kind === 'agent' ? session : null} readOnly={!projectionPolicy.allowsRecovery} frontend={frontendSection}>
      {resumeFeedback && !terminalNoticeSurface ? <AgentLifecycleFeedback {...resumeFeedback}
        {...(observationMounted ? { refreshObservation: () => void refresh(true) } : {})} /> : null}
      {session.kind === 'agent' && session.toolExecution ? <AgentToolExecutionNotice session={session} visible={visible} /> : null}
      {session.kind === 'agent' && mailboxOrigin.tabId && mailboxOrigin.regionId ? <SourceCoordinatorRequests active={visible} coordinatorControls={!pendingLaunch} origin={{ tabId: mailboxOrigin.tabId, regionId: mailboxOrigin.regionId }} /> : null}
      <div ref={bodyRef} className="agent-body" data-pending-interaction={session.kind === 'agent' && session.pendingInteraction ? '' : undefined} style={{ anchorName: resultSurfaceAnchor }} data-observation-surface={session.kind === 'agent' && activityShown ? 'workflow' : undefined}>
        <div className="agent-terminal-stage">
          {!deferTerminalHistory && (session.kind === 'terminal' || viewMode === 'terminal' || needsSessionSurface || terminalLifetime.current.opened) ? (
            <div hidden={session.kind === 'agent' && (historyOpen || inlineHistory || viewMode !== 'terminal' && canReadConversation)}
              ref={element => { if (element && !pendingAgentRestore && (!frontendSurface || readingRetainedOutput) && (session.kind === 'terminal' || viewMode === 'terminal')) terminalLifetime.current.opened = true }}
              inert={historyOpen || session.kind === 'agent' && viewMode !== 'terminal' && canReadConversation} style={{ height: '100%' }}>
            {frontendSurface && !readingRetainedOutput ? restoreSurface : null}
            {pendingAgentRestore && !readingRetainedOutput ? (inlineHistory ? null :
              restoreSurface
            ) : (
              <div hidden={frontendSurface && !readingRetainedOutput} style={{ height: '100%' }}>
              {!frontendSurface || readingRetainedOutput || terminalLifetime.current.opened ? <TerminalView
                session={session}
                autoFocus={!frontendSurface && !readingRetainedOutput && autoFocus && visible && !historyOpen && viewMode === 'terminal'}
                themeId={terminalThemeId}
                fontSize={terminalFontSize}
                interactiveResize={!readingRetainedOutput && projectionPolicy.interactiveResize && interactiveResize}
                visible={visible && terminalNoticeSurface}
                readOnly={frontendSurface || readingRetainedOutput || !projectionPolicy.acceptsInput}
                linkOrigin={terminalOrigin}
                onObservationRefresh={bindObservationRefresh}
                {...(resumeFeedback && terminalNoticeSurface ? { resumeFeedback } : {})}
              /> : null}
              </div>
            )
            }</div>
          ) : null}
          {session.kind === 'terminal' && session.terminalRecovery ? <TerminalRecoveryNotice
            session={session} recovery={session.terminalRecovery} visible={visible} busy={recovering}
            onRecover={projectionPolicy.allowsRecovery ? inspect => void recover('manual', inspect) : undefined} /> : null}
          {(disconnected || missing || exited || recoverableFrontendNotice) && (!needsSessionSurface || readingRetainedOutput) &&
            !(session.kind === 'terminal' && session.terminalRecovery?.kind === 'pending' && !disconnected) ? (
            <div className={sessionRecoveryClassName(sessionRecoveryState({ disconnected: bannerDisconnected, exited: exited || runEndedByRuntimeRestart(session), failed: bannerFailed }))} role="status" aria-live="polite">
              <span className="terminal-recovery__icon">
                {refreshing || recovering ? <ThemeStatusLoadingIcon animation="spin" size={16} /> : bannerFailed ? <ThemeStatusWarningIcon size={16} /> : bannerDisconnected || missing ? <ThemeStatusHostUnavailableIcon size={16} /> : <ThemeActionStopIcon size={16} />}
              </span>
              <div>
                <strong>{unobservedOutput?.title ?? recoveryTitle}</strong>
                <span>{unobservedOutput?.detail ?? recoveryDetail}</span>
                {identityNotice}{originalReadNotice}
              </div>
              <div className={`terminal-recovery__actions${frontendSurface && frontendNotice.kind === 'detached' && frontendNotice.phase === 'failed' ? ' session-frontend-exit__actions' : ''}`}>
                {!projectionPolicy.allowsRecovery ? (
                  <span className="terminal-recovery__readonly">Open this Session in its Project to recover it.</span>
                ) : session.kind === 'terminal' ? (
                  disconnected || terminalUnobserved ? (
                    <Button type="button" disabled={refreshing} onClick={() => void (terminalUnobserved ? refreshOriginal() : refresh())}>
                      <ThemeActionRefreshIcon size={12} /> {refreshing ? 'Checking…' : 'Check again'}
                    </Button>
                  ) : (
                    // The PTY is gone for good — relaunch a fresh terminal in the same cwd.
                    <Button type="button" disabled={recovering} onClick={() => void recover()}>
                      <ThemeActionRestartTerminalIcon size={12} /> {recovering ? 'Restarting…' : 'Restart terminal'}
                    </Button>
                  )
                ) : agentRecoveryAction}
              </div>
            </div>
          ) : null}
          {session.kind === 'agent' && (activityLifetime.current.opened || activityShown) ? (
            <div hidden={!activityShown} inert={!activityShown} style={{ height: '100%' }}>
              {presentedActivity}
            </div>
          ) : null}
        </div>
        {session.kind === 'agent' && session.pendingInteraction ? (
          <div ref={interactionSourceRef} className="agent-interaction-source">
          <AgentInteractionCard surfaceRef={interactionRef} foldablePermission
            key={JSON.stringify([session.hostId, session.id, session.control.run.runId, session.pendingInteraction.id])}
            request={session.pendingInteraction}
            readOnly={!hasAgentComposer}
            responseUnavailableReason={session.interactionResponseUnavailableReason}
            sourceNotice={nativeSourceUnconfirmed(session) ? 'This request belongs to the retained native source, which is pending confirmation.' : undefined}
            {...(hasAgentComposer ? { onOpenTerminal: openTerminal } : {})}
            // A pending request outlives the process that asked it, so the card must go inert on the
            // same terms as the composer below it — otherwise a dead Run still shows live buttons and
            // answering it fails on a Run that can no longer accept input.
            disabled={!visible || session.processState !== 'running' || session.status.state === 'disconnected' || Boolean(session.pendingInteraction.evidence.run && session.pendingInteraction.evidence.run.runId !== session.control.run.runId)}
            getMoteSource={() => moteInputSource(session.id, mailboxOrigin)}
            renderReceipt={receipt => receipt.moteObservationId ? <MoteInputReceipt reference={session.control} observationId={receipt.moteObservationId} /> : null}
            onInspect={async operationId => await useAppStore.getState().inspectInteraction(session.id, operationId)}
            onRespond={async (response, intent) => await respondInteraction(session.id, response, intent)}
          />
          </div>
          ) : null}
      </div>
      </ContinuitySupervisionNotice>
      <OpenDestinationPopover
        request={linkRequest}
        canSplit={canSplit}
        onDismiss={linkOpening.dismiss}
        onSelect={onProseLinkSelect}
      />
      <ConversationAnnotationNote ref={annotationNoteRef} sessionId={sessionId} regionRef={surfaceRef}
        origin={mailboxOrigin} sideQuestion={hasAgentComposer ? currentConversationActions.sideQuestionAt(mailboxOrigin) : undefined} quoteBack={quoteBack}
        active={visible && hasAgentComposer && (historyOpen || inlineHistory || viewMode === 'activity')}
        {...(hasAgentComposer ? { onAnnotate: annotateMessage } : {})} />
    </PrimarySessionSurface>
    </>
  )
}
