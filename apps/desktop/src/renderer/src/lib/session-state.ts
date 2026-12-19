import type {
  AgentLaunchInput,
  AgentLaunchResult,
  AppConfig,
  AgentSessionControl,
  AgentSessionRecoveryCandidate,
  DesktopAgentTimelineSnapshot as AgentTimelineSnapshot,
  RuntimeEvent,
  RuntimeEndpointWarning,
  RuntimeSnapshot,
  SessionControl,
  SessionSnapshot
} from '../../../shared/contracts'
import { retainedTaskTimes, runInterruptionFact } from '../../../shared/contracts'
import { nativeActivityConflicted, nativeBindingKey, pickNativeSourceFacts } from '../../../shared/agent-native-source'
import { configValuesEqual } from '../../../shared/config-edit'
import type { AgentMuxEvidence, AgentMuxRunRef, AgentMuxAttachmentGapObservation, AgentMuxOutputGapCauses, AgentMuxLifecycleDiagnosticSource } from '@agentmux/core'
import { agentInteractionActiveRequest, agentInteractionResponseUnavailableReason } from '@agentmux/core/agent-interaction-state'
import { agentPromptNotApplied, agentPromptPredecessor } from '@agentmux/core/prompt-condition'
import { applyAgentTimelineEvent } from '@agentmux/core/timeline'
import { agentDisplayState, isAgentActivityStatusSource, currentAgentSemanticStatus, isNativeActivitySource, nativeActivitySourceConflicted } from '@agentmux/core/agent-status'
// 进程事实的投影走 node-free 子路径，与主进程侧 import 的是同一个模块（包根那条链拖 node:crypto，
// renderer 引不动）。
import { projectRunProcessStatus, runExitFacts } from '@agentmux/core/run-status'
import type { WorkspaceLayout } from '@agentmux/layout'
import {
  findWorkbenchRegion,
  removeWorkbenchRegion,
  removeTabsFromLayouts,
  replaceWorkbenchRegion,
  retainNavigationSourcesAfterRemoval,
  updateWorkbenchRegion,
  workbenchSurfaces,
  type LauncherWorkbenchSurface,
  type WorkbenchSurface,
  type WorkbenchTab
} from './workbench-tabs'
import { isSessionSurface } from './workbench-surface-kinds'
import { agentSessionPresentationIndex, recoveryCandidateFor, replaceRecoveryCandidate, replaceSessionPresentationAt, retainAgentPresentationPositions, uniqueSessionPresentation } from './session-presentation'
import { shallow } from 'zustand/shallow'
import { applyCapturedTimelineAppendPreview, applyCapturedTimelinePresentation, compactCapturedTimeline,
  type CapturedTimelinePresentation } from './captured-timeline-presentation'
import { patchSessionTimelines, preserveTimelineInputs } from './session-timeline-patch'

export type SessionViewMode = 'terminal' | 'activity'

type ContinuityFacts = Pick<Extract<SessionSnapshot, { kind: 'agent' }>, 'continuity' | 'continuityOperations'>
/** One isolated client graph. Call only after accepting the original Session owner. */
export function projectContinuityFacts(source: ContinuityFacts, previous?: ContinuityFacts): ContinuityFacts {
  if (!source.continuity && !source.continuityOperations) return {}
  if (previous && configValuesEqual(previous.continuity, source.continuity) &&
    configValuesEqual(previous.continuityOperations, source.continuityOperations)) return {
    ...(previous.continuity ? { continuity: previous.continuity } : {}),
    ...(previous.continuityOperations ? { continuityOperations: previous.continuityOperations } : {})
  }
  const operation = source.continuity && source.continuityOperations && Object.hasOwn(source.continuityOperations, source.continuity.operationId)
    ? source.continuityOperations[source.continuity.operationId] : undefined
  const continuity = operation && configValuesEqual(source.continuity, operation) ? operation : source.continuity
  if (!previous) return structuredClone({ ...(continuity ? { continuity } : {}),
    ...(source.continuityOperations ? { continuityOperations: source.continuityOperations } : {}) })
  const copies = new WeakMap<object, object>()
  const continuityOperations = source.continuityOperations && copyContinuitySubtree(previous.continuityOperations, source.continuityOperations, copies)
  const shared = continuity && continuity === operation ? continuityOperations![continuity.operationId]
    : continuity && copyContinuitySubtree(previous.continuity, continuity, copies)
  return { ...(shared ? { continuity: shared } : {}), ...(continuityOperations ? { continuityOperations } : {}) }
}

// Continuity is acyclic structured data. Copy changed branches directly, without first
// cloning their unchanged large strings. The per-call map also preserves shared children.
function copyContinuitySubtree<T>(previous: unknown, source: T, copies: WeakMap<object, object>): T {
  if (!source || typeof source !== 'object') return source
  const known = copies.get(source)
  if (known) return known as T
  const before = previous && typeof previous === 'object' && Array.isArray(previous) === Array.isArray(source)
    ? previous as Record<string, unknown> : undefined
  const keys = Object.keys(source), after = source as Record<string, unknown>
  let same = !!before && Object.keys(before).length === keys.length &&
    (!Array.isArray(source) || (previous as unknown[]).length === source.length)
  const entries = keys.map(key => {
    const owned = !!before && Object.hasOwn(before, key)
    const value = copyContinuitySubtree(owned ? before[key] : undefined, after[key], copies)
    same &&= owned && Object.is(value, before![key])
    return [key, value] as const
  })
  const result = same ? previous as object : Array.isArray(source) ? new Array(source.length) : Object.fromEntries(entries)
  if (!same && Array.isArray(source)) for (const [key, value] of entries) {
    Object.defineProperty(result, key, { value, enumerable: true, writable: true, configurable: true })
  }
  copies.set(source, result)
  return result as T
}

/** Renderer-only live provenance on the original timeline slot. Never persisted or transported by Core. */
export type RendererAgentTimelineSnapshot = CapturedTimelinePresentation & {
  liveTool?: { itemId: string; hostId: string; runId: string; epoch: number; observedAt: number; startedAt: number }
}

function clearedLiveTool(original: RendererAgentTimelineSnapshot | undefined): RendererAgentTimelineSnapshot | undefined {
  if (!original?.liveTool) return
  const { liveTool: _liveTool, ...history } = original
  return history
}

function clearLiveTool(timelines: SessionProjectionState['timelines'], sessionId: string): SessionProjectionState['timelines'] {
  const history = clearedLiveTool(timelines[sessionId])
  return history ? patchSessionTimelines(timelines, { [sessionId]: history }) : timelines
}

export type SessionProjectionState = {
  recoveryCandidates?: RuntimeSnapshot['recoveryCandidates']
  displacedAgentSessionIds?: string[]
  noticeReadReceipts?: Record<string, Record<string, string>>
  sessions: SessionSnapshot[]
  timelines: Record<string, RendererAgentTimelineSnapshot>
  pendingAgentLaunches: Record<string, PendingAgentLaunch>
  tabs: Record<string, WorkbenchTab>
  layouts: Record<string, WorkspaceLayout>
  viewModes: Record<string, SessionViewMode>
}

type AgentTimelineRuntimeEvent = RuntimeEvent & {
  event: Extract<RuntimeEvent['event'], { type: 'agent-timeline' }>
}

export type PendingAgentLaunch = {
  /** Exact submitted request, captured before launch; never reconstructed from an editable draft. */
  request?: Pick<AgentLaunchInput, 'executorId'> & Partial<AgentLaunchInput> & { goalPmo?: import('@agentmux/host/goal-pmo-origin').GoalPmoIntent }
  /** The Focus Launcher request survives restart before its reply, including an in-place retry. */
  retainUntilReply?: true
  /** The client lost confirmation of this invocation's outcome. */
  requestIssue?: { message: string; code: string | null
    storageCapacity?: import('@agentmux/core/delivery-attempt').DeliveryFailure['storageCapacity']
    executionRecovery?: import('../../../shared/contracts').AgentExecutionRecoveryReference }
  events: RuntimeEvent[]
  overflowed: boolean
  /** Accepted Core identity while optional display reads are unavailable. */
  created?: AgentLaunchResult['created']
  projectionFailures?: AgentLaunchResult['projectionFailures']
}

/** A late producer can report only against its original request, never a replacement. */
export function reducePendingAgentLaunchIssue(state: SessionProjectionState, agentSessionId: string,
  expected: { hostId: string; createOperationId: string | undefined }, issue: NonNullable<PendingAgentLaunch['requestIssue']>): SessionProjectionState {
  const pending = state.pendingAgentLaunches[agentSessionId]
  if (!expected.createOperationId || pending?.request?.createOperationId !== expected.createOperationId || pending.request.hostId !== expected.hostId) return state
  return { ...state, pendingAgentLaunches: { ...state.pendingAgentLaunches, [agentSessionId]: { ...pending, requestIssue: issue } } }
}

/** A read can enrich only its exact original failed workface; it does not create/adopt a Session. */
export function reduceLegacyExecutionReference(state: SessionProjectionState,
  origin: { tabId: string; regionId: string; agentSessionId: string }, request: NonNullable<PendingAgentLaunch['request']>,
  target: import('../../../shared/contracts').AgentExecutionRecoveryReference): SessionProjectionState {
  const pending = state.pendingAgentLaunches[origin.agentSessionId], region = state.tabs[origin.tabId]?.regions[origin.regionId]
  if (!pending?.requestIssue || pending.request !== request || region?.kind !== 'agent' || region.sessionId !== origin.agentSessionId ||
    state.sessions.some(session => session.id === origin.agentSessionId) || target.reference.agentSessionId !== origin.agentSessionId ||
    target.reference.createOperationId !== request.createOperationId) return state
  return reducePendingAgentLaunchIssue(state, origin.agentSessionId, { hostId: request.hostId ?? '', createOperationId: request.createOperationId },
    { ...pending.requestIssue, executionRecovery: target })
}

