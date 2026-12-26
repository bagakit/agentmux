import { launcherTimelineRecap, type LauncherRecap } from '@agentmux/client-ui/conversation-recap'
import type { AgentNativeSessionCandidate, AgentTimelineSnapshot } from '@agentmux/core'
import { projectConversationRecords } from '@agentmux/core/conversation'
import { projectAgentTimelineTimes } from '@agentmux/core/agent-time'
import type { AgentSessionRecoveryCandidate, AppConfig, SessionHistoryDescriptor, SessionSnapshot, WorkspaceRecord } from '../../../shared/contracts'
import { workspaceOwnsSessionPath } from '@agentmux/host/mote-model'
import { resolveAgentName, firstPromptFromTimeline } from '@agentmux/client-ui/display-name'
import { workspaceProjectId } from './workspace-projects'
import { launcherNativeLocatorKey } from './launcher-native-discovery'
import { originalSessionBindingKey, withoutOriginalSessionCheck } from './original-session-binding'
import { timelineSummaryItems } from './captured-timeline-presentation'
import { recoveryPresentation } from './session-presentation'

export type LauncherNativeCandidate = Pick<AgentSessionRecoveryCandidate,
  'hostId' | 'workspacePath' | 'providerId' | 'executorId' | 'label' | 'createdAt' | 'updatedAt' | 'capabilities'> & {
  native: AgentNativeSessionCandidate
  nativeSessionId: string
}
export type LauncherManagedCandidate = Omit<AgentSessionRecoveryCandidate, 'run' | 'capabilities'> & {
  run?: AgentSessionRecoveryCandidate['run']
  retained?: SessionHistoryDescriptor
  sharedSessionId?: true
}
export type LauncherResumeCandidate = LauncherManagedCandidate | LauncherNativeCandidate
export function launcherCandidateKey(candidate: LauncherResumeCandidate): string {
  return 'native' in candidate
    ? `native:${encodeURIComponent(candidate.hostId)}:${encodeURIComponent(launcherNativeLocatorKey(candidate.native.source))}`
    : `managed:${encodeURIComponent(candidate.hostId)}:session-${encodeURIComponent(candidate.agentSessionId)}`
}
export function launcherCandidateIdentity(candidate: LauncherResumeCandidate): string {
  return 'native' in candidate ? candidate.nativeSessionId : candidate.agentSessionId
}
export type LauncherResumeRow = {
  candidate: LauncherResumeCandidate
  name: string
  workspace: WorkspaceRecord | undefined
  projectName: string
  hostName: string
  executorName: string
  recap: LauncherRecap | null
  inProject: boolean
  stateLabel: string
  stateDetail: string
  time: { label: 'Last active' | 'Closed' | 'Record updated'; at: number | null }
}

/** A saved location check can describe only the same native binding as the displayed Session. */
function checkedSource(source: SessionHistoryDescriptor, current: LauncherManagedCandidate | undefined): SessionHistoryDescriptor {
  if (source.originalSession !== 'not-found') return source
  const history = source.history, handle = history?.nativeHandle
  if (history && handle?.kind === 'provider' && handle.providerId === history.providerId && handle.transcriptPath) {
    const { observedNativeHandle: _, ...saved } = history
    const binding = originalSessionBindingKey(saved)
    if ((!history.observedNativeHandle || originalSessionBindingKey(history) === binding) &&
      (!current || current.nativeHandle && (!current.nativeSessionId || current.nativeSessionId === handle.sessionId) &&
      originalSessionBindingKey(current) === binding)) return source
  }
  return withoutOriginalSessionCheck(source)
}

