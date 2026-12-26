import { timelineInputVersion } from '../lib/session-timeline-patch'
import { useWorkbenchBrowserPresentation } from '../lib/workbench-presentation'
import { observeAgentInputComposition } from '../lib/agent-closeout-input'
import { MoteWorkfaceContext } from '../lib/mote-workface'
import { useMoteDialogueView } from '../lib/mote-dialogue-view'
import { moteInputSource } from '../lib/mote-input-source'
import { registerDesktopComposerInput, type DesktopComposerInputOwner } from '../lib/desktop-presentation'
import type { PendingDeliveryLayout } from '../lib/pending-delivery-layout'
import { useWorkbenchWindowDocument } from '../lib/workbench-document'
import { useObservedAppStore, useObservedConsumerCommit, type RetainedConsumerScope } from '../lib/use-observed-app-store'
import { reportMessageDeliveryDiagnostics } from '../lib/message-delivery-diagnostics'
import { publishedScratchTopicPaths, publishedTopicDirectory, scratchTopicsForConfig } from '../lib/scratch-topic-snapshots'
import { NativeConfigurationPicker, PosturePicker } from './PosturePicker'
import { useAgentNativeConfiguration } from '../lib/use-agent-native-configuration'
import { createFirstPromptSelector, createSessionViewModeSelector, createSessionWorkfaceSelector, sessionPresentationSettings, sessionProviderCatalogEntry } from '../lib/session-presentation'
import type { SessionViewMode } from '../lib/session-state'
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { ComposerInsertionHandle } from '@agentmux/client-ui/composer-insertion'
import { AgentContextUsage } from './AgentContextUsage'
import { SemanticIcon } from './semantic-icons'
import { AgentComposerTools } from './AgentComposerTools'
import type { AppConfig, ComposerShortcut, SessionSnapshot, WorkspaceRecord } from '../../../shared/contracts'
import { configValuesEqual } from '../../../shared/config-edit'
import type { AgentCatalogEntry } from '@agentmux/core'
import { postureChoice } from '@agentmux/core/agent-posture'
import { sameMoteDefaultConversation } from '@agentmux/core/mote-preferences'
import type { SpaceMountMemberTarget } from '../../../shared/space-mount'
import { SCRATCH_WORKSPACE_ID, isScratchTopicId, scratchTopicDirectoryName, scratchTopicIdFromWorkspacePath, scratchWorkspaceFilePath,
  workspaceOwnsSessionPath, type ScratchTopicSnapshot } from '@agentmux/host/mote-model'
import { sessionResourceContext } from '../lib/session-resource-context'
import { openMemberComposerFile, type memberComposerProject } from '../lib/source-files-discovery'
import { api } from '../lib/api'
import { useComposerAttachments, type ComposerImageRetention } from '../lib/use-composer-attachments'
import { ComposerFileReferences } from './ComposerFileReferences'
import { expandComposerInput, expandSemanticReferences, type ComposerSemanticReference } from '@agentmux/client-ui/composer-semantic-reference'
import { useComposerCandidates, skillComposerSuggestion } from '../lib/use-composer-candidates'
import { composerSubmitMode, SEND_AFTER_REQUEST_ENDS } from '../lib/composer-submit-mode'
import { interactionNativeComposerBinding } from '../lib/interaction-native-composer-binding'
import {
  caretAtFirstLine,
  caretAtLastLine,
  historyForSession
} from '../lib/composer-history'
import { ComposerResubmitGuard } from '../lib/composer-resubmit-guard'
import { needsInputReceipt } from '../lib/owned-input-wait'
import { memberQueueNeedsObservation, observeMemberQueue, wakeMemberQueue, observeVisibleInputReceipts, editedThreadDraftOperation, useAppStore, agentSteerCanCancel, agentSteerCanEdit, queuedInteractionBinding, agentSteerImageDraftRef, agentInputIntakeWait, agentSteerExecution, originalMoteRecoveryNotSent, type AgentSteerQueueEntry } from '../store'
import { originalInputDeliveryConfirmed, originalInputIsInspectionOnly } from '@agentmux/core/input-receipt-projection'
import { steerEntryTargetsRun, steerEntryWakesItself, steerQueueCanEverDrain } from '../lib/agent-steer-queue-drain'
import { copyTextToClipboard } from '../lib/clipboard-copy'
import { AgentComposer, type AgentComposerProps } from '@agentmux/client-ui/components/AgentComposer'
import { ComposerSource, type ComposerConnection, type SubmitFrozenComposerInput } from '@agentmux/client-ui/components/ComposerHost'
import { moteComposerSessionKey } from './MoteComposer'
import { moteRolloverStart } from '../lib/mote-main-rollover'
import { useLauncherState } from '../lib/launcher-state'
import { AgentIdentity } from './AgentIdentity'
import { ComposerFollowUps } from '@agentmux/client-ui/components/ComposerFollowUps'
import { useConversationContentReady } from '../lib/loaded-conversation-prose'
import { composerFollowUpReading, followUpInsertion, type ComposerFollowUpSource } from '../lib/composer-follow-up-reading'
import { agentProviderLabel } from '@agentmux/client-ui/components/AgentProviderIcon'
import { agentDisplayName } from '../lib/workbench-tabs'
import { ComposerFeedback, useComposerFeedback } from './ComposerFeedback'
import { createSessionServiceNoticeSelector, originalDeliveryRunChanged } from '../lib/session-service-notices'
import { useRunService } from '../lib/run-service-projection'
import { SessionMailbox } from './SessionMailbox'
import { useComposerInputHistory, type ComposerInputReading } from '../lib/use-composer-input-history'
import { confirmedResumeInputDelivery, confirmedSteerDelivery, usesCapturedSteerDelivery } from '../lib/steer-queue-delivery'
import type { ConversationReadingProps } from '@agentmux/client-ui/components/ConversationMessage'
import type { OpenHttpLinkOrigin } from '../lib/open-destination'
import type { RevealMailboxMessage } from '../lib/mailbox-message-navigation'
import { useServiceNotices, type ServiceNoticeItem } from '../lib/use-service-notices'
import { nativeBindingKey, nativeSourceUnconfirmed } from '../../../shared/agent-native-source'

async function originalSkillsUnavailable(): Promise<import('@agentmux/core').AgentSkill[]> {
  throw new Error('The original Skills reader is unconfirmed. Refresh its original reading; your draft is kept.')
}
const originalImageRetentionUnavailable: ComposerImageRetention = async () => { throw new Error('The original Run and membership metadata for this image upload are unconfirmed. Refresh the original Session observation; your draft and saved local image are kept.') }

/** One shared identity for "no queue", so the selector returns a stable reference when empty. */
const EMPTY_QUEUE: readonly AgentSteerQueueEntry[] = Object.freeze([])

// The resubmit guard survives a Composer remount within the same application run.
// Drafts remain owned by the store; transient operation feedback stays with the mounted Composer.
const lastSubmitBySession = new ComposerResubmitGuard()

type AgentSession = Extract<SessionSnapshot, { kind: 'agent' }>
type ComposerSessionOwner = Pick<AgentSession['control'], 'hostId' | 'agentSessionId'>

function createComposerSessionReader(sessionId: string, owner: ComposerSessionOwner | null | undefined, visible: boolean) {
  const select = createSessionWorkfaceSelector(sessionId, visible)
  return (state: { sessions: readonly SessionSnapshot[] }) => {
    if (owner === null) return undefined
    const session = select(state)
    return !owner || session?.kind === 'agent' && session.control.hostId === owner.hostId &&
      session.control.agentSessionId === owner.agentSessionId ? session : undefined
  }
}