/** The native user document retains original invocations, without Runtime event buffers. */
export type RetainedPendingAgentLaunches = Record<string, Pick<PendingAgentLaunch, 'request' | 'requestIssue'>>
let previousRetainedLaunches: RetainedPendingAgentLaunches = {}
let previousPendingLaunches: Record<string, PendingAgentLaunch> | undefined
export function retainedPendingAgentLaunches(pending: Record<string, PendingAgentLaunch>): RetainedPendingAgentLaunches {
  if (pending === previousPendingLaunches) return previousRetainedLaunches
  previousPendingLaunches = pending
  const next: RetainedPendingAgentLaunches = {}
  for (const [id, value] of Object.entries(pending)) {
    if ((!value.requestIssue && !value.retainUntilReply) || !value.request?.hostId || !value.request.createOperationId) continue
    const previous = previousRetainedLaunches[id]
    next[id] = previous?.request === value.request && previous.requestIssue === value.requestIssue
      ? previous : { request: value.request, ...(value.requestIssue ? { requestIssue: value.requestIssue } : {}) }
  }
  // Event-only changes must not serialize the whole workbench again.
  if (Object.keys(next).length === Object.keys(previousRetainedLaunches).length &&
    Object.entries(next).every(([id, value]) => previousRetainedLaunches[id] === value)) return previousRetainedLaunches
  return previousRetainedLaunches = next
}
export function restoredPendingAgentLaunches(retained: RetainedPendingAgentLaunches | undefined): Record<string, PendingAgentLaunch> {
  const pending: Record<string, PendingAgentLaunch> = {}
  if (!retained || typeof retained !== 'object' || Array.isArray(retained)) return pending
  for (const [id, value] of Object.entries(retained)) {
    const request = value?.request, issue = value?.requestIssue
    if (!request || typeof request.executorId !== 'string' || typeof request.hostId !== 'string' ||
      typeof request.createOperationId !== 'string' || !request.createOperationId ||
      request.prompt !== undefined && typeof request.prompt !== 'string') continue
    if (issue !== undefined) {
      if (typeof issue?.message !== 'string' || !(issue.code === null || typeof issue.code === 'string')) continue
      pending[id] = { request, requestIssue: issue, events: [], overflowed: false }
    } else if (request.agentSessionId === id && request.launcher?.tabId && request.launcher.regionId && request.executionWorkspaceId) {
      pending[id] = { request, requestIssue: {
        message: 'Desktop restarted before receiving the original launch result.', code: 'AGENT_CREATION_UNCONFIRMED'
      }, events: [], overflowed: false }
    }
  }
  return pending
}

/** Locates only the original client's unknown request. It grants no Core creation or input fact. */
export function pendingAgentLaunchSource(pending: PendingAgentLaunch | undefined, tabId: string, regionId: string) {
  const request = pending?.request
  return pending?.requestIssue && request?.createOperationId && request.hostId &&
    request.launcher?.tabId === tabId && request.launcher.regionId === regionId ? request : undefined
}

/** Core retains its original Launcher until creation is confirmed; restore this client's pending presentation only. */
export function restorePendingAgentLaunchWorkfaces(tabs: Record<string, WorkbenchTab>, pending: Record<string, PendingAgentLaunch>, config: AppConfig): Record<string, WorkbenchTab> {
  const candidates = Object.entries(pending).flatMap(([sessionId, value]) => {
    const slot = value.request?.launcher
    const request = slot ? pendingAgentLaunchSource(value, slot.tabId, slot.regionId) : undefined
    if (!slot || !request) return []
    const tab = tabs[slot.tabId], surface = tab?.regions[slot.regionId]
    const execution = config.workspaces.find(item => item.id === request.executionWorkspaceId)
    const resourceId = request.toolWorkspace?.id ?? request.executionWorkspaceId
    const resource = config.workspaces.find(item => item.id === resourceId)
    if (surface?.kind !== 'launcher' || surface.workspaceId !== resourceId ||
      (surface.agentWorkspaceId ?? surface.workspaceId) !== request.executionWorkspaceId ||
      !execution || execution.hostId !== request.hostId || execution.path !== request.workspacePath ||
      !resource || request.toolWorkspace && (resource.hostId !== request.toolWorkspace.hostId || resource.path !== request.toolWorkspace.path) ||
      !config.hosts.some(host => host.id === request.hostId) ||
      surface.executorId && surface.executorId !== request.executorId ||
      surface.agentExecutor && (surface.agentExecutor.hostId !== request.hostId || surface.agentExecutor.executorId !== request.executorId || surface.agentExecutor.executorRevision !== request.executorRevision)) return []
    return [{ sessionId, slot, workspaceId: execution.id }]
  })
  const counts = new Map<string, number>()
  for (const { slot } of candidates) { const key = JSON.stringify([slot.tabId, slot.regionId]); counts.set(key, (counts.get(key) ?? 0) + 1) }
  let next = tabs
  for (const { sessionId, slot, workspaceId } of candidates) {
    // Two unresolved requests cannot choose their visible owner by insertion order or time.
    if (counts.get(JSON.stringify([slot.tabId, slot.regionId])) !== 1) continue
    if (next === tabs) next = { ...tabs }
    next[slot.tabId] = replaceWorkbenchRegion(next[slot.tabId]!, slot.regionId,
      { regionId: slot.regionId, kind: 'agent', phase: 'launching', workspaceId, sessionId })
  }
  return next
}

/** The original Core call owns retry eligibility; this only locates its current display fact. */
function isPendingLaunchStorageWait(pending: PendingAgentLaunch | undefined, agentSessionId: string, event: RuntimeEvent): boolean {
  return Boolean(pending && !pending.created && pending.request?.hostId === event.hostId &&
    event.event.type === 'agent-error' && event.event.agentSessionId === agentSessionId &&
    event.event.code === 'AGENT_CREATION_WAITING_FOR_STORAGE')
}

export function pendingAgentLaunchStorageWait(pending: PendingAgentLaunch | undefined, agentSessionId: string):
  Extract<RuntimeEvent['event'], { type: 'agent-error' }> | undefined {
  const latest = pendingAgentLaunchResourceDiagnostic(pending, agentSessionId)
  return latest?.code === 'AGENT_CREATION_WAITING_FOR_STORAGE' ? latest : undefined
}

/** Display only: this is not permission to create or evidence that a Run exists. */
export function pendingAgentLaunchResourceDiagnostic(pending: PendingAgentLaunch | undefined, agentSessionId: string):
  Extract<RuntimeEvent['event'], { type: 'agent-error' }> | undefined {
  if (!pending || pending.created) return undefined
  for (let index = pending.events.length - 1; index >= 0; index--) {
    const latest = pending.events[index]!
    if (latest.hostId !== pending.request?.hostId || latest.event.type !== 'agent-error' || latest.event.agentSessionId !== agentSessionId) continue
    return latest.event.code === 'AGENT_CREATION_WAITING_FOR_STORAGE' || latest.event.code === 'AGENT_CREATION_RESOURCE_RETRY_STOPPED' ? latest.event : undefined
  }
  return undefined
}

export type RuntimeEventReduction = {
  state: SessionProjectionState
  timelineGapSessionId?: string
  sessionMembershipGap?: boolean
}

const MAX_PENDING_AGENT_LAUNCH_EVENTS = 256

function withoutKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  const next = { ...record }
  delete next[key]
  return next
}

function sameRun(left: AgentMuxRunRef, right: AgentMuxRunRef): boolean {
  return left.runId === right.runId
}

function ownsRunEvent(
  session: SessionSnapshot,
  agentSessionId: string | undefined,
  run: AgentMuxRunRef
): boolean {
  return (session.kind === 'agent' ? session.control.agentSessionId === agentSessionId : session.id === run.runId) && sameRun(session.control.run, run)
}

function acceptsAgentEvidence(session: SessionSnapshot, evidence: AgentMuxEvidence): boolean {
  return evidence.run === undefined || sameRun(session.control.run, evidence.run)
}

function acceptsAgentSessionTransition(
  session: Extract<SessionSnapshot, { kind: 'agent' }>,
  incoming: Extract<RuntimeEvent['event'], { type: 'agent-session' }>['session']
): boolean {
  if (session.control.agentSessionId !== incoming.agentSessionId) return false
  if (sameRun(session.control.run, incoming.run) && nativeBindingKey(session) === nativeBindingKey(incoming) &&
    (incoming.semanticStatus?.currentActivityRevision ?? 0) < (session.semanticStatus?.currentActivityRevision ?? 0)) return false
  if (incoming.updatedAt < session.agentSessionUpdatedAt) return false
  if (incoming.updatedAt === session.agentSessionUpdatedAt) return sameRun(session.control.run, incoming.run)
  if (sameRun(session.control.run, incoming.run)) return true
  return incoming.retiredRuns.some((run) => sameRun(run, session.control.run))
}

/** A diagnostic explains a failed step; only Session/Run facts can change Agent status. */
const GAP_CAUSE_LABELS: Record<keyof AgentMuxOutputGapCauses, string> = {
  liveEventPressure: 'Runtime output pressure', subscriberLag: 'slow Attachment subscriber',
  sourceDiscontinuity: 'source output discontinuity', terminalCatchup: 'terminal catch-up',
  geometryLag: 'missed terminal geometry', clientViewPressure: 'client view pressure', unknown: 'unknown'
}