/** Running Sessions remain resumable even when they already have a Runtime projection. */
export function launcherManagedCandidates(candidates: readonly LauncherManagedCandidate[], sessions: readonly SessionSnapshot[],
  sources: readonly SessionHistoryDescriptor[] = []): LauncherManagedCandidate[] {
  const key = (hostId: string, id: string) => JSON.stringify([hostId, id])
  const saved = new Map<string, LauncherManagedCandidate>(candidates.map(candidate => [key(candidate.hostId, candidate.agentSessionId), candidate]))
  for (const session of sessions) {
    if (session.kind !== 'agent') continue
    const { agentSessionId } = session.control
    if (session.hostId !== session.control.hostId) continue
    saved.set(key(session.hostId, agentSessionId), { agentSessionId, hostId: session.hostId, workspacePath: session.workspacePath,
      providerId: session.providerId, executorId: session.executorId,
      label: session.label, createdAt: session.createdAt, updatedAt: session.updatedAt, run: session.control.run,
      ...(session.semanticStatus ? { semanticStatus: session.semanticStatus } : {}),
      ...(session.workPlacement ? { workPlacement: session.workPlacement } : {}),
      ...(session.toolExecution ? { toolExecution: session.toolExecution } : {}),
      ...(session.nativeSessionId ? { nativeSessionId: session.nativeSessionId } : {}),
      ...(session.observedNativeHandle ? { observedNativeHandle: session.observedNativeHandle } : {}),
      ...(session.nativeHandle ? { nativeHandle: session.nativeHandle } : {}) })
  }
  for (const source of sources) {
    const id = key(source.hostId, source.agentSessionId)
    if (source.state === 'deleted') { saved.delete(id); continue }
    const { history } = source
    const live = saved.get(id)
    if (source.state === 'active' && live) {
      // The catalogue owns the original location check. It never replaces a live Run.
      if (source.originalSession || live.retained) saved.set(id, { ...live, retained: checkedSource(source, live) })
      continue
    }
    if (!history) continue
    saved.set(id, { agentSessionId: source.agentSessionId, hostId: source.hostId, executorId: history.executorId,
      providerId: history.providerId, workspacePath: history.workspacePath, retained: checkedSource(source, live),
      label: live?.label ?? source.agentSessionId, createdAt: history.createdAt, updatedAt: source.retiredAt ?? history.createdAt,
      ...(history.toolExecution ? { toolExecution: history.toolExecution } : {}),
      ...(source.workPlacement ? { workPlacement: source.workPlacement } : {}),
      ...(history.nativeHandle ? { nativeHandle: history.nativeHandle, nativeSessionId: history.nativeHandle.sessionId } : {}) })
  }
  const ids = new Set<string>(), shared = new Set<string>()
  for (const { agentSessionId } of saved.values()) {
    if (ids.has(agentSessionId)) shared.add(agentSessionId)
    ids.add(agentSessionId)
  }
  return [...saved.values()].map(candidate => shared.has(candidate.agentSessionId)
    ? { ...candidate, sharedSessionId: true } : candidate)
}