// Directory scans publish both a reading flag and a result. Only a changed
// resource or execution Workspace changes the Composer's reference owner.
function createComposerResourceReader(session: Parameters<typeof sessionResourceContext>[1],
  mountedSource: WorkspaceRecord | null | undefined, resourceWorkspaceId: string | undefined) {
  type Facts = Pick<ReturnType<typeof useAppStore.getState>, 'config' | 'scratchTopicSnapshots'>
  function read(config: AppConfig | null, topics: ReturnType<typeof scratchTopicsForConfig>) {
    if (mountedSource !== undefined) {
      const workspace = mountedSource
      return { runtimeWorkspace: undefined, resourceDirectory: undefined, resource: workspace ? { workspace, address: { hostId: workspace.hostId, path: workspace.path } }
        : { issue: 'The original project file Workspace is unconfirmed. Your draft and message queue are kept; open the original project to reference its files.' } }
    }
    const paths = publishedScratchTopicPaths(topics)
    const resource = sessionResourceContext(config, session, paths, resourceWorkspaceId)
    const runtimeWorkspace = session?.kind !== 'agent' ? undefined : session.toolExecution
      ? config?.workspaces.find(item => workspaceOwnsSessionPath(item, session, paths)) : resource.workspace
    const workspace = resource.workspace
    const topicId = session?.kind === 'agent' && !session.toolExecution && workspace?.id === SCRATCH_WORKSPACE_ID &&
      workspace.path !== session.workspacePath && scratchTopicIdFromWorkspacePath(workspace.path, session.workspacePath, paths)
    return { runtimeWorkspace, resource, resourceDirectory: topicId && isScratchTopicId(topicId) ? scratchTopicDirectoryName(topicId) : undefined }
  }
  let workspaces: AppConfig['workspaces'] | undefined
  let directory: readonly ScratchTopicSnapshot[] | null | undefined
  let scope: string | undefined
  let previous: ReturnType<typeof read> | undefined
  return ({ config, scratchTopicSnapshots }: Facts) => {
    const current = sessionPresentationSettings({ config })?.workspaces
    const scratch = mountedSource !== undefined ? undefined : publishedTopicDirectory(scratchTopicSnapshots[SCRATCH_WORKSPACE_ID])
    if (!previous || workspaces !== current || directory !== scratch?.topics || scope !== scratch?.scope) {
      workspaces = current
      directory = scratch?.topics
      scope = scratch?.scope
      const next = read(config, scratch ? scratchTopicsForConfig(config, scratchTopicSnapshots) : null)
      if (!previous || !configValuesEqual(previous, next)) previous = next
    }
    return previous
  }
}

function composerSessionFields(session: SessionSnapshot | undefined, includeRecoveryFacts: boolean, visible: boolean) {
  if (!session) return undefined
  const { id, hostId, workspacePath, nativeService, processState, status } = session
  const common = { id, hostId, workspacePath, processState, state: status.state,
    ...(nativeService === undefined ? {} : { nativeService }) }
  if (session.kind === 'terminal') return { ...common, kind: session.kind, control: session.control }
  const { control, providerId, executorId, label, capabilities, inputEpoch, structuredPromptInput, nativeHandle, observedNativeHandle, terminalFrontend,
    toolExecution, workPlacement, pendingInteraction, nativeConfiguration, nativeInformation,
    nativeBinding, nativeConfirmation, nativeSourceObservation, mainSessionActivity } = session
  return { ...common, kind: session.kind, control, providerId, executorId, label, capabilities,
    statusSource: status.source, settledAt: status.state === 'done' ? status.observedAt : undefined,
    detail: status.detail,
    continuity: status.continuity, continuityReason: status.continuityReason,
    ...(includeRecoveryFacts && session.continuityOperations ? { continuityOperations: session.continuityOperations } : {}),
    ...(inputEpoch === undefined ? {} : { inputEpoch }), ...(structuredPromptInput ? { structuredPromptInput } : {}),
    ...(observedNativeHandle ? { observedNativeHandle } : {}),
    ...(nativeHandle ? { nativeHandle } : {}), ...(terminalFrontend ? { terminalFrontend } : {}),
    ...(toolExecution ? { toolExecution } : {}), ...(workPlacement ? { workPlacement } : {}),
    ...(pendingInteraction ? { pendingInteraction } : {}),
    ...(session.interactionResponseUnavailableReason ? { interactionResponseUnavailableReason: session.interactionResponseUnavailableReason } : {}),
    ...(nativeConfiguration ? { nativeConfiguration } : {}),
    nativeInformation, mainSessionActivity,
    terminalPromptDelivery: visible ? session.terminalPromptDelivery : undefined,
    nativeTurnModel: session.nativeTurnModel,
    turnUsage: visible ? session.turnUsage : undefined,
    contextWindowUsage: visible ? session.contextWindowUsage : undefined,
    ...(nativeBinding ? { nativeBinding } : {}),
    ...(nativeConfirmation ? { nativeConfirmation } : {}),
    ...(nativeSourceObservation ? { nativeSourceObservation } : {}) }
}

type FollowUpSession = Pick<AgentSession, 'control' | 'capabilities' | 'nativeHandle' | 'nativeBinding' | 'nativeConfirmation' |
  'nativeSourceObservation' | 'pendingInteraction' | 'processState' | 'mainSessionActivity'> & {
    status: Pick<AgentSession['status'], 'state' | 'source'> & { observedAt?: number | undefined }
  }

function followUpTarget(session: FollowUpSession | undefined) {
  const handle = session?.nativeHandle
  if (!session || session.capabilities.followUpPrompts !== 'assistant-reply' ||
    session.pendingInteraction || session.processState !== 'running' || handle?.kind !== 'provider' ||
    (session.nativeSourceObservation?.state !== 'unknown' && nativeSourceUnconfirmed(session))) return
  const { state, source } = session.status, settled = state === 'done'
  const activity = session.mainSessionActivity
  if (!settled && (state !== 'working' && state !== 'running' ||
      source === 'acp' || source === 'native-rpc' || activity?.state === 'active')) return
  const { hostId, agentSessionId, run } = session.control
  return {
    hostId, agentSessionId, runId: run.runId, settled,
    nativeSource: { providerId: handle.providerId, nativeSessionId: handle.sessionId },
    key: JSON.stringify([hostId, agentSessionId, run.runId, nativeBindingKey(session), settled,
      activity?.nativeTurnId ?? (settled ? activity?.observedAt ?? session.status.observedAt : undefined)]),
    turnId: activity?.nativeTurnId
  }
}

/** Keep the original service outcome live, including diagnostic times carried by an actual notice. */
function createComposerNoticeSelector() {
  const project = createSessionServiceNoticeSelector()
  let observed: ServiceNoticeItem[] | undefined
  let presented: ServiceNoticeItem[] = []
  let signature = '[]'
  return (...args: Parameters<typeof project>) => {
    const notices = project(...args)
    if (notices !== observed) {
      observed = notices
      const next = JSON.stringify(notices)
      if (next !== signature) { presented = notices; signature = next }
    }
    return presented
  }
}

// Pending delivery floats above the same input as the follow-ups and rollover controls.
function composerDeliveryLayout(layout: PendingDeliveryLayout | undefined, rollover: RefObject<HTMLDetailsElement | null>,
  followUps: HTMLElement | null): PendingDeliveryLayout | undefined {
  return layout ? {
    ...layout,
    readOverlapTop(popup) {
      let top = layout.readOverlapTop(popup)
      for (const surface of [rollover.current, followUps]) {
        if (!surface?.isConnected || surface.closest('[hidden], [inert]')) continue
        const rect = surface.getBoundingClientRect()
        if (popup.left < rect.right && popup.right > rect.left && popup.top < rect.bottom && popup.bottom > rect.top)
          top = Math.min(top ?? rect.top, rect.top)
      }
      return top
    },
    subscribe(onChange) {
      const stop = layout.subscribe(onChange), resize = new ResizeObserver(onChange)
      if (rollover.current) resize.observe(rollover.current)
      if (followUps) resize.observe(followUps)
      return () => { stop(); resize.disconnect() }
    }
  } : undefined
}

/** Only an open tool row consumes this shortcut. Hidden rows read the current path on reveal. */
function ActiveFileReference({ visible, workspaceId, onReference }: {
  visible: boolean; workspaceId: string; onReference(path: string): void
}) {
  const scope = useMemo(() => ({ sessionIds: [], navigation: false, activeFile: { workspaceId, visible } }),
    [visible, workspaceId])
  const path = useObservedAppStore('composer', visible, scope, state => state.lastActiveFileByWorkspace[workspaceId])
  return path ? <button type="button" className="composer-tool" onClick={() => onReference(path)}
    aria-label={`Reference ${path}`} title={`Reference ${path}`}>
    <SemanticIcon name="action.mention" size={14} /> <span className="composer-tool__label">{path.split('/').at(-1)}</span>
  </button> : null
}

/** Direct Session intent keeps its editor; logical Mote intent publishes to its permanent Host. */
function SessionComposerSurface({ source, inputOwner, surfaceRef, draftKey, scope, onChange, ...props }: Omit<AgentComposerProps, 'surfaceRef' | 'value'> & {
  draftKey: string | null
  scope: RetainedConsumerScope
  source?: { ownerKey: string; sourceKey: string; enabled: boolean; connection?: ComposerConnection | null | undefined; submitFrozen?: SubmitFrozenComposerInput | undefined } | undefined
  inputOwner?: DesktopComposerInputOwner | undefined
  surfaceRef: RefObject<HTMLDivElement | null>
}) {
  // Only the editing surface consumes each character. The fixed Mote Host owns its own text.
  const value = useObservedAppStore('composer', props.active !== false, scope, state => draftKey ? state.agentComposerDrafts[draftKey] ?? '' : '')
  const { tabId, regionId, sessionId } = inputOwner ?? {}
  const observeSharedSurface = useCallback((element: HTMLDivElement | null) => {
    surfaceRef.current = element
    if (!element || !tabId || !regionId || !sessionId) return
    const clearOwner = registerDesktopComposerInput(element, { tabId, regionId, sessionId })
    return () => {
      clearOwner()
      if (surfaceRef.current === element) surfaceRef.current = null
    }
  }, [surfaceRef, tabId, regionId, sessionId])
  return source ? <ComposerSource {...props} {...source} surfaceRef={inputOwner ? observeSharedSurface : surfaceRef} />
    : <AgentComposer {...props} surfaceRef={surfaceRef} value={value} onChange={onChange} />
}