/** Display recovery-relevant facts from this observation without inferring permanent loss. */
function gapObservationDetail(o: AgentMuxAttachmentGapObservation): string {
  const origin = o.origins.daemon ? o.origins.client ? 'mixed (daemon + client)' : 'daemon' : 'client'
  return `\nOrigin: ${origin}. Attachment: ${o.attachmentId}; Run: ${o.runId}.` +
    `\nRuntime: ${o.runtime?.runtimeId ?? 'unknown'}; Native instance: ${o.runtime?.daemonInstanceId ?? 'unknown'}.` +
    `\nSDK received output head: ${o.receivedOutputHeadByte ?? 'unknown'}; continuous delivery through: ${o.deliveredThroughByte ?? 'unknown'}.` +
    `\nRequested after byte: ${o.requestedAfterByte}; recovery after byte: ${o.recoveryAfterByte}; decoded output missed by this observation: ${o.missingOutputBytes ?? 'unknown'}.` +
    `\nThese are Attachment observations, not proof of permanent history loss, Renderer parsing or Input delivery.`
}

export function runtimeDiagnosticNotice(
  state: Pick<SessionProjectionState, 'sessions'> & Partial<Pick<SessionProjectionState, 'pendingAgentLaunches'>>,
  event: RuntimeEvent
): { message: string; summary: string; subject?: SessionControl; cause?: 'AGENT_NATIVE_IDENTITY_UNCONFIRMED'; runtimeOperation?: RuntimeOperationNotice } | null {
  const core = event.event
  if (core.type !== 'agent-error') return null
  // The exact pending Region displays this ongoing Core wait and settles it on creation.
  // An absent or different Host/Session owner still requires the global diagnostic.
  if (core.agentSessionId && isPendingLaunchStorageWait(state.pendingAgentLaunches?.[core.agentSessionId], core.agentSessionId, event)) return null
  const run = core.evidence.run
  let session: SessionSnapshot | undefined
  if (core.agentSessionId) {
    const named = state.sessions.filter(item => item.kind === 'agent' && item.id === core.agentSessionId)
    if (named.length > 0) {
      const current = named.filter(item => item.hostId === event.hostId && (!run || sameRun(item.control.run, run)))
      // An explicit Agent identity cannot be reassigned to another Session by its Run.
      if (current.length !== 1) {
        // A complete failure of an original operation remains readable after
        // that Run changes. It is not a state or subject of the replacement.
        // Existing identity/source notices still settle with their original Run.
        if (!core.lifecycle && core.code !== 'AGENT_CREATION_WAITING_FOR_STORAGE' && (!core.failure || core.code === 'AGENT_NATIVE_IDENTITY_UNCONFIRMED' ||
          core.code === 'AGENT_NATIVE_SOURCE_UNCONFIRMED')) return null
      } else session = current[0]
    }
  } else if (run) {
    const current = state.sessions.filter(item => item.hostId === event.hostId && sameRun(item.control.run, run))
    if (current.length === 1) session = current[0]
  }
  // Membership reconciliation may replay a wait after the original create reply.
  // An exact confirmed Session settles that pre-Start notice, including its queued copy.
  if (session?.kind === 'agent' && core.code === 'AGENT_CREATION_WAITING_FOR_STORAGE') return null
  const confirmed = run !== undefined ? session : undefined
  // The exact Core source observation has its persistent Region service window.
  // Do not duplicate that fact in an unrelated global error that survives its resolution.
  // Missing facts and failed persistence still need the original diagnostic surface.
  if (confirmed?.kind === 'agent' && confirmed.nativeSourceObservation?.run.runId === run?.runId &&
    (core.code === 'AGENT_NATIVE_SOURCE_UNCONFIRMED' || core.code === 'AGENT_NATIVE_IDENTITY_UNCONFIRMED')) return null
  const scope = session
    ? `${session.kind === 'agent' ? 'Agent' : 'Terminal'} "${session.label}" on host "${event.hostId}"`
    : core.agentSessionId
      ? `Agent "${core.agentSessionId}" on host "${event.hostId}"`
      : `Host "${event.hostId}"`
  const mode = confirmed
    ? confirmed.kind === 'agent'
      ? `Last confirmed Agent state: ${confirmed.status.state}; Run state: ${confirmed.processState}.`
      : `Last confirmed Run state: ${confirmed.processState}.`
    : 'The affected current Session could not be confirmed.'
  const recovery = core.code === 'OUTPUT_GAP'
    ? 'Refresh the terminal observation to check available output. This does not establish complete history or confirm input delivery.'
    : 'Check the terminal and error details before choosing a recovery action.'
  const gap = core.code === 'OUTPUT_GAP' ? core.evidence.outputGap : undefined
  const observation = gap
    ? `\nObserved at (Unix ms): ${core.evidence.observedAt}. Gap phase: ${gap.kind}. Cause: ${gap.kind === 'live-stream' ? Object.entries(gap.causes).filter(([, observed]) => observed).map(([cause]) => GAP_CAUSE_LABELS[cause as keyof AgentMuxOutputGapCauses]).join(', ') : 'unknown'}.` +
      (gap.kind === 'live-stream'
        ? `\nGap latest output byte: ${gap.latestOutputBytes}. Core published-through byte: ${gap.publishedThroughByte ?? 'unknown'}. Representation: ${gap.representation ?? 'unknown'}.\nThe publication boundary is not a Renderer parsing or Input acknowledgement.` + gapObservationDetail(gap.observation)
        : `\nReplay requested after byte: ${gap.requestedAfterByte}. First available byte: ${gap.firstAvailableByte}. Snapshot latest output byte: ${gap.latestOutputBytes}.`)
    : ''
  const summary = `${scope}${run ? `; Run "${run.runId}"` : ''}: ${core.code}: ${core.message}`
  return {
    message: `${summary}\n\nDiagnostic:\nSource: ${core.evidence.source}. ${mode}${observation}\n${recovery}` +
      (core.failure ? `\n\nOriginal failure:\n${JSON.stringify(core.failure, null, 2)}` : ''),
    summary,
    ...(core.lifecycle && core.agentSessionId ? { runtimeOperation: { hostId: event.hostId, agentSessionId: core.agentSessionId,
      lifecycle: core.lifecycle, observedAt: core.evidence.observedAt } } : {}),
    ...(confirmed ? { subject: confirmed.control } : {}),
    // Only an absent main identity has this success condition. Source conflicts and failed
    // persistence retain their own cause; matching text or a generic error code cannot settle them.
    ...(confirmed?.kind === 'agent' && !confirmed.nativeHandle && !confirmed.observedNativeHandle &&
      !confirmed.nativeSourceObservation && core.evidence.source === 'agentmux' &&
      core.code === 'AGENT_NATIVE_IDENTITY_UNCONFIRMED' ? { cause: core.code } : {})
  }
}

/** Notification provenance only. Run absence is retained; this is never a Session control. */
export type RuntimeOperationNotice = {
  hostId: string
  agentSessionId: string
  lifecycle: AgentMuxLifecycleDiagnosticSource
  observedAt: number
  /** Reading history after the original Core owner confirmed this operation. */
  resolvedAt?: number
}

export function ownsSessionLaunch(
  surface: WorkbenchSurface | undefined,
  kind: 'agent' | 'terminal',
  sessionId: string
): boolean {
  return surface?.kind === kind && surface.phase === 'launching' && surface.sessionId === sessionId
}

export function reduceSessionLaunchAttached(
  state: SessionProjectionState,
  regionId: string,
  session: SessionSnapshot
): SessionProjectionState {
  const owner = findWorkbenchRegion(state.tabs, regionId)
  if (!owner || !ownsSessionLaunch(owner.surface, session.kind, session.id)) return state
  const projected = {
    ...state,
    sessions: [...state.sessions.filter((item) => item.id !== session.id), session]
  }
  const tab = projected.tabs[owner.tab.id]
  return {
    ...projected,
    tabs: tab
      ? {
          ...projected.tabs,
          [tab.id]: updateWorkbenchRegion(tab, regionId, (surface) => (
            isSessionSurface(surface)
              ? { ...surface, phase: 'attached' }
              : surface
          ))
        }
      : projected.tabs
  }
}

function workingToolEpoch(session: SessionSnapshot): number | undefined {
  return session.kind === 'agent' && session.status.state === 'working' && !session.pendingInteraction &&
    session.semanticStatus?.state === 'working' ? session.semanticStatus.stateEnteredAt : undefined
}

function retainedLiveTool(previous: RendererAgentTimelineSnapshot | undefined, session: SessionSnapshot,
  epoch = workingToolEpoch(session)): RendererAgentTimelineSnapshot['liveTool'] {
  const live = previous?.liveTool
  return epoch !== undefined && live?.hostId === session.hostId && live.runId === session.control.run.runId && live.epoch === epoch ? live : undefined
}

function acceptsCurrentToolEvent(session: SessionSnapshot, event: AgentTimelineRuntimeEvent, epoch: number | undefined, observedAt = 0): boolean {
  const { evidence, mutation, agentSessionId } = event.event
  const updateAt = mutation.type === 'update' ? mutation.updatedAt : mutation.item.updatedAt
  return epoch !== undefined && event.hostId === session.hostId && session.kind === 'agent' && agentSessionId === session.control.agentSessionId && mutation.agentSessionId === session.control.agentSessionId &&
    evidence.run?.runId === session.control.run.runId && ['native-hook', 'acp'].includes(evidence.source) &&
    evidence.observedAt >= epoch && evidence.observedAt >= observedAt && updateAt >= epoch &&
    (mutation.type === 'update' || mutation.item.createdAt >= epoch)
}