/** The Provider owns discovery; native identities never masquerade as Core Session IDs. */
export function launcherNativeResumeRows(input: {
  catalogs: readonly import('../../../shared/contracts').NativeAgentSessionsResult[]
  managed: readonly LauncherManagedCandidate[]
  retained?: readonly SessionHistoryDescriptor[]
  agentNames: Readonly<Record<string, string>>
  config: AppConfig | null
  executorId?: string
  topics?: readonly import('@agentmux/host/mote-model').ScratchTopicSnapshot[] | null
  workspace?: WorkspaceRecord | undefined
}): LauncherResumeRow[] {
  const projectId = input.workspace ? workspaceProjectId(input.workspace) : null
  const managed = new Set(input.managed.flatMap(candidate => {
    const handle = candidate.nativeHandle
    return handle?.kind === 'provider' && handle.transcriptPath
      ? [JSON.stringify([candidate.hostId, candidate.workspacePath, handle.providerId, handle.sessionId, handle.transcriptPath])] : []
  }))
  const rows = new Map<string, LauncherResumeRow>()
  const managedIds = new Set(input.managed.map(candidate => JSON.stringify([candidate.hostId, candidate.agentSessionId])))
  for (const source of input.retained ?? []) if (source.state === 'deleted') managedIds.add(JSON.stringify([source.hostId, source.agentSessionId]))
  const executorOrder = new Map(Object.keys(input.config?.executors ?? {}).map((id, index) => [id, index]))
  const catalogs = [...input.catalogs].sort((left, right) =>
    (executorOrder.get(left.executorId) ?? executorOrder.size) - (executorOrder.get(right.executorId) ?? executorOrder.size)
    || left.executorId.localeCompare(right.executorId))
  for (const catalog of catalogs) for (const native of catalog.sessions) {
    const handle = native.source.nativeHandle
    const key = JSON.stringify([catalog.hostId, native.source.workspacePath, handle.providerId, handle.sessionId, handle.transcriptPath])
    const executorId = native.managed?.executorId ?? catalog.executorId
    // Shared history can be discovered by several Executors. Match the requested route before deduplicating.
    if (input.executorId && input.executorId !== executorId) continue
    if (native.managed && managedIds.has(JSON.stringify([catalog.hostId, native.managed.agentSessionId])) || managed.has(key) || rows.has(key)) continue
    const candidate: LauncherNativeCandidate = { native, hostId: catalog.hostId, providerId: handle.providerId, capabilities: catalog.capabilities,
      executorId, workspacePath: native.source.workspacePath, nativeSessionId: handle.sessionId,
      label: native.title || 'Untitled conversation',
      createdAt: native.createdAt ?? native.updatedAt, updatedAt: native.updatedAt }
    const workspace = input.config?.workspaces.find(item => workspaceOwnsSessionPath(item, candidate, input.topics))
    rows.set(key, { candidate, name: resolveAgentName({
      userName: native.managed ? input.agentNames[native.managed.agentSessionId] : undefined,
      fallback: candidate.label
    }).name, workspace,
      projectName: workspace?.name ?? candidate.workspacePath.split(/[\\/]/u).filter(Boolean).at(-1) ?? candidate.workspacePath,
      hostName: input.config?.hosts.find(host => host.id === catalog.hostId)?.label ?? catalog.hostId,
      executorName: input.config?.executors[candidate.executorId]?.label ?? candidate.executorId,
      recap: null, inProject: Boolean(projectId && workspace && workspaceProjectId(workspace) === projectId),
      stateLabel: native.managed?.state === 'retired' ? 'Saved · Closed' : 'Saved conversation',
      time: native.managed?.state === 'retired' ? { label: 'Closed', at: native.managed.retiredAt ?? null }
        : { label: 'Record updated', at: native.updatedAt },
      stateDetail: 'Continue this Provider conversation from its original history and directory.' })
  }
  return [...rows.values()]
}

/** Scope follows the registered Project relationship and Host; directory prefixes prove no ownership. */
export function launcherDisplayFacts(candidate: LauncherManagedCandidate, session: ReturnType<typeof recoveryPresentation>,
  observed: AgentTimelineSnapshot | undefined) {
  const ownsDisplay = session !== null && (!candidate.sharedSessionId || Boolean(session && session.id !== candidate.agentSessionId))
  const timeline = observed?.agentSessionId === candidate.agentSessionId &&
    (observed.sourceHostId === undefined ? ownsDisplay : observed.sourceHostId === candidate.hostId) ? observed : undefined
  return { ownsDisplay, timeline }
}