export function AgentSessionComposer({
  pendingLayout,
  pendingDeliveryObscured,
  sessionId,
  paneSession,
  ownerKey = sessionId,
  providerCatalogEntry,
  resourceWorkspaceId,
  disabled = false,
  readOnly = false,
  tabName,
  aboveInput,
  renderDraftAction,
  resultReview,
  reading,
  onRevealMessage,
  onOpenTerminal,
  mailboxOrigin,
  source,
  visible: requestedVisible = true,
  projectedReaderVisible
}: {
  pendingLayout?: PendingDeliveryLayout | undefined
  pendingDeliveryObscured?: boolean | undefined
  sessionId: string
  /** A Pane binds its exact local original. Null is unconfirmed. Standalone surfaces discover by ID. */
  paneSession?: ComposerSessionOwner | null | undefined
  /** execution.runtimeId + raw SID owns drafts/history/outbox; local Sessions retain session.id. */
  ownerKey?: string
  /** Original Provider capabilities consumed by this Composer; null means no original entry was found. */
  providerCatalogEntry?: AgentCatalogEntry | null | undefined
  resourceWorkspaceId?: string | undefined
  disabled?: boolean
  readOnly?: boolean
  // Authored Tab name is contextual; the Session identity remains primary.
  tabName?: string
  aboveInput?: ReactNode
  renderDraftAction?: (session: Pick<AgentSession, 'id' | 'hostId' | 'label' | 'control' | 'providerId' | 'workspacePath'> & {
    status: Pick<AgentSession['status'], 'state'>
  }, readText: () => string | undefined, disabled: boolean) => ReactNode
  reading?: ConversationReadingProps | undefined
  onRevealMessage?: RevealMailboxMessage | undefined
  onOpenTerminal?(): void
  mailboxOrigin?: OpenHttpLinkOrigin | undefined
  resultReview?: ((onNavigate: () => void) => ReactNode) | undefined
  /** Foreign execution facts and locator; drafts and queues still use sessionId as their canonical owner. */
  source?: { target: SpaceMountMemberTarget; project?: ReturnType<typeof memberComposerProject>; viewMode?: SessionViewMode; session?: SessionSnapshot | undefined; inputReading?: ComposerInputReading | undefined; originalMail?: import('../lib/use-session-messages').SessionMailReading | undefined; retainImage?: ComposerImageRetention | undefined; onRefreshTools?: (() => void) | undefined } | undefined
  visible?: boolean
  /** Activity's reader visibility for a projected Pane. A selected Mote Composer lives outside that reader. */
  projectedReaderVisible?: boolean | undefined
}) {
  const moteWorkface = useContext(MoteWorkfaceContext)
  const motePresentation = useWorkbenchBrowserPresentation()
  const moteDialogue = useMoteDialogueView()
  const main = moteDialogue?.page?.main
  const memberInput = motePresentation.moteInputIntent === 'member' || Boolean(moteWorkface?.memberIntent)
  const composerReference = moteWorkface?.composer?.reference
  const moteComposer = !memberInput && moteWorkface?.presentation === 'conversation' && moteWorkface.section === 'discussion' &&
    composerReference && mailboxOrigin && composerReference.displayWorkspaceId === mailboxOrigin.workspaceId &&
    composerReference.groupId === mailboxOrigin.tabGroupId && composerReference.tabId === mailboxOrigin.tabId &&
    composerReference.regionId === mailboxOrigin.regionId ? moteWorkface.composer : undefined
  const floatingProjection = projectedReaderVisible !== undefined && motePresentation.surface === 'mote'
  const visible = requestedVisible && (!floatingProjection || moteWorkface?.bodyVisible !== false) &&
    ((projectedReaderVisible ?? true) || (floatingProjection && Boolean(moteComposer?.active)))
  useObservedConsumerCommit('composer', visible)
  // Without an explicit Agent from the Pane, keep observing the original source or Session discovery.
  const observeTimeline = visible || Boolean(source) || !paneSession
  const moteDraftKey = moteComposer?.draftKey
  const draftOwner = moteDraftKey ?? ownerKey
  // Mote previews are routed by the logical draft owner, independently of the Session draft.
  const consumerScope = useMemo(() => ({ sessionIds: [...new Set([sessionId, ownerKey, draftOwner])], navigation: false,
    timeline: observeTimeline, liveSessionDisplay: visible, displayNames: visible }), [sessionId, ownerKey, draftOwner, observeTimeline, visible])
  const insertionRef = useRef<ComposerInsertionHandle>(null)
  useEffect(() => { void reportMessageDeliveryDiagnostics() }, [])
  const feedback = useComposerFeedback(ownerKey)
  const queueScope = useRef({ readOnly, draftOwner, sessionId })
  queueScope.current = { readOnly, draftOwner, sessionId }
  const historyNavigation = useObservedAppStore('composer', visible, consumerScope, state => historyForSession(state.agentComposerHistoryNavigation[draftOwner], ownerKey))
  const preview = historyNavigation?.entries?.[historyNavigation.cursor]
  const setAgentComposerDraft = useAppStore.getState().setAgentComposerDraft
  function readDraft() {
    const state = useAppStore.getState()
    const navigation = historyForSession(state.agentComposerHistoryNavigation[draftOwner], ownerKey)
    const entry = navigation?.entries?.[navigation.cursor]
    // A recalled message borrows neither the draft's delivery identity nor its task reference.
    if (entry !== undefined) return { preview: true, text: entry, record: undefined }
    const record = moteDraftKey ? useLauncherState.getState().drafts[moteDraftKey] : undefined
    return { preview: false, record, text: moteDraftKey ? record?.prompt ?? '' : state.agentComposerDrafts[ownerKey] ?? '' }
  }
  function clearDraft(original: ReturnType<typeof readDraft>) {
    if (original.preview) return
    if (moteDraftKey) {
      if (useLauncherState.getState().drafts[moteDraftKey] === original.record)
        useAppStore.getState().setAgentComposerDraft(ownerKey, '', moteDraftKey)
    } else useAppStore.getState().clearAgentComposerDraftIfUnchanged(ownerKey, original.text)
  }
  const enqueueDirect = useAppStore.getState().enqueueAgentSteer
  const enqueueAgentSteer: typeof enqueueDirect = (id, value, rejected, operationId, origin, note, options) => enqueueDirect(id, value, rejected, operationId, origin, note,
    { ...options, ...(session?.kind === 'agent' ? { originalSession: session } : {}), ...(source ? { originalMember: source.target } : {}) })
  const archiveAgentSteer = useAppStore.getState().archiveAgentSteer
  const moveAgentSteer = useAppStore.getState().moveAgentSteer
  const sendQueuedAgentSteer = useAppStore.getState().resendRefusedAgentSteer
  // The queue entries, not a count — the badge shows the messages, and derives the count from them, so
  // the two cannot drift. Each entry carries an operationId for retry correlation; only its text renders.
  // Falls back to a shared frozen empty array so an absent queue does not hand a fresh `[]` to the
  // selector on every store update (zustand compares by reference) — the `.map` to text happens once per
  // real render below, not inside the selector, so it does not defeat that reference check.
  const sendingId = useObservedAppStore('composer', visible, consumerScope, (state) => state.agentSteerInFlight?.[ownerKey])
  const sendingPhase = useObservedAppStore('composer', visible, consumerScope, (state) => state.agentSteerInFlightPhase?.[ownerKey])
  const queuedEntries = useObservedAppStore('composer', visible, consumerScope, (state) => state.agentSteerQueues?.[ownerKey] ?? EMPTY_QUEUE)
  const rollovers = queuedEntries.filter(entry => !entry.archived && entry.mainRollover)
  const rolloverSurface = useRef<HTMLDetailsElement>(null)
  const [followUpSurface, setFollowUpSurface] = useState<HTMLElement | null>(null)
  const deliveryLayout = useMemo(() => composerDeliveryLayout(pendingLayout, rolloverSurface, followUpSurface),
    [pendingLayout, rollovers.length > 0, followUpSurface])
  const openRollover = (entry: AgentSteerQueueEntry) => {
    const rollover = moteRolloverStart(ownerKey, entry)
    if (!rollover || !moteWorkface?.startRollover) return
    if (moteWorkface.startRollover(rollover)) feedback.dismiss()
    else feedback.report('这条输入属于原 Mote，当前页面未接纳。原问题和操作已保留；返回所属 Mote 后继续。')
  }
  const executors = useObservedAppStore('composer', visible, consumerScope, state => sessionPresentationSettings(state)?.executors)
  // Actions and service notices always read the latest Session. Only rendering
  // shares the Pane's deferred projection across unrelated Store notifications.
  const readSession = useMemo(() => createComposerSessionReader(sessionId, paneSession, true), [sessionId, paneSession])
  const readDisplay = useMemo(() => visible ? readSession : createComposerSessionReader(sessionId, paneSession, false),
    [visible, readSession, sessionId, paneSession])
  const includeRecoveryFacts = queuedEntries.some(entry => entry.resumeInputIntent && entry.errorCode === 'AGENT_NATIVE_IDENTITY_UNCONFIRMED')
  const fields = useObservedAppStore('composer', visible, consumerScope, useShallow(state =>
    source ? undefined : composerSessionFields(readDisplay(state), includeRecoveryFacts, visible)))
  const observedSession = useMemo(() => fields && (fields.kind === 'terminal' ? { ...fields, status: { state: fields.state } }
    : { ...fields, status: { state: fields.state, source: fields.statusSource, observedAt: fields.settledAt,
      ...(fields.detail === undefined ? {} : { detail: fields.detail }),
      ...(fields.continuity === undefined ? {} : { continuity: fields.continuity }),
      ...(fields.continuityReason === undefined ? {} : { continuityReason: fields.continuityReason }) } }), [fields])
  const session = source ? source.session : observedSession
  const currentSourceSession = useRef(source?.session)
  currentSourceSession.current = source?.session
  const memberSession = source?.session?.kind === 'agent' ? source.session : undefined
  const memberKey = source && JSON.stringify(source.target)
  const observeMember = Boolean(source && (visible || memberQueueNeedsObservation(queuedEntries, source.target)))
  useEffect(() => {
    if (!source || !observeMember) return
    return observeMemberQueue(ownerKey, { target: source.target, current: () => currentSourceSession.current })
  }, [ownerKey, memberKey, observeMember])
  const memberCompletion = memberSession?.status.state === 'done' ? memberSession.status.observedAt : undefined
  useEffect(() => {
    if (!source || !observeMember || memberSession?.processState !== 'running' || memberSession.pendingInteraction ||
        memberSession.status.state === 'disconnected') return
    wakeMemberQueue(ownerKey, source.target, memberSession.status.state === 'working')
  }, [ownerKey, memberKey, observeMember, memberSession?.processState, memberSession?.status.state, memberCompletion, Boolean(memberSession?.pendingInteraction)])
  const moteMain = !memberInput && moteDialogue?.target && main?.roleRevision && main.current && session?.kind === 'agent' &&
    main.current.sessionId === session.control.agentSessionId && main.current.hostId === session.control.hostId
    ? { target: moteDialogue.target, expectedRoleRevision: main.roleRevision } : undefined
  const configuredService = useRunService(source ? undefined : session)
  const nativeService = source ? session?.nativeService : configuredService
  const nativeConfiguration = useAgentNativeConfiguration(session?.kind === 'agent' ? session.control : undefined, visible,
    session?.kind === 'agent' ? session.nativeConfiguration : undefined, session?.kind === 'agent' ? session.nativeHandle?.sessionId : undefined)
  const viewModeSelector = useMemo(() => createSessionViewModeSelector(sessionId), [sessionId])
  const viewMode = useObservedAppStore('composer', visible, consumerScope, state => source?.viewMode ?? viewModeSelector(state))
  const setViewMode = useAppStore.getState().setViewMode
  const userName = useObservedAppStore('composer', visible, consumerScope, state => visible ? state.agentNames?.[sessionId] : undefined)
  // The input owner delivers independently. A visible queue also repairs missed receipts.
  const pendingReceipt = useMemo(() => queuedEntries.some(entry => !entry.archived && entry.directInputControl &&
    needsInputReceipt(entry.inputReceipt)), [queuedEntries])
  const waitControl = visible && pendingReceipt && !source && session?.kind === 'agent' ? session.control : undefined
  useEffect(() => {
    if (waitControl) return observeVisibleInputReceipts(ownerKey, waitControl.hostId, waitControl.agentSessionId)
  }, [ownerKey, waitControl?.hostId, waitControl?.agentSessionId])

  // A confirmed hidden Agent's rich input history is only needed on presentation.
  const readTimeline = visible || Boolean(source) || session?.kind !== 'agent'
  // Subscribe to input facts, including in-place corrections, without pinning a prior
  // process snapshot in a selector. Parent renders still consume the current timeline.
  const timelineRevision = useObservedAppStore('composer', visible, consumerScope, state =>
    timelineInputVersion(readTimeline ? state.timelines?.[sessionId] : undefined))
  const timeline = readTimeline ? useAppStore.getState().timelines?.[sessionId] : undefined
  const inputHistory = useComposerInputHistory({ sessionId: ownerKey, draftOwner,
    control: source ? undefined : session?.kind === 'agent' ? session.control : undefined, visible, readOnly: readOnly || disabled,
    insertion: insertionRef, ...(timeline ? { timeline } : {}), ...(source?.inputReading ? { originalReading: source.inputReading } : {}) })
  const { localEntries } = inputHistory
  const readLocalBodies = useMemo(() => {
    let bodies: typeof localEntries | undefined
    return () => bodies ??= localEntries.map(original => ({ id: original.id, text: expandSemanticReferences(original.text), original }))
  }, [localEntries])
  const mailboxHistory = {
    ...inputHistory,
    waitingMember: source?.target,
    get localEntries() { return readLocalBodies() },
    fillLocal: (entry: { text: string; original?: { text: string } }) => inputHistory.fillLocal(entry.original ?? entry)
  }
  const firstPromptSelector = useMemo(() => createFirstPromptSelector(sessionId), [sessionId])
  const firstPrompt = useObservedAppStore('composer', visible, consumerScope, state => readTimeline ? firstPromptSelector(state) : null)
  const displayName = session?.kind === 'agent' ? agentDisplayName({
    userName, firstPrompt, fallbackLabel: tabName || session.label, providerLabel: agentProviderLabel(session.providerId)
  }) : undefined
  const config = useObservedAppStore('composer', visible, consumerScope, state => sessionPresentationSettings(state)?.completion ?? null)
  const toolExecution = session?.kind === 'agent' ? session.toolExecution : undefined
  const projectMount = source ? source.project?.mount ?? null : undefined
  const projectWorkspace = source ? source.project?.workspace ?? null : undefined
  const readResources = useMemo(() => createComposerResourceReader(session, projectWorkspace, resourceWorkspaceId),
    [session?.kind, session?.hostId, session?.workspacePath, projectWorkspace, resourceWorkspaceId,
      toolExecution?.bindingId, toolExecution?.workspacePath, toolExecution?.resourceHostId,
      session?.kind === 'agent' ? session.workPlacement?.resourceHostId : undefined])
  const { runtimeWorkspace, resource, resourceDirectory } = useObservedAppStore('composer', visible, consumerScope, readResources)
  const workspace = resource.workspace
  // Mounted foreign sources use their original metadata, independently of the local catalogue.
  const observedProviderCatalogEntry = useObservedAppStore('composer', visible, consumerScope, (state) =>
    !source && providerCatalogEntry === undefined
      ? sessionProviderCatalogEntry(state, session)
      : undefined
  )
  const originalProviderCatalogEntry = providerCatalogEntry === undefined ? observedProviderCatalogEntry : providerCatalogEntry ?? undefined
  const postureControl = !source && session?.kind === 'agent' ? originalProviderCatalogEntry?.postureControl : undefined
  const composerOptions = session?.kind === 'agent' ? originalProviderCatalogEntry?.composer : undefined
  const sendDirect = useAppStore.getState().send
  function send(value: string, options?: Parameters<typeof sendDirect>[5]): boolean {
    const noteAdmission = moteMain && moteComposer?.active ? moteWorkface?.noteInputAdmission : undefined
    const logical = moteMain && moteComposer?.active && !options?.inputImages?.length && !options?.browserInput &&
      !options?.browserRecipient && !options?.reaction
    return sendDirect(ownerKey, value, feedback.report, 'manual', undefined, {
      ...options, moteSource: moteInputSource(sessionId, mailboxOrigin), moteMain,
      ...(logical ? { mainThread: true as const } : {}),
      ...(noteAdmission ? { onAdmitted: (operationId: string, originalOwner = ownerKey) => { options?.onAdmitted?.(operationId); noteAdmission(originalOwner, operationId) } } : {}),
      ...(session?.kind === 'agent' ? { originalSession: session } : {}), ...(source && !logical ? { originalMember: source.target } : {})
    })
  }
  const interrupt = useAppStore.getState().interrupt
  const setPosture = useAppStore.getState().setPosture
  const setConfiguration = useAppStore.getState().setConfiguration
  const reportError = useAppStore.getState().reportError
  // Draft editing can stay available before the original Agent is confirmed.
  const submitMode = source && !session
    ? { canType: true, canSubmit: false, workingTurn: false, placeholder: 'Write a draft. Sending is unavailable.' }
    : composerSubmitMode(session, disabled || readOnly)
  const draftScope = [draftOwner, sessionId, session?.hostId, session?.workspacePath,
    ...(session?.kind === 'agent' ? [session.control.hostId, session.control.agentSessionId, session.providerId] : [])]
  const completion = useComposerCandidates({ scope: JSON.stringify([...draftScope, source?.inputReading?.conversation.identity, projectMount]), projectMount,
    active: visible && submitMode.canType, config, resourceWorkspace: workspace, runtimeWorkspace, resourceDirectory, resourceIssue: resource.issue,
    sessionId: !source && session?.kind === 'agent' ? session.control.agentSessionId : undefined,
    sessionHostId: source ? source.target.target.runtimeId === source.target.target.reference.runtimeId ? source.target.hostId : ownerKey
      : session?.kind === 'agent' ? session.control.hostId : undefined,
    providerId: !source && session?.kind === 'agent' ? session.providerId : undefined, ...(source ? { originalSkills: source.inputReading?.skills ?? originalSkillsUnavailable } : {}), commands: composerOptions?.commands, insertion: insertionRef })
  const requestPending = session?.kind === 'agent' && Boolean(session.pendingInteraction)
  const nativeQueuePending = session?.kind === 'agent' && Boolean(interactionNativeComposerBinding(session))
  const liveTerminalSend = session?.kind === 'agent' && session.processState === 'running' &&
    session.status.state !== 'disconnected' && !requestPending && !session.structuredPromptInput &&
    session.capabilities.promptExecution?.immediate === 'terminal-submit' &&
    !session.capabilities.nativeConversationInput?.managedRuns
  const originalHistory = source?.inputReading
  const contentReady = useConversationContentReady(session?.kind === 'agent' ? session.control : undefined)
  const followUp = visible && contentReady && submitMode.canType && !readOnly && !sendingId && (!source || originalHistory)
    ? followUpTarget(session?.kind === 'agent' ? session : undefined) : undefined
  const followUpScope = followUp ? JSON.stringify([followUp.key, draftOwner, originalHistory?.conversation.identity]) : undefined
  const currentFollowUpScope = useRef(followUpScope)
  currentFollowUpScope.current = followUpScope
  const followUps: ComposerFollowUpSource | undefined = followUp && followUpScope ? {
    scope: followUpScope,
    ...composerFollowUpReading(followUp, originalHistory),
    async insert(prompt, isCurrent) {
      const editor = insertionRef.current
      if (!editor) { feedback.report('输入框不可用，未写入'); return }
      try {
        await editor.insert(() => {
          const app = useAppStore.getState()
          const sessionNow = readSession(app)
          const current = isCurrent() && currentFollowUpScope.current === followUpScope && insertionRef.current === editor && !app.agentSteerInFlight?.[ownerKey] &&
            (Boolean(source) || followUpTarget(sessionNow?.kind === 'agent' ? sessionNow : undefined)?.key === followUp.key)
          return current ? followUpInsertion(readDraft().text, prompt) : null
        }, { append: true, focus: false })
      } catch (error) {
        feedback.report(error)
      }
    }
  } : undefined

  function acceptsMoteMainInput(): boolean {
    const logicalMain = !memberInput && (motePresentation.moteInputIntent === 'main' || motePresentation.surface === 'mote' || moteWorkface?.section === 'discussion')
    if (logicalMain && !moteMain) {
      feedback.report(main?.status === 'ready'
        ? '主 Agent 已更换或解除绑定。原输入尚未发送，草稿保留；返回当前主对话，或从 Threads 明确选择这位 Agent 继续。'
        : '主对话的原角色来源暂未确认。原输入尚未发送，草稿保留；重读主对话，或从 Threads 明确选择这位 Agent 继续。')
      return false
    }
    return true
  }

  function sendStatusPrompt(prompt: ComposerShortcut): boolean {
    if (disabled || readOnly || !submitMode.canSubmit || !acceptsMoteMainInput()) return false
    // State actions leave the independently authored Composer draft intact.
    if (!send(prompt.body)) return false
    feedback.dismiss()
    return true
  }

  function rememberSubmitted(history: string) {
    // Identical display text can represent different original uploads.
    lastSubmitBySession.record(ownerKey, history)
    useAppStore.getState().recordAgentComposerHistory(ownerKey, history, draftOwner)
  }

  function submit(): void {
    const original = readDraft()
    if (!submitMode.canSubmit || !original.text.trim() || !acceptsMoteMainInput()) return
    const { text: value, inputImages } = expandComposerInput(original.text)
    const operationId = !inputImages?.length && moteMain && moteComposer?.active ? editedThreadDraftOperation(original.record) : undefined
    const history = inputImages.length ? original.text : value
    if (!operationId && lastSubmitBySession.isDuplicate(ownerKey, history)) return
    if (!send(value, { inputImages, ...(operationId ? { operationId } : {}),
      ...(original.record?.focusTask ? { focusTask: original.record.focusTask } : {}) })) return
    feedback.dismiss()
    clearDraft(original)
    rememberSubmitted(history)
  }

  function queue(): void {
    if (!acceptsMoteMainInput()) return
    const original = readDraft()
    const { text: value, inputImages } = expandComposerInput(original.text)
    if (!value.trim()) return
    const history = inputImages.length ? original.text : value
    if (lastSubmitBySession.isDuplicate(ownerKey, history)) return
    // Clear the draft only once the queue has actually taken the text. A refused enqueue (oversized)
    // must leave the words in the box — the store has already said why, and clearing here would strand
    // the user's message in a banner they cannot copy from.
    if (!enqueueAgentSteer(ownerKey, value, feedback.report, undefined, 'manual', undefined, { inputImages, moteSource: moteInputSource(sessionId, mailboxOrigin), moteMain,
      ...(original.record?.focusTask ? { focusTask: original.record.focusTask } : {}) })) return
    feedback.dismiss()
    clearDraft(original)
    void useAppStore.getState().flushAgentSteerQueue(ownerKey)
    rememberSubmitted(history)
  }

  // Enter history only at the editing boundary. Once browsing, every plain arrow navigates,
  // including a multiline entry whose editor selection is at its end.
  function historyRecall(direction: 'older' | 'newer', draft: string, caret: number): string | null {
    if (!inputHistory.canFill) return null
    const state = useAppStore.getState()
    const navigation = historyForSession(state.agentComposerHistoryNavigation[draftOwner], ownerKey)
    const browsing = navigation?.entries && navigation.cursor < navigation.entries.length
    if (direction === 'newer') {
      inputHistory.cancelRecall()
      if (!browsing && !caretAtLastLine(draft, caret)) return null
    } else if (!browsing && (!caretAtFirstLine(draft, caret) || caret > 0 && insertionRef.current?.atFirstVisualLine?.() === false)) {
      inputHistory.cancelRecall()
      return null
    }
    if (direction === 'older' && !browsing && inputHistory.entries.length) {
      return state.recallAgentComposerHistory(ownerKey, direction, draft, inputHistory.entries, moteDraftKey, inputHistory.olderBefore)
    }
    if (direction === 'older' && inputHistory.reference && (!browsing || navigation.olderBefore !== undefined && navigation.cursor === 0)) {
      const local = state.agentComposerHistory[ownerKey]
      // Listen only for this outstanding keypress. Even a change back to the old value retires it.
      inputHistory.requestRecall(navigation?.olderBefore ?? null, cancel => moteDraftKey
        ? useLauncherState.subscribe((next, previous) => {
            if (next.drafts[moteDraftKey] !== previous.drafts[moteDraftKey]) cancel()
          })
        : useAppStore.subscribe((next, previous) => {
            if (next.agentComposerDrafts[ownerKey] !== previous.agentComposerDrafts[ownerKey]) cancel()
          }), (entries, olderBefore) => {
        const current = useAppStore.getState()
        if (historyForSession(current.agentComposerHistoryNavigation[draftOwner], ownerKey) !== navigation ||
            current.agentComposerHistory[ownerKey] !== local || readDraft().text !== draft) return
        current.recallAgentComposerHistory(ownerKey, direction, draft, entries, moteDraftKey, olderBefore)
      })
      return browsing || !inputHistory.history.unfiltered.complete ? draft : null
    }
    return state.recallAgentComposerHistory(ownerKey, direction, draft, undefined, moteDraftKey)
  }


  const dialogDocument = useWorkbenchWindowDocument() ?? undefined

  const [fileReferencesOpen, setFileReferencesOpen] = useState(false)
  const onRemoteFiles = useMemo(() => setFileReferencesOpen.bind(null, true), [setFileReferencesOpen])
  const attachmentScope = JSON.stringify([...draftScope, resource.address, workspace?.id, resourceDirectory, ...(source ? [source.target, projectMount] : [])])
  const currentProject = useRef(source?.project)
  currentProject.current = source?.project
  useEffect(() => { setFileReferencesOpen(false) }, [attachmentScope, visible])
  const attachments = useComposerAttachments({ scope: attachmentScope, sessionControl: !source && session?.kind === 'agent' ? session.control : undefined, hostId: source ? undefined : session?.hostId,
    ...(source ? { retainImage: source.retainImage ?? originalImageRetentionUnavailable } : {}),
    workspacePath: source ? undefined : session?.workspacePath,
    logicalDirectory: resourceDirectory,
    ...(source || session?.kind === 'agent' && session.toolExecution ? {
      fileResource: workspace ? { hostId: source?.project && source.project.resource.hostId !== 'local' ? source.project.resource.hostId : workspace.hostId, workspacePath: workspace.path } : null
    } : {}),
    disabled: !submitMode.canType, insertion: insertionRef, feedback,
    document: dialogDocument, shortcutActive: visible && !readOnly, ...(workspace ? { onRemoteFiles } : {}) })
  function referenceActiveFile(path: string) {
    if (workspace && resourceDirectory && !path.startsWith(resourceDirectory + '/') && !path.startsWith('/')) {
      const state = useAppStore.getState()
      const absolute = scratchWorkspaceFilePath(workspace, scratchTopicsForConfig(state.config, state.scratchTopicSnapshots), path)
      if (!absolute) { feedback.report(new Error('The original file location is unconfirmed. Reopen the file and try again.')); return }
      path = absolute
    }
    void attachments.referencePaths([path])
  }

  const selectNotices = useMemo(createComposerNoticeSelector, [readSession, source?.target])
  const serviceNotices = useObservedAppStore('composer', visible, consumerScope, state =>
    selectNotices(source ? source.session : readSession(state), queuedEntries, sendingId, nativeService))
  const notices: ServiceNoticeItem[] = serviceNotices.map(notice => notice.id === 'timeline-observation'
      ? source ? notice : { ...notice, action: { label: 'Retry work history', run: () => { void useAppStore.getState().resyncTimeline(sessionId, { observationOnly: true }) } } }
      : notice.id === 'interaction-receipt' && onOpenTerminal
        ? { ...notice, action: { label: 'Open terminal', run: onOpenTerminal } }
      : notice)
  if (feedback.failure) notices.push({ id: 'tool', notice: { kind: 'indeterminate', notice: {
    step: '消息操作未完成', mode: feedback.failure.message,
    restore: '请回到原消息查看当前状态和可用操作。'
  } }, ...(feedback.failure.retry ? { action: { label: '重试', run: feedback.failure.retry } } : {}) })
  const missingSourceTools = source ? [source.originalMail ? '' : 'The original Agent mail reader is unconfirmed.',
    source.inputReading ? '' : 'The original input history and Skills reader are unconfirmed.',
    source.retainImage ? '' : 'Image upload needs the original Run metadata.'].filter(Boolean) : []
  if (source && missingSourceTools.length) notices.push({ id: 'source-message-tools', occurrence: JSON.stringify(source.target), notice: {
    kind: 'indeterminate', notice: {
      step: 'Some message tools are unavailable on this connection',
      mode: `${missingSourceTools.join(' ')} Your draft and the existing message waiting controls are kept.`,
      restore: 'Refresh the original connection for its missing observations. Available tools keep their original targets; another local Agent is never substituted.'
    }
  } })
  const inbox = useServiceNotices(ownerKey, notices, session?.kind === 'agent')

  const submitFrozen: SubmitFrozenComposerInput | undefined = moteComposer && moteMain && submitMode.canSubmit ? (input, onAdmitted) => {
    const { text: value, inputImages } = expandComposerInput(input.prompt)
    if (!send(value, { operationId: input.operationId, onAdmitted, inputImages,
      ...(input.focusTask ? { focusTask: input.focusTask } : {}) })) return false
    rememberSubmitted(inputImages.length ? input.prompt : value)
    return true
  } : undefined
  const sourceProps = moteComposer && composerReference ? { ownerKey: moteComposer.draftKey, connection: moteComposer.connection,
    sourceKey: moteComposerSessionKey(composerReference, main?.roleRevision),
    submitFrozen,
    enabled: visible && moteComposer.active && session?.kind === 'agent' &&
      composerReference.hostId === session.control.hostId && composerReference.sessionId === session.control.agentSessionId } : undefined
  const inputOwner = sourceProps?.enabled && moteMain && !moteDialogue?.unavailable && main?.status === 'ready' &&
    main.identity?.hostId === moteWorkface?.workspace.hostId && main.identity?.moteId === moteWorkface?.topic.id &&
    main.current && composerReference && sameMoteDefaultConversation(main.current, composerReference)
    ? { tabId: composerReference.tabId, regionId: composerReference.regionId, sessionId } : undefined

  const control = session?.kind === 'agent' ? session.control : undefined
  const compositionOwner = useRef({})
  const capabilities = session?.kind === 'agent' ? session.capabilities : undefined
  const structuredInput = session?.kind === 'agent' && session.structuredPromptInput === true
  const runId = control?.run.runId
  const delivery = session?.kind === 'agent' ? session.terminalPromptDelivery : undefined
  const canDrain = session?.kind === 'agent' && steerQueueCanEverDrain(session.processState)
  const continuityOperations = session?.kind === 'agent' ? session.continuityOperations : undefined
  const pendingSession = requestPending && session?.kind === 'agent' ? session : undefined
  const presentQueueEntry = useCallback((entry: AgentSteerQueueEntry) => {
    // A path on the original Host is never a local preview on a mounted member.
    const original = entry.directInputControl ?? entry.resumeInputIntent?.control ?? entry.browserRecipient ?? entry.mainThreadTerminal ?? control
    const localPastedImages = !source && !entry.originalMember && original?.hostId === 'local'
    const storageWait = agentInputIntakeWait(ownerKey, entry)
    const imageWait = agentSteerImageDraftRef(control, entry, source?.target)
    const recoveryNotSent = originalMoteRecoveryNotSent(control, continuityOperations, entry)
    const interactionSend = pendingSession && queuedInteractionBinding(pendingSession, entry, ownerKey, sendingId)
    const immediateSend = capabilities !== undefined && agentSteerExecution(entry, capabilities) === 'immediate'
    return {
      id: entry.operationId,
      ...(entry.directInputControl && entry.directInputBinding ? { inputOrigin: {
        hostId: entry.directInputControl.hostId, key: entry.inputReceipt?.key ?? { kind: 'prompt' as const,
          agentSessionId: entry.directInputControl.agentSessionId, expectedRun: entry.directInputBinding.expectedRun, submissionId: entry.operationId }
      } } : entry.resumeInputIntent && entry.resumeInputReceipt?.key ? { inputOrigin: {
        hostId: entry.resumeInputIntent.control.hostId, key: entry.resumeInputReceipt.key
      } } : {}),
      text: entry.text,
      ...(entry.inputImages?.length ? { inputImages: entry.inputImages } : {}),
      ...(localPastedImages ? { localPastedImages: true as const } : {}),
      ...(entry.archived ? { archived: true as const } : {}),
      inputControlled: Boolean(entry.mainThread || entry.directInputBinding || entry.resumeInputIntent),
      confirmed: confirmedResumeInputDelivery(entry.resumeInputReceipt) || originalInputDeliveryConfirmed(entry.inputReceipt) || usesCapturedSteerDelivery(entry) && Boolean(confirmedSteerDelivery(timeline, control, entry.operationId)),
      ...(entry.inputReceipt ? { inputReceipt: entry.inputReceipt } : {}),
      ...(entry.resumeInputReceipt ? { resumeInputReceipt: entry.resumeInputReceipt } : {}),
      ...(entry.inputStopReceipt ? { inputStopReceipt: entry.inputStopReceipt } : {}),
      ...(imageWait ? { imageWait } : {}),
      ...(entry.enqueuedAt !== undefined ? { enqueuedAt: entry.enqueuedAt } : {}),
      status: entry.status,
      cancellable: agentSteerCanCancel(entry, sendingId, ownerKey),
      editable: agentSteerCanEdit(entry, sendingId, ownerKey),
      immediateSend,
      ...(interactionSend ? { interactionSend: true as const } : immediateSend && !structuredInput && capabilities?.promptExecution?.immediate === 'terminal-submit' ? { terminalSend: true as const } : {}),
      preparing: !entry.archived && entry.operationId === sendingId && sendingPhase !== 'submitting',
      sending: !entry.archived && entry.operationId === sendingId && sendingPhase === 'submitting',
      recoveryNotSent,
      unconfirmed: entry.resumeInputReceipt ? !confirmedResumeInputDelivery(entry.resumeInputReceipt) && entry.resumeInputReceipt.state !== 'not-applied' : entry.inputReceipt ? entry.inputReceipt.persistence === 'observed' || entry.inputReceipt.status === 'unknown'
        : !recoveryNotSent && (Boolean(entry.inputIntakeStarted) || entry.promptCondition !== null && !entry.preparationInputNotApplied && (entry.status === 'deferred' || entry.status === 'failed')),
      originalDeliveryRunChanged: originalDeliveryRunChanged(entry.inputReceipt, runId),
      ...(storageWait ? { storageWait } : {}),
      ...(entry.awaitingExplicitSend ? { awaitingExplicitSend: true as const } : {}),
      wakesItself: runId !== undefined && steerEntryWakesItself(entry, runId),
      deliverable: runId !== undefined && (entry.runId === undefined ||
        canDrain && (steerEntryTargetsRun(entry, runId) ||
          agentSteerCanEdit(entry, sendingId, ownerKey) && entry.goalContinuation === undefined)),
      ...(entry.errorCode ? { errorCode: entry.errorCode } : {}),
      ...(entry.logId ? { logId: entry.logId } : {}),
      ...(entry.error ? { error: entry.error } : {}),
      ...(entry.preparationWait ? { preparationWait: entry.preparationWait } : {}),
    }
  }, [ownerKey, source, control, continuityOperations, capabilities, structuredInput, runId, canDrain, sendingId, sendingPhase, timeline, timelineRevision, pendingSession])
  const queued = useMemo(() => queuedEntries.map(presentQueueEntry), [queuedEntries, presentQueueEntry])
  const sendImmediately = useMemo(() => queued.some(entry => entry.immediateSend), [queued])
  // The same operation ID may now point at a new wait or a different action.
  // Recheck the immutable queue entry and the live binding even before React repaints.
  function runQueueAction(id: string, action: 'send' | 'stop' | 'archive' | 'cancel' | 'restore' | 'move-to-draft', run: () => Promise<void>) {
    const entry = queuedEntries.find(item => item.operationId === id)
    const operation = action === 'send' ? originalInputIsInspectionOnly(entry?.inputReceipt) ? 'inspect' : undefined : action
    return feedback.run(run, `${action}:${id}`, {
      operation,
      canRetry() {
        const scope = queueScope.current
        if (scope.readOnly || scope.draftOwner !== draftOwner || scope.sessionId !== sessionId || !control || !entry) return false
        const state = useAppStore.getState()
        const current = source ? currentSourceSession.current : readSession(state)
        return current?.kind === 'agent' && current.control.hostId === control.hostId &&
          current.control.agentSessionId === control.agentSessionId && current.control.run.runId === control.run.runId &&
          state.agentSteerQueues[ownerKey]?.find(item => item.operationId === id) === entry
      }
    })
  }
  const inlineRollover = moteWorkface?.inlineRollover

  return (
    <SessionMailbox pendingLayout={deliveryLayout} pendingDeliveryObscured={pendingDeliveryObscured}
        inlinePendingId={inlineRollover?.sessionId === ownerKey && inlineRollover.hostId === control?.hostId ? inlineRollover.operationId : undefined}
        key={sessionId} inputHistory={mailboxHistory} historyResourceReader={inputHistory.resourceReader} userMessages={inputHistory.messages} onHistoryVisible={inputHistory.setMailboxOpen} mailboxOrigin={mailboxOrigin} reading={reading} onRevealMessage={onRevealMessage} visible={visible} system={inbox} timeline={timeline}
        unverifiedDelivery={delivery && delivery.run.runId === runId ? delivery : undefined}
        noticePresentation={feedback.failure ? { id: 'tool', revision: feedback.failure.error, content: <ComposerFeedback compact failure={feedback.failure} onDismiss={feedback.dismiss} /> } : undefined}
        originalMail={source?.originalMail}
        control={source ? null : control}
        {...(control && session?.processState === 'running' && onOpenTerminal ? {
          receiptTerminal: {
            control,
            open(runId: string) {
              const current = source ? currentSourceSession.current : readSession(useAppStore.getState())
              if (current?.kind !== 'agent' || current.processState !== 'running' ||
                  current.control.hostId !== control.hostId || current.control.agentSessionId !== control.agentSessionId ||
                  current.control.run.runId !== runId) return false
              onOpenTerminal()
              return true
            }
          }
        } : {})}
        queued={queued}
        archiveOwner={source ? { ownerKey, present: presentQueueEntry }
          : control ? { ownerKey, target: control, present: presentQueueEntry } : undefined}
        {...(!readOnly ? { onArchiveQueued: async (operationId: string, expectedText: string, archive: boolean | 'cancel') => {
          await runQueueAction(operationId, archive === 'cancel' ? 'cancel' : archive ? 'archive' : 'restore', async () => { await archiveAgentSteer(ownerKey, operationId, expectedText, archive) })
        } } : {})}
        {...(!readOnly && session?.kind === 'agent' ? { onMoveQueuedToDraft: async (operationId: string, expectedText: string, imageWait?: import('@agentmux/core').AgentInputWaitRef) => {
          await runQueueAction(operationId, 'move-to-draft', async () => { await useAppStore.getState().moveQueuedAgentSteerToDraft(ownerKey, operationId, expectedText, session.control.run.runId, moteDraftKey, imageWait) })
        } } : {})}
        onMoveQueued={(operationId, direction) => moveAgentSteer(ownerKey, operationId, direction)}
        sendImmediately={sendImmediately}
        pendingInteraction={session?.kind === 'agent' && Boolean(session.pendingInteraction)}
        {...(!readOnly ? { onSendQueued: (operationId: string) => {
          void runQueueAction(operationId, 'send', async () => { await sendQueuedAgentSteer(ownerKey, operationId) })
        } } : {})}
        {...(!readOnly ? { onCancelQueuedPreparation: (operationId: string) => { void runQueueAction(operationId, 'stop', async () => { if (!await useAppStore.getState().cancelAgentSteerPreparation(ownerKey, operationId)) throw new Error('当前未确认停止等待。请查看这条原消息的最新投递状态。') }) } } : {})}
        {...(!disabled && !readOnly ? { onEditQueued: async (...edit: Parameters<import('./ComposerQueuedMessageEditor').EditQueuedMessage>) => {
          feedback.dismiss()
          return useAppStore.getState().editQueuedAgentSteer(ownerKey, ...edit)
        } } : {})}
        onCopyQueued={async (text) => { feedback.dismiss(); return copyTextToClipboard(text, error => feedback.report(error, undefined, undefined, { operation: 'copy' })) }}
    >
    {(mailbox, pending, composerRef) => (
    <>
    {moteComposer ? aboveInput : null}
    {fileReferencesOpen && workspace && visible ? <ComposerFileReferences key={attachmentScope} workspace={workspace} initialDirectory={resourceDirectory} mount={projectMount}
      onClose={() => setFileReferencesOpen(false)} onSelect={path => { void attachments.referencePaths([path]) }} /> : null}
    <SessionComposerSurface source={sourceProps} inputOwner={inputOwner} surfaceRef={composerRef} key={sessionId}
      draftOwner={draftOwner}
      onSelectionChange={inputHistory.onSelectionChange}
      {...(!source && !moteComposer && control ? { onCompositionActivity: (active, interrupted) => {
        observeAgentInputComposition(compositionOwner.current, active ? control : null)
        if (interrupted) {
          const store = useAppStore.getState(), current = store.agentComposerDrafts[draftOwner] ?? ''
          if (current === interrupted.base) store.setAgentComposerDraft(draftOwner, interrupted.draft)
        }
      } } : {})}
      onFocusCapture={attachments.claimScreenshotTarget}
      onBlurCapture={inputHistory.cancelRecall} active={visible} aboveInput={draft => <>
        {!moteComposer ? aboveInput : null}{pending}
        {rollovers.length > 0 && moteWorkface?.startRollover ? <details ref={rolloverSurface} className="mote-conversation__muted" open={rollovers.length === 1}><summary>待承接到新对话的输入</summary>{rollovers.map(entry => <div className="mote-conversation__handoff" data-mote-rollover={entry.operationId} key={entry.operationId}><p style={{ margin: 0, flex: '1 1 12rem' }}>{entry.text.slice(0, 80)}</p><button className="small-button" style={{ flexShrink: 0 }} type="button" onClick={() => openRollover(entry)}>接到新对话</button></div>)}</details> : null}
        {followUps ? <ComposerFollowUps key={followUps.scope} source={followUps} draft={draft} surface={composerRef} onSurface={setFollowUpSurface} /> : null}
      </>} mailbox={mailbox}
      readPastedImage={api.ui.readPastedImage}
      localImageSessionId={!source && control?.hostId === 'local' ? control.agentSessionId : undefined}
      preparingImage={attachments.preparingImage}
      insertionRef={insertionRef}
      identity={session?.kind === 'agent' && displayName ? <AgentIdentity session={session} name={displayName}
        originalStatus={source?.session?.kind === 'agent' ? source.session : undefined}
        executorLabel={executors?.[session.executorId]?.label ?? session.executorId}
        appearance={executors?.[session.executorId]?.avatar} prompts={completion.prompts} visible={visible}
        information={{ information: session.nativeInformation, configuration: nativeConfiguration.snapshot, turnModelId: session.nativeTurnModel?.id,
          control: session.control, nativeSessionId: session.nativeHandle?.sessionId,
          usage: session.turnUsage, contextWindowUsage: session.contextWindowUsage }}
        disabled={!submitMode.canSubmit}
        inputNotice={requestPending || !submitMode.canSubmit || session.processState !== 'running' || session.status.state === 'disconnected'}
        inputAction={!submitMode.canType ? 'Messages are unavailable on this surface.' : requestPending
          ? nativeQueuePending ? 'Send to the Agent’s message queue. The request remains open.' : `${SEND_AFTER_REQUEST_ENDS}.` : !submitMode.canSubmit ? submitMode.placeholder
            : session.processState !== 'running' || session.status.state === 'disconnected'
              ? 'Send to restore this Session.' : 'Send a message to this Session.'}
        onSelect={sendStatusPrompt} resultReview={resultReview} /> : null}
      contextUsage={<AgentContextUsage visible={visible} source={session?.kind === 'agent' ? JSON.stringify([session.hostId, session.id, session.providerId, session.control.run.runId]) : sessionId} usage={session?.kind === 'agent' ? session.turnUsage : undefined} contextWindowUsage={session?.kind === 'agent' ? session.contextWindowUsage : undefined} conversation={session?.kind === 'agent' ? session.control : undefined} />}
      {...(workspace || runtimeWorkspace ? { onActivateSemanticReference: (reference: ComposerSemanticReference) => {
        if (reference.kind === 'material') return
        if (reference.kind === 'agent' || reference.kind === 'mention') { void api.ui.openObjectLink(reference.reference).catch(reportError); return }
        const target = reference.kind === 'file' ? workspace : runtimeWorkspace
        if (!target) { feedback.report(new Error(resource.issue ?? 'The original file Workspace is unconfirmed. Your draft and Agent are kept.')); return }
        const path = reference.reference.startsWith('@') ? reference.reference.slice(1) : reference.reference
        const filePath = reference.kind === 'file' && resourceDirectory && !path.startsWith('/') ? `${resourceDirectory}/${path}` : path
        const project = source?.project
        if (project) {
          void feedback.run(() => openMemberComposerFile(project, filePath,
            () => feedback.isCurrent() && configValuesEqual(currentProject.current, project)))
          return
        }
        const store = useAppStore.getState()
        void store.selectWorkspace(target.id).catch(reportError)
        void store.openFile(filePath, undefined, undefined, target.id).catch(reportError)
      } } : {})}
      completionScope={completion.scope} completionConfig={completion.completionConfig}
      collapseLongPastes={config?.messageToolCollapseLongPastes !== false}
      commands={completion.commands} skills={completion.skills} references={completion.references} materials={completion.materials}
      promptKeywords={completion.promptKeywords} onCompletionQuery={completion.onCompletionQuery}
      completionFeedback={completion.completionFeedback}
      draftAction={!source && !readOnly && session?.kind === 'agent' && !moteDraftKey && renderDraftAction &&
        (({ value, disabled, explain }) => renderDraftAction(session, () => {
          const { text, inputImages } = expandComposerInput(value)
          if (inputImages.length) {
            explain('Scheduled messages support text only. Your draft is unchanged. Remove images to schedule a copy.')
            return
          }
          return text
        }, disabled))}
      tools={(referenceTools) => <AgentComposerTools key={completion.scope} completionConfig={completion.completionConfig} active={visible} disabled={!submitMode.canType} materialPicker={{ context: completion.materialContext, onPick: completion.insertCandidate }} commands={completion.commands}
        referenceTools={<>{referenceTools}{submitMode.canType && workspace ? <ActiveFileReference visible={visible}
          workspaceId={workspace.id} onReference={referenceActiveFile} /> : null}</>}
        viewMode={viewMode} onViewModeChange={(mode) => source ? setViewMode(sessionId, mode, { focus: false }) : setViewMode(sessionId, mode)}
        skillDirectory={completion.skillDirectory} loadSkills={completion.loadSkills} onChooseSkill={skill => completion.insertCandidate(skillComposerSuggestion(skill))}
        onCommand={(_command, candidate) => completion.insertCandidate(candidate)}
        {...(source || session?.hostId === 'local' ? { onCapture: attachments.capture } : {})} runAction={feedback.run} />}
      draftKey={moteDraftKey ? null : ownerKey} scope={consumerScope}
      disabled={!submitMode.canType}
      placeholder={nativeQueuePending ? 'Message the Agent; the request stays open…' : moteWorkface?.mainService && session?.kind === 'agent' &&
        moteWorkface.mainService.hostId === session.control.hostId && moteWorkface.mainService.agentSessionId === session.control.agentSessionId &&
        moteWorkface.mainService.runId === session.control.run.runId ? moteWorkface.mainService.composerHint
          : liveTerminalSend && submitMode.canSubmit ? 'Message the Agent through its terminal…' : submitMode.placeholder}
      {...(requestPending ? { submitLabel: nativeQueuePending ? 'Send to the Agent’s message queue' : SEND_AFTER_REQUEST_ENDS }
        : liveTerminalSend ? { submitLabel: 'Send to terminal' } : {})}
      {...(liveTerminalSend && submitMode.workingTurn ? {
        submitHint: 'Cmd/Ctrl+Enter sends to the terminal. Enter queues in AgentMux.'
      } : {})}
      onHistoryRecall={historyRecall}
      onHistoryDraftChange={(previous, next) => useAppStore.getState().updateBrowsingDraft(ownerKey, previous, next, moteDraftKey)}
      {...(historyNavigation ? { historyNavigation: preview === undefined ? 'restored' as const : { preview } } : {})}
      onChange={(value) => setAgentComposerDraft(ownerKey, value, moteDraftKey)}
      // Core’s interrupt operation remains available independently of draft submission and pending requests.
      {...(submitMode.workingTurn ? { onInterrupt: () => { void (source ? interrupt(ownerKey, source.target) : interrupt(ownerKey)) } } : {})}
      // Resource helpers edit the existing draft, including while a request is pending.
      // Submission eligibility stays with Core; it does not disable local drafting.
      {...(submitMode.canType ? {
        onAttach: () => { if (projectMount) onRemoteFiles(); else void attachments.chooseFiles() },
        onPasteImage: attachments.pasteImage,
        onDropFiles: attachments.dropFiles
      } : {})}
      {...(submitMode.canSubmit ? { onSubmit: () => void submit() } : {})}
      {...(session?.kind === 'agent' ? {
        configurationTool: <NativeConfigurationPicker key={JSON.stringify([session.control, session.nativeHandle?.sessionId])}
          turnModelId={session.nativeTurnModel?.id} snapshot={nativeConfiguration.snapshot} information={session.nativeInformation} loading={nativeConfiguration.loading} issue={nativeConfiguration.issue}
          disabled={readOnly || disabled || Boolean(source) || session.processState !== 'running'} onRefresh={async () => { await nativeConfiguration.refresh().catch(() => {}) }}
          onInspect={operationId => useAppStore.getState().inspectConfigurationOperation(sessionId, operationId)}
          onSet={async (configId, value, revision) => {
            const target = nativeConfiguration.target ?? (await nativeConfiguration.refresh()).target
            return await setConfiguration(sessionId, { target, expectedRevision: revision, configId, value })
          }} />
      } : {})}
      // Typed Send may restore a Session. Posture is a raw keystroke for the current live Run; it cannot be
      // buffered or replayed through that restoration boundary. Core writes it like any terminal input, so
      // while a request is pending it would land in the open native dialog and be recorded as native input
      // on that request, retiring the card's answer. It is offered only when no request owns the input.
      {...(!nativeConfiguration.snapshot?.options.length && postureControl && submitMode.canSubmit && session?.kind === 'agent' && !session.pendingInteraction &&
        session.processState === 'running' && session.status.state !== 'disconnected'
        ? { postureTool: <PosturePicker control={postureControl} disabled={!submitMode.canType}
            onSet={modeId => { void setPosture(session.control, postureChoice(session.providerId, postureControl, modeId)).catch(() => {}) }} /> } : {})}
      {...(requestPending || submitMode.workingTurn ? {
        onQueue: queue,
        ...(!requestPending || nativeQueuePending ? { enterActionLabel: 'Queue for later' } : {})
      } : {})}
    />
    </>
    )}
    </SessionMailbox>
  )
}