function projectLiveTool(previous: RendererAgentTimelineSnapshot | undefined, session: SessionSnapshot, event: AgentTimelineRuntimeEvent): RendererAgentTimelineSnapshot['liveTool'] {
  const epoch = workingToolEpoch(session), retained = retainedLiveTool(previous, session, epoch)
  const core = event.event, evidence = core.evidence, mutation = core.mutation
  if (!acceptsCurrentToolEvent(session, event, epoch, retained?.observedAt)) return retained
  const updateAt = mutation.type === 'update' ? mutation.updatedAt : mutation.item.updatedAt
  if (mutation.type === 'update') {
    // Updates cannot promote an unknown historical item into a live tool. Its exact admitted start is required.
    if (!retained || retained.itemId !== mutation.itemId || updateAt < retained.startedAt) return retained
    return mutation.status === 'complete' || mutation.status === 'failed' ? undefined : { ...retained, observedAt: evidence.observedAt }
  }
  const item = mutation.item
  if (session.kind !== 'agent' || item.agentSessionId !== session.control.agentSessionId || item.kind !== 'tool_call') return retained
  if (item.status !== 'streaming') return retained?.itemId === item.id && item.createdAt === retained.startedAt && updateAt >= retained.startedAt ? undefined : retained
  if (item.createdAt < epoch!) return retained
  return { itemId: item.id, hostId: session.hostId, runId: session.control.run.runId, epoch: epoch!, observedAt: evidence.observedAt, startedAt: item.createdAt }
}

function eventAgentSessionId(event: RuntimeEvent['event']): string | null {
  if (event.type === 'agent-timeline' || event.type === 'agent-timeline-append-preview' || event.type === 'agent-status') return event.agentSessionId
  if (event.type === 'interaction') return event.request.agentSessionId
  if (event.type === 'agent-session') return event.session.agentSessionId
  if (
    event.type === 'process-state' ||
    event.type === 'run-service' ||
    event.type === 'agent-error' ||
    event.type === 'run-removed'
  ) return event.agentSessionId ?? null
  return null
}

/** Keep local slots only when the native identity, Host and original Run select one presentation. */
export function runtimeEventSession(sessions: SessionSnapshot[], event: RuntimeEvent): SessionSnapshot | undefined {
  return runtimeEventTarget(sessions, event, eventAgentSessionId(event.event))?.session
}

function runtimeEventTarget(sessions: SessionSnapshot[], event: RuntimeEvent, id: string | null) {
  if (id === null) return undefined
  const core = event.event
  const run = core.type === 'agent-session' ? core.session.run
    : 'run' in core ? core.run : 'evidence' in core ? core.evidence.run : undefined
  let target: { position: number, session: SessionSnapshot } | undefined
  for (const position of agentSessionPresentationIndex(sessions).positionsForAgent(event.hostId, id)) {
    const session = sessions[position]!
    if (session.kind !== 'agent' || session.hostId !== event.hostId) continue
    if (session.id !== id && (!run || !sameRun(session.control.run, run)) &&
      !(core.type === 'agent-session' && acceptsAgentSessionTransition(session, core.session))) continue
    if (target) return undefined
    target = { position, session }
  }
  return target
}

export function pendingAgentLaunchEventId(
  state: SessionProjectionState,
  event: RuntimeEvent
): string | null {
  const agentSessionId = eventAgentSessionId(event.event)
  return agentSessionId !== null &&
    !agentSessionPresentationIndex(state.sessions).has(agentSessionId) &&
    state.pendingAgentLaunches[agentSessionId] !== undefined
    ? agentSessionId
    : null
}

export function ownsPendingAgentLaunchEvent(
  state: SessionProjectionState,
  event: RuntimeEvent
): boolean {
  return pendingAgentLaunchEventId(state, event) !== null
}

export function bufferPendingAgentEvent(
  state: SessionProjectionState,
  event: RuntimeEvent,
  agentSessionId: string
): SessionProjectionState {
  const current = state.pendingAgentLaunches[agentSessionId]
  if (!current) return state
  const events = [...current.events, event]
  return {
    ...state,
    pendingAgentLaunches: {
      ...state.pendingAgentLaunches,
      [agentSessionId]: {
        ...current,
        events: events.slice(-MAX_PENDING_AGENT_LAUNCH_EVENTS),
        overflowed: current.overflowed || events.length > MAX_PENDING_AGENT_LAUNCH_EVENTS
      }
    }
  }
}

export function discardPendingAgentLaunch(
  state: SessionProjectionState,
  agentSessionId: string
): SessionProjectionState {
  if (!state.pendingAgentLaunches[agentSessionId]) return state
  return {
    ...state,
    pendingAgentLaunches: withoutKey(state.pendingAgentLaunches, agentSessionId)
  }
}

function projectAgentLaunchResult(
  state: SessionProjectionState,
  result: AgentLaunchResult
): RuntimeEventReduction {
  const id = result.created.agentSessionId
  const pending = state.pendingAgentLaunches[id]
  const current = state.sessions.find((session) => session.id === id)
  // A later canonical Run must never be replaced by an old creation receipt.
  const newer = current?.kind === 'agent' &&
    !sameRun(current.control.run, result.created.run) && current.updatedAt >= result.created.updatedAt
  const incoming = !newer && result.session?.id === id &&
    sameRun(result.session.control.run, result.created.run) ? result.session : undefined
  const session = incoming && current?.kind === 'agent' && current.updatedAt > incoming.updatedAt
    ? current : incoming
  const timeline = result.timeline?.agentSessionId === id ? result.timeline : undefined
  const failures = newer ? [] : result.projectionFailures
  const unresolved = !newer && (!session || !timeline || failures.length > 0)
  let projected: SessionProjectionState = {
    ...state,
    ...(session ? { sessions: [...state.sessions.filter((item) => item.id !== id), session] } : {}),
    ...(timeline && (!state.timelines[id] || timeline.revision > state.timelines[id].revision)
      ? { timelines: patchSessionTimelines(state.timelines, { [id]: timeline }) } : {}),
    pendingAgentLaunches: unresolved
      ? { ...state.pendingAgentLaunches, [id]: {
          ...pending, events: session ? [] : pending?.events ?? [], overflowed: pending?.overflowed ?? false,
          created: result.created, projectionFailures: failures
        } }
      : withoutKey(state.pendingAgentLaunches, id)
  }
  let gap = Boolean(session && !timeline)
  if (session) for (const buffered of pending?.events ?? []) {
    const reduced = projectRuntimeEvent(projected, buffered)
    projected = reduced.state
    gap ||= reduced.timelineGapSessionId === id
  }
  return { state: projected, ...(gap ? { timelineGapSessionId: id } : {}) }
}

export function reduceAgentSessionLaunchAttached(
  state: SessionProjectionState,
  regionId: string,
  result: AgentLaunchResult
): RuntimeEventReduction {
  const owner = findWorkbenchRegion(state.tabs, regionId)
  // The Core producer can publish this exact attached Session before its IPC reply.
  if (!owner || owner.surface.kind !== 'agent' || owner.surface.sessionId !== result.created.agentSessionId) return { state }
  const attached = {
    ...state,
    tabs: { ...state.tabs, [owner.tab.id]: updateWorkbenchRegion(owner.tab, regionId, (surface) => (
      surface.kind === 'agent' ? { ...surface, phase: 'attached' } : surface
    )) }
  }
  return projectAgentLaunchResult(attached, result)
}

export function reduceDetachedAgentLaunch(
  state: SessionProjectionState,
  result: AgentLaunchResult
): RuntimeEventReduction {
  return projectAgentLaunchResult(state, result)
}

export function reduceTimelineSnapshot(
  state: SessionProjectionState,
  timeline: AgentTimelineSnapshot,
  sessionId = timeline.agentSessionId,
  control?: AgentSessionControl
): SessionProjectionState {
  return reduceTimelineSnapshots(state, [{ timeline, sessionId, control }])
}

export function reduceTimelineSnapshots(
  state: SessionProjectionState,
  observations: ReadonlyArray<{ timeline: AgentTimelineSnapshot; sessionId: string; control?: AgentSessionControl | undefined }>
): SessionProjectionState {
  const changed: Record<string, RendererAgentTimelineSnapshot> = Object.create(null)
  let pendingAgentLaunches = state.pendingAgentLaunches
  const resolved = new Set<string>()
  for (const { timeline, sessionId, control } of observations) {
    const session = uniqueSessionPresentation(state.sessions, sessionId)
    const id = timeline.agentSessionId
    if (session?.kind !== 'agent' || session.control.agentSessionId !== id ||
      (control && (session.control.hostId !== control.hostId || id !== control.agentSessionId))) continue
    const retained = changed[sessionId] ?? state.timelines[sessionId]
    // Revisions only order observations from the same original history source.
    const current = retained?.agentSessionId === id && retained.routeHostId === timeline.routeHostId && (retained.sourceHostId === undefined ||
      timeline.sourceHostId === undefined || retained.sourceHostId === timeline.sourceHostId) ? retained : undefined
    if (!current || timeline.revision >= current.revision) {
      const items = current && configValuesEqual(current.items, timeline.items) ? current.items : timeline.items
      const stream = current && configValuesEqual(current.stream, timeline.stream) ? current.stream : timeline.stream
      const observed = { ...timeline, items, ...(stream === undefined ? {} : { stream }) }
      if (!current || !configValuesEqual(current, observed)) changed[sessionId] = observed
    }
    if (control && session.timelineObservation && sameRun(session.control.run, control.run) &&
      sameRun(session.timelineObservation.run, control.run)) resolved.add(sessionId)
    const pending = pendingAgentLaunches[id]
    const failures = pending?.projectionFailures
    if (pending?.created && failures) {
      const remaining = failures.filter(failure => failure.step !== 'timeline')
      if (!remaining.length || remaining.length < failures.length) {
        if (pendingAgentLaunches === state.pendingAgentLaunches) pendingAgentLaunches = { ...pendingAgentLaunches }
        if (remaining.length) pendingAgentLaunches[id] = { ...pending, projectionFailures: remaining }
        else delete pendingAgentLaunches[id]
      }
    }
  }
  const timelines = patchSessionTimelines(state.timelines, changed)
  if (!resolved.size && timelines === state.timelines && pendingAgentLaunches === state.pendingAgentLaunches) return state
  const sessions = resolved.size
    ? retainAgentPresentationPositions(state.sessions, state.sessions.map(session => {
      if (session.kind !== 'agent' || !resolved.has(session.id)) return session
      const { timelineObservation: _resolved, ...recovered } = session
      return recovered
    }))
    : state.sessions
  return { ...state, timelines, pendingAgentLaunches, sessions }
}