export function launcherResumeRows(input: {
  candidates: readonly LauncherManagedCandidate[]
  config: AppConfig | null
  topics?: readonly import('@agentmux/host/mote-model').ScratchTopicSnapshot[] | null
  workspace?: WorkspaceRecord | undefined
  timelines: Readonly<Record<string, AgentTimelineSnapshot>>
  agentNames: Readonly<Record<string, string>>
  sessions: readonly SessionSnapshot[]
  nativeRecaps: Readonly<Record<string, LauncherRecap | null | undefined>>
}): LauncherResumeRow[] {
  const projectId = input.workspace ? workspaceProjectId(input.workspace) : null
  const now = Date.now()
  return input.candidates.map(candidate => {
    const workspace = input.config?.workspaces.find(item => workspaceOwnsSessionPath(item, candidate, input.topics))
    const session = recoveryPresentation(input.sessions, candidate.hostId, candidate.agentSessionId)
    const presentationId = session?.id ?? candidate.agentSessionId
    const { ownsDisplay, timeline } = launcherDisplayFacts(candidate, session, input.timelines[presentationId])
    const records = timeline ? projectConversationRecords({ agentSessionId: timeline.agentSessionId,
      timeline: { ...timeline, items: timelineSummaryItems(timeline)! } }) : []
    const continuity = session?.status.continuity
    const retired = candidate.retained?.state === 'retired'
    const stateLabel = retired ? 'Saved · Closed' : continuity === 'unavailable' ? 'Resume unavailable'
      : continuity === 'conflict' ? 'Recovery conflict'
      : session?.processState === 'running' ? 'Running'
      : session?.processState === 'exited' ? 'Exited'
      : 'Saved · Connection unconfirmed'
    return {
      candidate,
      time: retired ? { label: 'Closed', at: candidate.retained?.retiredAt ?? null }
        : { label: 'Last active', at: projectAgentTimelineTimes(candidate, timeline, candidate.semanticStatus, now).lastActivityAt },
      name: resolveAgentName({
        userName: ownsDisplay ? input.agentNames[presentationId] : undefined,
        firstPrompt: firstPromptFromTimeline(timeline),
        fallback: candidate.label
      }).name,
      workspace,
      projectName: workspace?.name ?? candidate.workspacePath.split(/[\\/]/u).filter(Boolean).at(-1) ?? candidate.workspacePath,
      hostName: input.config?.hosts.find(host => host.id === candidate.hostId)?.label ?? candidate.hostId,
      executorName: input.config?.executors[candidate.executorId]?.label ?? candidate.executorId,
      recap: launcherTimelineRecap(records) ?? input.nativeRecaps[launcherCandidateKey(candidate)] ?? null,
      inProject: Boolean(projectId && workspace && workspaceProjectId(workspace) === projectId),
      stateLabel,
      stateDetail: retired ? candidate.retained?.pendingReopen
        ? 'The original resume is unconfirmed. Check that operation to continue.'
        : 'This Session is closed. Resume checks whether you can continue the original conversation.'
        : continuity === 'unavailable' || continuity === 'conflict' ? session!.status.detail ?? 'The saved Session is kept. Check its recovery status before retrying.'
        : session?.processState === 'running' ? 'This Agent process is running. Continue to reconnect to the same Session.'
        : session?.processState === 'exited' ? 'This Agent process has ended. Continue to resume the saved Session.'
        : 'This Session is saved. Continue to check its connection and resume where you left off.'
    }
  })
}

export function originalSessionNotFound({ candidate }: LauncherResumeRow): boolean {
  return !('native' in candidate) && candidate.retained?.originalSession === 'not-found'
}

export function filterLauncherResumeRows(rows: readonly LauncherResumeRow[], scope: 'project' | 'global', query: string): LauncherResumeRow[] {
  const terms = query.toLocaleLowerCase().trim().split(/\s+/u).filter(Boolean)
  return rows.filter(row => {
    if (scope === 'project' && !row.inProject) return false
    const haystack = [row.name, row.recap?.text, launcherCandidateIdentity(row.candidate), row.candidate.nativeSessionId, row.candidate.providerId,
      row.executorName, row.candidate.executorId, row.projectName, row.candidate.workspacePath,
      row.hostName, row.candidate.hostId].join(' ').toLocaleLowerCase()
    return terms.every(term => haystack.includes(term))
  })
}

/** A displayed prefix must distinguish these candidates. Full identity stays available in the detail. */
export function launcherResumeShortId(id: string, candidates: readonly LauncherResumeCandidate[]): string {
  let length = Math.min(8, id.length)
  while (length < id.length && candidates.some(candidate => launcherCandidateIdentity(candidate) !== id && launcherCandidateIdentity(candidate).startsWith(id.slice(0, length)))) length += 1
  return length < id.length ? `${id.slice(0, length)}…` : id
}