export function removeSessionProjection(
  state: SessionProjectionState,
  sessionId: string
): SessionProjectionState {
  // A startup snapshot can leave a saved Region projected before its Session has ever been
  // published into Renderer state. Cleanup must still remove that orphan Region; otherwise the
  // title survives as an empty Tab forever even though the Session list is already canonical.
  const hasProjectedSession = state.sessions.some((session) => session.id === sessionId)
  const hasProjectedView = Object.values(state.tabs).some((tab) => workbenchSurfaces(tab).some((surface) => (
    isSessionSurface(surface) && surface.sessionId === sessionId
  )))
  if (!hasProjectedSession && !hasProjectedView) return state
  const removedTabIds: string[] = []
  const tabs = { ...state.tabs }
  for (const tab of Object.values(state.tabs)) {
    const removedRegionIds = workbenchSurfaces(tab).flatMap((surface) => (
      isSessionSurface(surface) && surface.sessionId === sessionId
        ? [surface.regionId]
        : []
    ))
    let nextTab: WorkbenchTab | null = tab
    for (const regionId of removedRegionIds) {
      if (!nextTab) break
      nextTab = removeWorkbenchRegion(nextTab, regionId)
    }
    if (!nextTab) {
      removedTabIds.push(tab.id)
      delete tabs[tab.id]
    } else if (nextTab !== tab) {
      tabs[tab.id] = nextTab
    }
  }
  retainNavigationSourcesAfterRemoval(state.tabs, tabs, removedTabIds)
  return {
    sessions: state.sessions.filter((session) => session.id !== sessionId),
    ...(state.displacedAgentSessionIds ? { displacedAgentSessionIds: state.displacedAgentSessionIds.filter((id) => id !== sessionId) } : {}),
    ...(state.noticeReadReceipts ? { noticeReadReceipts:
      withoutKey(withoutKey(state.noticeReadReceipts, sessionId), `mail:${sessionId}`) } : {}),
    timelines: Object.hasOwn(state.timelines, sessionId) ? patchSessionTimelines(state.timelines, { [sessionId]: null }) : state.timelines,
    pendingAgentLaunches: withoutKey(state.pendingAgentLaunches, sessionId),
    tabs,
    layouts: removeTabsFromLayouts(state.layouts, removedTabIds),
    viewModes: withoutKey(state.viewModes, sessionId)
  }
}

/** An endpoint's availability describes this read; it cannot retire an absent Session. */
export function runtimeSnapshotHostUnavailable(snapshot: RuntimeSnapshot, hostId: string): boolean {
  return (snapshot.runtimeEndpointWarnings ?? []).some((warning) => warning.scope !== 'observation' && warning.hostId === hostId && warning.availability !== 'connected')
}

/** Availability is a display projection. It never replaces cached Run/native facts or their clocks. */
export function projectRuntimeEndpointSessions(
  sessions: SessionSnapshot[],
  warnings: RuntimeEndpointWarning[] | undefined
): SessionSnapshot[] {
  const unavailable = new Map((warnings ?? []).filter(warning => warning.scope !== 'observation' && warning.availability !== 'connected').map(warning => [warning.hostId, warning]))
  if (unavailable.size === 0) return sessions
  let changed = false
  const projected = sessions.map(session => {
    const warning = session.kind === 'agent' ? unavailable.get(session.hostId) : undefined
    if (!warning || (session.status.state === 'disconnected' && session.status.detail === warning.message)) return session
    changed = true
    return { ...session, status: { ...session.status, state: 'disconnected' as const, detail: warning.message } }
  })
  return changed ? retainAgentPresentationPositions(sessions, projected) : sessions
}

/** A repeated ended-Run observation does not resolve a failed Core recovery attempt. */
function retainContinuityFailure(previous: SessionSnapshot['status'], incoming: SessionSnapshot['status'], running: boolean): SessionSnapshot['status'] {
  if (running || !previous.continuity || incoming.continuity) return incoming
  return { ...incoming, state: 'error', continuity: previous.continuity,
    ...(previous.detail === undefined ? {} : { detail: previous.detail }),
    ...(previous.continuityReason === undefined ? {} : { continuityReason: previous.continuityReason }),
    ...(previous.continuityConflict === undefined ? {} : { continuityConflict: previous.continuityConflict }) }
}

/** IPC clones nested facts. Reuse them only if the complete accepted row
 * matches after applying its observed byte cursor, including recovery state. */
function reuseMembershipMetadata(session: SessionSnapshot, next: SessionSnapshot): SessionSnapshot {
  const candidate = session.latestOutputBytes === next.latestOutputBytes
    ? session : { ...session, latestOutputBytes: next.latestOutputBytes }
  return configValuesEqual(candidate, next) ? candidate : next
}

type Candidates = AgentSessionRecoveryCandidate[]

export function membershipRecoveryCandidates(previous: Candidates, snapshot: RuntimeSnapshot, sessions: SessionSnapshot[],
  accepts: (hostId: string) => boolean, complete: (hostId: string) => boolean): Candidates {
  if (!previous.length && !snapshot.recoveryCandidates.length) return previous
  const address = (hostId: string, agentSessionId: string) => JSON.stringify([hostId, agentSessionId])
  const incoming = new Map<string, AgentSessionRecoveryCandidate>()
  const observed = agentSessionPresentationIndex(sessions)
  for (const candidate of snapshot.recoveryCandidates) {
    const { hostId, agentSessionId } = candidate
    if (!accepts(hostId)) continue
    const live: readonly Extract<SessionSnapshot, { kind: 'agent' }>[] = observed.forAgent(hostId, agentSessionId)
    if (live.some(session => !session.runUnobserved && session.processState === 'running' &&
      (session.control.run.runId === candidate.run.runId || session.agentSessionUpdatedAt >= candidate.updatedAt))) continue
    const key = address(hostId, agentSessionId)
    const prior = incoming.get(key)
    if (!prior || prior.updatedAt < candidate.updatedAt) incoming.set(key, candidate)
  }
  const represented = new Set<string>()
  for (const session of snapshot.sessions) {
    if (session.kind === 'agent' && accepts(session.hostId)) represented.add(address(session.control.hostId, session.control.agentSessionId))
  }
  const next: Candidates = []
  for (const candidate of previous) {
    const key = address(candidate.hostId, candidate.agentSessionId)
    const replacement = incoming.get(key)
    incoming.delete(key)
    if (represented.has(key)) continue
    if (replacement) next.push(replacement.updatedAt < candidate.updatedAt || configValuesEqual(candidate, replacement) ? candidate : replacement)
    else if (!complete(candidate.hostId)) next.push(candidate)
  }
  for (const [key, candidate] of incoming) if (!represented.has(key)) next.push(candidate)
  return previous.length === next.length && next.every((candidate, index) => previous[index] === candidate) ? previous : next
}

export function settleRecoveryCandidate(candidates: Candidates, control: SessionControl,
  observed?: Extract<SessionSnapshot, { kind: 'agent' }>, original?: Candidates): Candidates {
  if (control.kind !== 'agent' || !candidates.length) return candidates
  const candidate = recoveryCandidateFor(candidates, control.hostId, control.agentSessionId)
  if (!candidate) return candidates
  const superseded = observed && original && candidate.workspacePath === observed.workspacePath &&
    candidate.updatedAt <= observed.agentSessionUpdatedAt &&
    recoveryCandidateFor(original, control.hostId, control.agentSessionId) === candidate
  if (candidate.run.runId !== control.run.runId && candidate.run.runId !== observed?.control.run.runId && !superseded) return candidates
  return replaceRecoveryCandidate(candidates, candidate)
}

function advanceRecoveryCandidate(candidates: Candidates, previous: SessionControl, session: Extract<SessionSnapshot, { kind: 'agent' }>): Candidates {
  const { hostId, agentSessionId, run } = session.control
  const candidate = recoveryCandidateFor(candidates, hostId, agentSessionId)
  if (!candidate || candidate.run.runId !== previous.run.runId || candidate.updatedAt > session.agentSessionUpdatedAt) return candidates
  return replaceRecoveryCandidate(candidates, candidate, {
    hostId, agentSessionId, run, workspacePath: session.workspacePath, providerId: session.providerId,
    executorId: session.executorId, capabilities: session.capabilities, label: session.label,
    createdAt: session.createdAt, updatedAt: session.agentSessionUpdatedAt, ...pickNativeSourceFacts(session),
    ...retainedTaskTimes(session),
    ...(session.inputEpoch !== undefined ? { inputEpoch: session.inputEpoch } : {}),
    ...(session.nativeSessionId ? { nativeSessionId: session.nativeSessionId } : {}),
    ...(session.toolExecution ? { toolExecution: session.toolExecution } : {}),
    ...(session.workPlacement ? { workPlacement: session.workPlacement } : {}),
    ...(session.semanticStatus ? { semanticStatus: session.semanticStatus } : {}),
    ...(session.retainedTaskIdle ? { retainedTaskIdle: true } : {}),
    ...(session.terminalCapability ? { terminalCapability: session.terminalCapability } : {}),
    ...(session.continuity ? { continuity: session.continuity } : {}),
    ...(session.continuityOperations ? { continuityOperations: session.continuityOperations } : {})
  })
}

/** Merge positive membership facts; exact removal/retirement receipts own deletion. */
export function reduceAgentMembershipSnapshot(
  state: SessionProjectionState,
  snapshot: RuntimeSnapshot
): SessionProjectionState {
  const canonicalAgents = snapshot.sessions.filter((session): session is Extract<SessionSnapshot, { kind: 'agent' }> => {
    if (session.kind !== 'agent' || runtimeSnapshotHostUnavailable(snapshot, session.hostId)) return false
    const pending = state.pendingAgentLaunches[session.id]
    // A rejected invocation cannot hide positive facts from that exact original owner.
    // Keep its request/cause: observing a healthy Session does not settle the original operation.
    return !pending || Boolean(pending.requestIssue && pending.request?.hostId === session.hostId &&
      session.control.hostId === session.hostId && session.control.agentSessionId === session.id)
  })
  if (snapshot.sessions.length === 0 && snapshot.recoveryCandidates.length === 0) {
    const sessions = projectRuntimeEndpointSessions(state.sessions, snapshot.runtimeEndpointWarnings)
    return sessions === state.sessions ? state : { ...state, sessions }
  }
  const canonicalById = new Map<string, (typeof canonicalAgents)[number] | null>()
  for (const candidate of canonicalAgents) {
    const existing = uniqueSessionPresentation(state.sessions, candidate.id)
    if (existing === null || (existing && (existing.kind !== 'agent' || existing.control.hostId !== candidate.control.hostId ||
      existing.control.agentSessionId !== candidate.control.agentSessionId))) continue
    const prior = canonicalById.get(candidate.id)
    // A presentation ID without an original owner cannot choose between Hosts.
    if (prior === null) continue
    canonicalById.set(candidate.id, prior && (prior.control.hostId !== candidate.control.hostId ||
      prior.control.agentSessionId !== candidate.control.agentSessionId) ? null : candidate)
  }
  const sessions = state.sessions.map(session => {
    const incoming = canonicalById.get(session.id)
    let next = incoming && session.kind === 'agent' && sameRun(session.control.run, incoming.control.run)
      ? { ...incoming, status: retainContinuityFailure(session.status, incoming.status, incoming.processState === 'running'),
        ...(session.timelineObservation && session.control.hostId === incoming.control.hostId &&
          session.control.agentSessionId === incoming.control.agentSessionId ? { timelineObservation: session.timelineObservation } : {}) }
      : incoming ?? session
    if (incoming && session.kind === 'agent') next = { ...next, ...projectContinuityFacts(incoming,
      session.hostId === incoming.hostId && session.control.hostId === incoming.control.hostId &&
      session.control.agentSessionId === incoming.control.agentSessionId ? session : undefined) }
    return reuseMembershipMetadata(session, next)
  })
  for (const [id, session] of canonicalById) {
    if (session && uniqueSessionPresentation(state.sessions, id) === undefined) sessions.push({ ...session, ...projectContinuityFacts(session) })
  }
  const projected = projectRuntimeEndpointSessions(sessions, snapshot.runtimeEndpointWarnings)
  const retained = projected.length === state.sessions.length && projected.every((session, index) => session === state.sessions[index]) ? state.sessions : projected
  return retained === state.sessions ? state : { ...state, sessions: retained }
}

export function terminalExecutionKey(hostId: string, runId: string): string {
  return JSON.stringify([hostId, runId])
}

/**
 * Merge positive Terminal facts into original Workbench references. Absence in a
 * catalogue is not an exact removal receipt; explicit removal and user close keep
 * their existing owners. Unrepresented inventory never creates a Tab.
 */
export function reduceTerminalMembershipSnapshot(
  state: SessionProjectionState,
  snapshot: RuntimeSnapshot,
  savedTerminalHosts: ReadonlyMap<string, string> = new Map(),
  unclaimed?: ReadonlySet<string>
): SessionProjectionState {
  if (snapshot.sessions.length === 0 && snapshot.recoveryCandidates.length === 0) return state
  const exactTerminal = (session: SessionSnapshot): session is Extract<SessionSnapshot, { kind: 'terminal' }> =>
    session.kind === 'terminal' && session.control.kind === 'terminal' && session.hostId === session.control.hostId &&
    session.id === session.control.runId && session.id === session.control.run.runId
  const canonical = new Map(snapshot.sessions.filter(exactTerminal)
    .filter(session => !runtimeSnapshotHostUnavailable(snapshot, session.hostId))
    .map(session => [terminalExecutionKey(session.hostId, session.control.run.runId), session]))
  const sessions = state.sessions.map(session => {
    if (!exactTerminal(session)) return session
    const incoming = canonical.get(terminalExecutionKey(session.control.hostId, session.control.run.runId))
    // A catalogue read cannot settle the recovery operation for this Run.
    const next = incoming && session.terminalRecovery ? { ...incoming, terminalRecovery: session.terminalRecovery } : incoming ?? session
    return reuseMembershipMetadata(session, next)
  })
  // Saved Regions can precede their first verified endpoint read. Adopt only their
  // exact execution references from Core. Display placement cannot select a Host.
  if (savedTerminalHosts.size || unclaimed?.size) {
    const existingIds = new Set(sessions.map(session => session.id))
    const savedIds = new Set(Object.values(state.tabs).flatMap(tab => workbenchSurfaces(tab)
      .flatMap(surface => surface.kind === 'terminal' ? [surface.sessionId] : [])))
    for (const [runId, hostId] of savedTerminalHosts) {
      const candidate = canonical.get(terminalExecutionKey(hostId, runId))
      if (candidate && savedIds.has(runId) && !existingIds.has(runId)) sessions.push(candidate)
    }
    if (unclaimed?.size) {
      const observed = new Map<string, SessionSnapshot | null>()
      for (const reference of unclaimed) {
        const session = canonical.get(reference)
        if (!session || savedIds.has(session.id) || existingIds.has(session.id)) continue
        observed.set(session.id, observed.has(session.id) ? null : session)
      }
      for (const session of observed.values()) if (session) sessions.push(session)
    }
  }
  if (sessions.length === state.sessions.length && sessions.every((session, index) => session === state.sessions[index])) return state
  return { ...state, sessions }
}

export function reduceSessionLaunchFailed(
  state: SessionProjectionState,
  regionId: string,
  kind: 'agent' | 'terminal',
  sessionId: string,
  launcher?: LauncherWorkbenchSurface
): SessionProjectionState {
  const executorId = kind === 'agent' ? state.pendingAgentLaunches[sessionId]?.request?.executorId : undefined
  const cleaned = kind === 'agent' ? discardPendingAgentLaunch(state, sessionId) : state
  const owner = findWorkbenchRegion(cleaned.tabs, regionId)
  if (!owner || !ownsSessionLaunch(owner.surface, kind, sessionId)) return cleaned
  return {
    ...cleaned,
    tabs: {
      ...cleaned.tabs,
      [owner.tab.id]: replaceWorkbenchRegion(owner.tab, regionId, {
        ...launcher,
        regionId,
        kind: 'launcher',
        workspaceId: launcher?.workspaceId ?? owner.surface.workspaceId,
        ...(executorId && !launcher?.agentWorkspaceId ? { executorId } : {})
      })
    }
  }
}

/** Connection service phases share disconnected process observation, with distinct recovery actions. */
export const CONNECTION_LOST_DETAIL =
  'Reconnecting to this host. Your Agent processes keep running; only this window’s link dropped.'
export const CONNECTION_RETRYING_DETAIL =
  'Recovery has slowed to one attempt every 30 seconds. Your Agent processes may still be running; use Resume to retry now.'
export const CONNECTION_UNRECOVERABLE_DETAIL =
  'Gave up after repeated drops on this host. Your Agent processes may still be running — use Resume to reattach.'

export function projectRuntimeEvent(
  state: SessionProjectionState,
  event: RuntimeEvent,
  readTimelineBody: (session: Extract<SessionSnapshot, { kind: 'agent' }>) => boolean = () => true
): RuntimeEventReduction {
  const core = event.event
  if (core.type === 'terminal-output' || core.type === 'run-service') return { state }
  if (core.type === 'connection-state') {
    // 单 daemon 语义：这台 Host 的实时连接是所有 Agent 共享的，断了就是全体失联。这里正是那 8 处
    // `disconnected` UX 唯一的触发源——没有它，掉线时用户只会看到一屏冻住的 Agent，毫无交代。
    //
    // Restored status comes from authoritative per-Run facts, not a guessed healthy state.
    if (core.state === 'restored') return { state }
    const detail = core.state === 'unrecoverable'
      ? CONNECTION_UNRECOVERABLE_DETAIL
      : core.state === 'retrying' ? CONNECTION_RETRYING_DETAIL : CONNECTION_LOST_DETAIL
    const changed: Record<string, RendererAgentTimelineSnapshot> = Object.create(null)
    for (const item of state.sessions) if (item.kind === 'agent' && item.hostId === event.hostId) {
      const history = clearedLiveTool(state.timelines[item.id])
      if (history) changed[item.id] = history
    }
    return { state: {
      ...state,
      timelines: patchSessionTimelines(state.timelines, changed),
      sessions: retainAgentPresentationPositions(state.sessions, state.sessions.map((item) => item.kind === 'agent' &&
        item.hostId === event.hostId
        ? {
            ...item,
            updatedAt: Math.max(item.updatedAt, core.evidence.observedAt),
            status: {
              state: 'disconnected' as const,
              source: core.evidence.source,
              observedAt: core.evidence.observedAt,
              detail
            }
          }
        : item))
    } }
  }
  const pendingAgentSessionId = eventAgentSessionId(core)
  const target = runtimeEventTarget(state.sessions, event, pendingAgentSessionId)
  const existingEventSession = target?.session
  if (state.recoveryCandidates?.length && (core.type === 'run-removed' || core.type === 'process-state' && core.state === 'running') && core.agentSessionId) {
    const candidates = settleRecoveryCandidate(state.recoveryCandidates, {
      kind: 'agent', hostId: event.hostId, agentSessionId: core.agentSessionId, run: core.run
    })
    if (candidates !== state.recoveryCandidates) {
      state = { ...state, recoveryCandidates: candidates }
      if (!existingEventSession && core.type === 'run-removed') return { state }
    }
  }
  // A stale or ambiguous existing presentation is an observation gap, never new membership.
  if (pendingAgentSessionId && !existingEventSession && agentSessionPresentationIndex(state.sessions).has(pendingAgentSessionId)) return { state }
  if (
    pendingAgentSessionId &&
    ownsPendingAgentLaunchEvent(state, event)
  ) {
    return { state: bufferPendingAgentEvent(state, event, pendingAgentSessionId) }
  }
  if (pendingAgentSessionId && !existingEventSession) {
    return { state, sessionMembershipGap: true }
  }
  if (core.type === 'process-state') {
    // 「进程事实 → 界面那一行状态」走 Core 的共享投影，与主进程快照路径（runtime-controller 的
    // projectSession）是**同一个**实现。这里只负责把事件的字段形状取出来喂给它。
    //
    // 曾经这段是本地手写的，于是它比快照路径少一整条事实：内核报的终止信号在这里根本没被读过。后果是
    // 同一个被 SIGSEGV 打死的 Agent，崩溃**当下**只显示一个没有下文的 error，关掉窗口重开反而看到了
    // `signal SIGSEGV`——最需要那条信息的时刻恰好没有。
    //
    // 三条退出事实走 runExitFacts 而不是在这里逐条 spread：正因为那三行曾经是两处各抄一份，漏一行
    // 没有任何东西会红（字段可选、投影不要求在场），exitSignal 和 exitReason 才各自独立地漏过一次。
    // 本地只保留事件形状独有的部分——source 和 observedAt 在这条路上要从 evidence 里取。
    const processStatus = projectRunProcessStatus({
      state: core.state,
      source: core.evidence.source,
      observedAt: core.evidence.observedAt,
      ...runExitFacts(core)
    })
    const timelines = core.state !== 'running' && existingEventSession && ownsRunEvent(existingEventSession, core.agentSessionId, core.run) && core.evidence.observedAt >= existingEventSession.status.observedAt
      ? clearLiveTool(state.timelines, existingEventSession.id) : state.timelines
    let sessions = state.sessions
    const candidates = core.agentSessionId === undefined ? state.sessions.entries()
      : target ? [[target.position, target.session] as const] : []
    for (const [index, item] of candidates) {
      if (item.hostId !== event.hostId || !ownsRunEvent(item, core.agentSessionId, core.run) ||
        !item.runUnobserved && !(core.evidence.observedAt >= item.status.observedAt)) continue
      const incomingStatus = item.kind === 'agent' && core.state === 'running' && isAgentActivityStatusSource(item.status.source)
        ? item.status : retainContinuityFailure(item.status, processStatus, core.state === 'running')
      const { interruptionReason: _interruptionReason, runUnobserved: _runUnobserved, ...current } = item
      const projected = {
        ...current,
        processState: core.state,
        ...runInterruptionFact(core),
        updatedAt: Math.max(item.updatedAt, core.evidence.observedAt),
        status: shallow(item.status, incomingStatus) ? item.status : incomingStatus
      }
      // Compare the complete projection, including optional removal and evidence clocks.
      // Unchanged nested facts already retain their references; never walk their large bodies.
      if (shallow(item, projected)) continue
      if (target) return { state: { ...state, sessions: replaceSessionPresentationAt(state.sessions, index, projected), timelines } }
      if (sessions === state.sessions) sessions = state.sessions.slice()
      sessions[index] = projected
    }
    return { state: sessions === state.sessions && timelines === state.timelines ? state : { ...state, sessions: retainAgentPresentationPositions(state.sessions, sessions), timelines } }
  }
  if (core.type === 'agent-status') {
    if (!target) return { state }
    const item = target.session
    // Hook observations cannot restore a disconnected byte channel. Only the Run's
    // process-state publication after rebuilding that channel can clear disconnected.
    if (!acceptsAgentEvidence(item, core.evidence) ||
      item.kind === 'agent' && isNativeActivitySource(core.evidence.source) && nativeActivityConflicted(item) ||
      core.evidence.observedAt < item.status.observedAt || item.status.state === 'disconnected') return { state }
    const updatedAt = Math.max(item.updatedAt, core.evidence.observedAt)
    const status: SessionSnapshot['status'] = retainContinuityFailure(item.status, {
      state: agentDisplayState(core.state),
      source: core.evidence.source,
      observedAt: core.evidence.observedAt,
      ...(core.detail === undefined ? {} : { detail: core.detail }),
      ...(core.failure ? { failure: structuredClone(core.failure) } : {})
    }, item.processState === 'running')
    // Compare the actual projection, including removed optional facts, before replacing
    // its collection. A rejected or repeated observation must not wake unrelated consumers.
    const statusKeys = Object.keys(status) as (keyof typeof status)[]
    if (updatedAt === item.updatedAt && Object.keys(item.status).length === statusKeys.length &&
      statusKeys.every((key) => Object.is(item.status[key], status[key]))) return { state }
    const sessions = replaceSessionPresentationAt(state.sessions, target.position, { ...item, updatedAt, status })
    return { state: { ...state, sessions, ...(status.state !== 'working' || item.status.state !== 'working' ? { timelines: clearLiveTool(state.timelines, item.id) } : {}) } }
  }
  if (core.type === 'agent-session') {
    if (target?.session.kind !== 'agent' || !acceptsAgentSessionTransition(target.session, core.session)) return { state }
    const item = target.session
    const {
      workPlacement: _workPlacement,
      toolExecution: _toolExecution,
      creation: _creation,
      pendingInteraction: _pendingInteraction,
      completedInteractionResponse: _completedInteractionResponse,
      interactionResponseUnavailableReason: _interactionResponseUnavailableReason,
      semanticStatus: _semanticStatus,
      retainedTaskActivityAt: _retainedTaskActivityAt,
      retainedTaskCompletedAt: _retainedTaskCompletedAt,
      taskHistoryRunId: _taskHistoryRunId,
      retainedTaskIdle: _retainedTaskIdle,
      currentActivity: _currentActivity,
      mainSessionActivity: _mainSessionActivity,
      nativeSubagents: _nativeSubagents,
      structuredPromptInput: _structuredPromptInput,
      nativeTurnModel: _nativeTurnModel,
      nativeConfiguration: _nativeConfiguration,
      nativeInformation: _nativeInformation,
      contextWindowUsage: _contextWindowUsage,
      inputEpoch: _inputEpoch,
      terminalFrontend: _terminalFrontend,
      continuity: _continuity,
      continuityOperations: _continuityOperations,
      terminalCapability: _terminalCapability,
      terminalPromptDelivery: _terminalPromptDelivery,
      terminalOutputChannel: _terminalOutputChannel,
      interruptionReason,
      timelineObservation,
      turnUsage: _turnUsage,
      nativeSessionId: _nativeSessionId,
      nativeHandle: _nativeHandle,
      nativeHandlePersistence: _nativeHandlePersistence,
      nativeBinding: _nativeBinding,
      observedNativeHandle: _observedNativeHandle,
      nativeSourceObservation: _nativeSourceObservation,
      nativeMemberActivity: _nativeMemberActivity,
      hookIngressObservation: _hookIngressObservation,
      hookDeliveryObservation: _hookDeliveryObservation,
      nativeConfirmation: _nativeConfirmation,
      ...current
    } = item
    const semantic = currentAgentSemanticStatus(core.session.semanticStatus, core.session)
    // A source decision can withdraw or restore the same retained observation.
    // Its original timestamp and revision must not change during that transition.
    const bindingChanged = nativeBindingKey(item) !== nativeBindingKey(core.session)
    const conflicted = nativeActivitySourceConflicted(core.session)
    const sourceRestored = !conflicted && (bindingChanged || nativeActivityConflicted(item))
    const sameProcess = sameRun(item.control.run, core.session.run)
    const currentActivityAdvanced = sameProcess &&
      (core.session.semanticStatus?.currentActivityRevision ?? 0) > (item.semanticStatus?.currentActivityRevision ?? 0)
    const reason = core.session.pendingInteraction ? agentInteractionResponseUnavailableReason(core.session.pendingInteraction) : undefined
    const pending = core.session.pendingInteraction
    const activeRequest = agentInteractionActiveRequest(pending)
    const next = {
      ...current,
      providerId: core.session.providerId,
      ...pickNativeSourceFacts(core.session),
      ...retainedTaskTimes(core.session),
      ...(core.session.workPlacement ? { workPlacement: core.session.workPlacement } : {}),
      ...(core.session.toolExecution ? { toolExecution: core.session.toolExecution } : {}),
      ...(core.session.hookIngressObservation ? { hookIngressObservation: core.session.hookIngressObservation } : {}),
      ...(core.session.hookDeliveryObservation ? { hookDeliveryObservation: core.session.hookDeliveryObservation } : {}),
      nativeService: sameProcess ? item.nativeService ?? null : null,
      ...(timelineObservation && sameRun(timelineObservation.run, core.session.run) ? { timelineObservation } : {}),
      ...(core.session.nativeHandle ? { nativeSessionId: core.session.nativeHandle.sessionId } : {}),
      hostId: core.session.hostId,
      workspacePath: core.session.workspacePath,
      updatedAt: Math.max(item.updatedAt, core.session.updatedAt),
      agentSessionUpdatedAt: core.session.updatedAt,
      ...(core.session.creation ? { creation: core.session.creation } : {}),
      ...(core.session.inputEpoch === undefined ? {} : { inputEpoch: core.session.inputEpoch }),
      promptSubmissionPredecessor: agentPromptPredecessor(core.session),
      promptInputNotApplied: agentPromptNotApplied(core.session),
      ...((bindingChanged || conflicted && isNativeActivitySource(item.status.source)) && item.status.state !== 'disconnected' && !semantic
        ? { status: projectRunProcessStatus({ state: item.processState, source: 'run-process', observedAt: core.session.updatedAt }) }
        : {}),
      // Mirror the Core fact independently of the display freshness gate below.
      // An accepted snapshot may clear an idle epoch without a new observation.
      ...(core.session.semanticStatus ? { semanticStatus: core.session.semanticStatus } : {}),
      ...(core.session.mainSessionActivity ? { mainSessionActivity: core.session.mainSessionActivity } : {}),
      ...(core.session.retainedTaskIdle ? { retainedTaskIdle: true as const } : {}),
      ...(core.session.currentActivity ? { currentActivity: core.session.currentActivity } : {}),
      ...(core.session.nativeSubagents ? { nativeSubagents: core.session.nativeSubagents } : {}),
      ...(core.session.structuredPromptInput ? { structuredPromptInput: true as const } : {}),
      ...(core.session.nativeTurnModel ? { nativeTurnModel: core.session.nativeTurnModel } : {}),
      ...(core.session.nativeConfiguration ? { nativeConfiguration: core.session.nativeConfiguration } : {}),
      ...(core.session.nativeInformation ? { nativeInformation: core.session.nativeInformation } : {}),
      ...(core.session.contextWindowUsage ? { contextWindowUsage: core.session.contextWindowUsage } : {}),
      ...(core.session.terminalFrontend ? { terminalFrontend: core.session.terminalFrontend } : {}),
      ...projectContinuityFacts(core.session, item.hostId === core.session.hostId &&
        item.control.hostId === core.session.hostId ? item : undefined),
      ...(core.session.terminalCapability ? { terminalCapability: core.session.terminalCapability } : {}),
      ...(core.session.terminalPromptDelivery ? { terminalPromptDelivery: core.session.terminalPromptDelivery } : {}),
      ...(core.session.terminalOutputChannel ? { terminalOutputChannel: core.session.terminalOutputChannel } : {}),
      // 最近一 turn 的真实用量随收尾事件的 agent-session 快照到达 —— 权威镜像 Core：带就复制、
      // 缺就丢弃（destructure 把陈旧值从 ...current 里剔掉）。缺一条条件复制，live 路径就永远读不到
      // 真数、状态栏卡在等待记号「—」；只加复制不加 destructure，则 Core 侧清空（读 transcript 失败
      // 那一轮）永远传不到 UI，上一轮的数字会一直挂在「Last turn」标签下。两半必须成对。
      ...(core.session.turnUsage ? { turnUsage: core.session.turnUsage } : {}),
      // status 走 observedAt 严格单调门禁，与核心侧 persistSemanticStatus 的 `>` 同口径。
      // agent-session 是「会话快照」：同一条 semanticStatus 会随任意会话变更（终端能力降级、
      // prompt 投递清理等约十处）被反复重发，其 observedAt 不变。若无门禁，一条被本地衰减为
      // running（衰减刻意保留 observedAt）的状态会被这类陈旧重发按原 observedAt 又贴回 working，
      // 闪一帧再被重新衰减；一条滞后的旧快照也会盖掉更新的状态。要求严格新于当前观测才套用：
      // 真正的新证据 observedAt 一定更大、照常点亮，同 observedAt 的重发一律跳过。
      // Core 的 currentActivityRevision 独立排序已证子活动与输入消费。消费可以撤回较新的子活动投影，
      // 而不移动历史主轮/原生 observedAt；只认更大的 owner revision，重复快照不能再次点亮旧 working。
      // 同样不许洗掉 `disconnected`（见上面 agent-status arm 的完整论证）：掉线不改 processState，
      // 所以 running 这个条件挡不住它——一条随会话快照重发的 semanticStatus 会把 disconnected 洗成
      // 正常态。`disconnected` 只由 process-state 清，语义状态不是它的解除手。
      ...(semantic &&
        item.processState === 'running' &&
        item.status.state !== 'disconnected' &&
        (semantic.observedAt > item.status.observedAt || currentActivityAdvanced || sourceRestored && isNativeActivitySource(semantic.source))
        ? { status: semantic }
        : {}),
      ...(sameProcess && interruptionReason !== undefined ? { interruptionReason } : {}),
      ...(!sameProcess ? { runUnobserved: true as const } : {}),
      ...(!sameProcess && item.processState !== 'running' ? {
        processState: 'interrupted' as const,
        status: { state: 'disconnected' as const, source: 'run-process' as const, observedAt: core.session.updatedAt }
      } : {}),
      ...(activeRequest ? { pendingInteraction: activeRequest } : {}),
      ...(pending?.response && activeRequest?.id !== pending.request.id ? { completedInteractionResponse: {
        requestId: pending.request.id, operationId: pending.response.operationId, acknowledged: pending.response.acknowledged
      } } : {}),
      ...(reason ? { interactionResponseUnavailableReason: reason } : {}),
      control: {
        kind: 'agent' as const,
        hostId: core.session.hostId,
        agentSessionId: core.session.agentSessionId,
        run: core.session.run
      }
    }
    // The candidate still borrows IPC objects. Reuse equal fields, then isolate changed
    // objects together so shared references survive. Continuity already owns its graph.
    const previous = item as unknown as Record<string, unknown>
    const projected = next as Record<string, unknown>
    const keys = Object.keys(projected)
    let changed = keys.length !== Object.keys(previous).length
    let incoming: Record<string, unknown> | undefined
    for (const key of keys) {
      const value = projected[key]
      const continuity = key === 'continuity' || key === 'continuityOperations'
      if (Object.hasOwn(previous, key) && (continuity ? previous[key] === value : configValuesEqual(previous[key], value))) {
        projected[key] = previous[key]
      } else {
        changed = true
        if (!continuity && value !== null && typeof value === 'object') (incoming ??= {})[key] = value
      }
    }
    if (!changed) return { state }
    if (incoming) Object.assign(next, structuredClone(incoming))
    const sessions = replaceSessionPresentationAt(state.sessions, target.position, next)
    if ((!sameProcess || item.runUnobserved) && state.recoveryCandidates?.length) state = { ...state,
      recoveryCandidates: advanceRecoveryCandidate(state.recoveryCandidates, item.control, next) }
    return { state: { ...state, sessions, ...(next.status.state !== 'working' || next.pendingInteraction ||
      !sameRun(item.control.run, next.control.run) || next.semanticStatus?.stateEnteredAt !== item.semanticStatus?.stateEnteredAt
      ? { timelines: clearLiveTool(state.timelines, item.id) } : {}) } }
  }
  // Interaction events announce observations, including additional native requests.
  // Only the authoritative agent-session record chooses the current answerable request.
  if (core.type === 'agent-timeline' || core.type === 'agent-timeline-append-preview') {
    if (target?.session.kind !== 'agent') return { state }
    const session = target.session
    const held = state.timelines[session.id]
    const previous = held?.routeHostId === core.routeHostId ? held : undefined
    const retained = previous ?? { agentSessionId: core.agentSessionId, revision: 0, items: [] }
    const wantsBody = readTimelineBody(session)
    const source = wantsBody ? retained : compactCapturedTimeline(retained, session.workspacePath)
    const applied = core.type === 'agent-timeline-append-preview' ? applyCapturedTimelineAppendPreview(source, core, wantsBody) :
      source.bodyAvailable !== false ? applyAgentTimelineEvent(source, core) : applyCapturedTimelinePresentation(source, core, session.workspacePath)
    if (applied.gap) {
      // Any admitted current-round gap could conceal completion, even when this event is readable history.
      // Foreign/old-Run/old-epoch events retain the current tool; history, gap repair and healthy input stay unchanged.
      const live = previous?.liveTool, epoch = workingToolEpoch(session)
      const currentGap = live?.hostId === session.hostId && live.runId === session.control.run.runId && live.epoch === epoch &&
        (core.type === 'agent-timeline' ? acceptsCurrentToolEvent(session, event as AgentTimelineRuntimeEvent, epoch, live.observedAt)
          : epoch !== undefined && core.evidence.run?.runId === live.runId && ['native-hook', 'acp'].includes(core.evidence.source) &&
            core.evidence.observedAt >= epoch && core.evidence.observedAt >= live.observedAt &&
            core.item.createdAt >= epoch && core.item.updatedAt >= epoch)
      return { state: currentGap ? { ...state, timelines: clearLiveTool(state.timelines, session.id) } : state,
        timelineGapSessionId: session.id }
    }
    if (applied.snapshot === source) return { state }
    const liveTool = core.type === 'agent-timeline' ? projectLiveTool(previous, session, event as AgentTimelineRuntimeEvent) : retainedLiveTool(previous, session)
    const next = { ...applied.snapshot, ...(core.routeHostId ? { routeHostId: core.routeHostId } : {}), ...(liveTool ? { liveTool } : {}) }
    if (previous && !applied.inputsChanged) preserveTimelineInputs(previous, next)
    const updatedAt = Math.max(session.updatedAt, core.evidence.observedAt)
    const sessions = updatedAt === session.updatedAt ? state.sessions
      : replaceSessionPresentationAt(state.sessions, target.position, { ...session, updatedAt })
    return { ...(wantsBody && retained.bodyAvailable === false ? { timelineGapSessionId: session.id } : {}), state: {
      ...state,
      sessions,
      timelines: patchSessionTimelines(state.timelines, { [session.id]: next })
    } }
  }
  if (core.type !== 'run-removed') return { state }
  const session = core.agentSessionId === undefined
    ? state.sessions.find((item) => item.hostId === event.hostId && ownsRunEvent(item, undefined, core.run))
    : existingEventSession && ownsRunEvent(existingEventSession, core.agentSessionId, core.run) ? existingEventSession : undefined
  if (!session) return { state }
  return { state: { ...removeSessionProjection(state, session.id),
    ...(state.recoveryCandidates ? { recoveryCandidates: state.recoveryCandidates } : {}) } }
}

export function reduceRuntimeEvent(
  state: SessionProjectionState,
  event: RuntimeEvent
): SessionProjectionState {
  return projectRuntimeEvent(state, event).state
}
