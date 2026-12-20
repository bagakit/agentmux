import type { AgentFocusHistoryEntry, AgentFocusHistoryIdentity } from './agent-focus'
import type { AppConfig, ScratchTopicSnapshot, WorkspaceBranchesSnapshot } from '../../../shared/contracts'
import type { FocusContext } from './focus-context'
import { isKnownAgentTime, projectAgentTimelineTimes } from '@agentmux/core/agent-time'
import type { AgentSessionHistoryDescriptor, AgentTimelineSnapshot } from '@agentmux/core'
import { scratchTopicKind, scratchTopicsForWorkspace, type ScratchTopicsSnapshot } from './scratch-topic-snapshots'
import { topicSpaceIconTarget } from './space-object-appearance'
import { FOCUS_RECENT_PROJECT_HOURS, resolveFocusRecentActivityHours } from '../../../shared/focus-preferences'
import { directoryIdentity } from '../../../shared/space-addresses'
import { compareFocusWork, focusWorkPriority } from '@agentmux/client-ui/focus-order'
import { focusContextIdentityKey, type FocusPlacement, type FocusProjectResource, type FocusSourceObject } from './focus-context-identity'

export type FocusWorktreeFact = { hostId: string; path: string; repoPath: string; branch: string; removed: boolean }
export type FocusHierarchyFacts = {
  topics: Readonly<Record<string, readonly ScratchTopicSnapshot[]>>
  worktrees: readonly FocusWorktreeFact[]
}
export const EMPTY_FOCUS_HIERARCHY: FocusHierarchyFacts = { topics: {}, worktrees: [] }
type ProjectIndex = { roots: ReadonlyMap<string, AppConfig['workspaces'][number]>; workspaces: ReadonlyMap<string, AppConfig['workspaces'][number]> }
const projectIndexes = new WeakMap<Pick<AppConfig, 'workspaces'>, ProjectIndex>()
const emptyIndex: ProjectIndex = { roots: new Map(), workspaces: new Map() }
/** Read-only references belong to each immutable Config, not to the last visible consumer. */
function focusProjectIndex(config: Pick<AppConfig, 'workspaces'> | null): ProjectIndex {
  if (!config) return emptyIndex
  const cached = projectIndexes.get(config)
  if (cached) return cached
  const roots = new Map<string, AppConfig['workspaces'][number]>(), workspaces = new Map<string, AppConfig['workspaces'][number]>()
  for (const workspace of config.workspaces) {
    workspaces.set(workspace.id, workspace)
    const key = JSON.stringify([workspace.hostId, workspace.path])
    if (!roots.has(key)) roots.set(key, workspace)
  }
  const index = { roots, workspaces }; projectIndexes.set(config, index)
  return index
}
export function focusProjectRoots(config: Pick<AppConfig, 'workspaces'> | null) { return focusProjectIndex(config).roots }
/** Map a selected registered resource to the same Host/Project identity as its lanes. */
export function focusWorkspaceProject(workspace: AppConfig['workspaces'][number], config: Pick<AppConfig, 'workspaces'> | null) {
  const project = workspace.repoPath ? focusProjectRoots(config).get(JSON.stringify([workspace.hostId, workspace.repoPath])) : workspace
  const projectId = project?.id ?? (workspace.repoPath ? directoryIdentity(workspace.hostId, workspace.repoPath) : workspace.id)
  return { id: focusProjectKey(workspace.hostId, projectId), name: project?.name ?? workspace.name }
}
export type FocusContextReference = Pick<FocusContext, 'hostId' | 'id'>
type FocusLaneOrder = Pick<FocusProjectLane, 'lastActivityAt' | 'openingActivityAt' | 'orderPriority'>
export type FocusProjectLane = {
  /** The lane belongs to its Project; each Agent keeps its own qualified identity. */
  id: string; workspaceId: string; projectId: string; name: string; path: string; hostId: string
  sourceDeviceId?: string | null
  locationUnconfirmed?: boolean
  labels: string[]; topicId: string | null; recovery: 'removed' | 'unknown' | null
  projectWorkspaceId: string | null; summary: string | null
  projectSpaceId?: string
  objectKind?: 'topic' | 'mote' | 'unknown'; objectIconKey?: string
  activeAgentRefs: FocusContextReference[]; contextRefs: FocusContextReference[]
  memberOrder?: ReadonlyMap<string, FocusLaneOrder>
  lastActivityAt?: number | null
  openingActivityAt?: number
  /** Passive rank from the original task facts, shared by every checkout in this group. */
  orderPriority?: number
}
export function includeFocusLaneOrder(target: FocusLaneOrder, source: FocusLaneOrder) {
  if (source.lastActivityAt != null) target.lastActivityAt = Math.max(target.lastActivityAt ?? 0, source.lastActivityAt)
  if (source.openingActivityAt) target.openingActivityAt = Math.max(target.openingActivityAt ?? 0, source.openingActivityAt)
  if (source.orderPriority !== undefined) target.orderPriority = Math.min(target.orderPriority ?? Infinity, source.orderPriority)
}

export function focusLaneSegment(lane: FocusProjectLane, contextRefs: FocusContextReference[], active: ReadonlySet<string>): FocusProjectLane {
  const { orderPriority: _priority, openingActivityAt: _opening, ...scope } = lane
  const memberOrder = new Map<string, FocusLaneOrder>()
  const segment: FocusProjectLane = { ...scope, contextRefs, memberOrder, activeAgentRefs: [], lastActivityAt: null }
  for (const ref of contextRefs) {
    const key = focusContextIdentityKey(ref.hostId, ref.id)
    const order = lane.memberOrder?.get(key) ?? {}
    memberOrder.set(key, order)
    if (active.has(key)) segment.activeAgentRefs.push(ref)
    includeFocusLaneOrder(segment, order)
  }
  if (!lane.memberOrder && contextRefs.length === lane.contextRefs.length) includeFocusLaneOrder(segment, lane)
  return segment
}
/** Only confirmed checkouts share a rank. Topics and retained unconfirmed placements keep their own activity. */
export function confirmedFocusProjectKey(lane: FocusProjectLane): string | undefined {
  return lane.topicId || lane.locationUnconfirmed ? undefined : focusLaneProjectKey(lane)
}
export const focusLaneOrderKey = (lane: FocusProjectLane) => confirmedFocusProjectKey(lane) ?? lane.id
/** The existing rank formula also compares composed Collection facts at route entry. */
export function compareFocusLaneActivity(a: FocusProjectLane, b: FocusProjectLane): number {
  return compareFocusWork({ priority: a.orderPriority ?? Infinity, lastActivityAt: a.lastActivityAt },
    { priority: b.orderPriority ?? Infinity, lastActivityAt: b.lastActivityAt })
}
/** Preserve the last observed branch/path association when Git confirms its checkout was removed. */
export function retainedWorktreeFacts(previous: readonly FocusWorktreeFact[], snapshot: WorkspaceBranchesSnapshot): FocusWorktreeFact[] {
  if (snapshot.kind !== 'git-repository') return [...previous]
  const other = previous.filter(fact => fact.hostId !== snapshot.hostId || fact.repoPath !== snapshot.repoPath)
  const known = previous.filter(fact => fact.hostId === snapshot.hostId && fact.repoPath === snapshot.repoPath)
  const current = snapshot.branches.flatMap(branch => branch.worktreePath ? [{ hostId: snapshot.hostId, path: branch.worktreePath, repoPath: snapshot.repoPath, branch: branch.name, removed: false }] : [])
  return [...other, ...known.filter(fact => !current.some(item => item.path === fact.path)).map(fact => ({ ...fact, removed: true })), ...current]
}
/** Project/checkout/Topic are held ownership facts, never a guess from Agent liveness. */
export function deriveFocusProjectLanes(rows: readonly FocusContext[], config: Pick<AppConfig, 'workspaces' | 'focus'> | null = null, facts: FocusHierarchyFacts = EMPTY_FOCUS_HIERARCHY, identities?: Pick<ReadonlyMap<string, FocusPlacement>, 'get'>, now = Date.now(), topicSnapshots?: Readonly<Record<string, ScratchTopicsSnapshot>>, openedAt?: number): FocusProjectLane[] {
  const lanes = new Map<string, FocusProjectLane & { memberOrder: Map<string, FocusLaneOrder> }>()
  const groupRanks = new Map<string, FocusLaneOrder & { position: number }>()
  const { roots: projectRoots, workspaces: workspacesById } = focusProjectIndex(config)
  const recentActivityMs = resolveFocusRecentActivityHours(config?.focus?.recentActivityHours) * 3_600_000
  for (const row of rows) {
    const at = row.lastActivityAt
    const lastActivityAt = at != null && Number.isFinite(at) && at > 0 && at <= now ? at : null
    const order: FocusLaneOrder = { lastActivityAt, orderPriority: focusWorkPriority(row.bucket, at, now, recentActivityMs) }
    // Keep the opening evidence per member before a live sibling wins the project maximum.
    if (openedAt && lastActivityAt) {
      const prior = lastActivityAt < openedAt ? lastActivityAt : row.directoryActivityAt
      if (prior && prior < openedAt) order.openingActivityAt = prior
    }
    const resource = row.workspace
    const configured = workspacesById.get(resource?.id ?? row.workspaceId)
    const closeout = configured?.closeout ?? resource?.closeout
    const identity = identities?.get(focusContextIdentityKey(row.hostId, row.id))
    const sourceResources = identity?.resources ?? []
    const displayed = new Map<string, FocusProjectResource>()
    if (identities && !row.topicId && !closeout) for (const occurrence of identity?.locations.occurrences ?? []) {
      const candidate = workspacesById.get(occurrence.display.workspaceId)
        ?? (occurrence.display.workspaceId === occurrence.source.workspaceId ? occurrence.source.resource : undefined)
      if (candidate && candidate.hostId === occurrence.display.hostId && !candidate.closeout) displayed.set(candidate.id, candidate)
    }
    const closeoutDisplay = closeout ? workspacesById.get(closeout.targetWorkspaceId) : undefined
    const knownPlacements = [...new Map([...displayed.values(), ...sourceResources].map(value => [JSON.stringify([value.hostId, value.id, value.path, value.originalSpaceId]), value])).values()]
    const objects = identity?.objects ?? []
    // The saved execution Workspace can name work without claiming a Space or Region binding.
    const executionProject = row.kind === 'agent' && resource && configured?.hostId === row.hostId &&
      configured.path === row.workspacePath && !configured.closeout ? configured : undefined
    const projects = closeoutDisplay && closeoutDisplay.hostId === row.hostId ? [closeoutDisplay]
      : objects.length ? knownPlacements
        : identities && !row.topicId ? knownPlacements.length ? knownPlacements : [row.access ? resource : executionProject] : [resource]
    const placements: Array<{ display?: FocusProjectResource | undefined; object?: FocusSourceObject }> = [
      ...projects.map(display => ({ display })),
      ...objects.map(object => ({ object }))
    ]
    for (const { display, object } of placements) {
      // Focus groups current presentation, while the Context retains its original
      // execution path. A completed closeout must not revive its former branch from
      // retained Git observations after the source resource is withdrawn.
      const located = Boolean(!object && identities && !row.topicId && !row.access && sourceResources.length === 0)
      const gathered = Boolean(display && (closeout || located || sourceResources.length))
      const workspace = gathered ? display : located ? undefined : resource
      const displayPath = object?.path ?? (gathered ? workspace!.path : located ? '' : row.workspacePath)
      const projectHostId = object?.hostId ?? workspace?.hostId ?? row.hostId
      const checkout = object || gathered || located ? undefined : facts.worktrees.find(item => item.path === row.workspacePath && item.hostId === row.hostId)
      const repoPath = workspace?.repoPath ?? checkout?.repoPath
      const project = repoPath ? projectRoots.get(JSON.stringify([projectHostId, repoPath])) : workspace
      const projectId = object?.id ?? project?.id ?? (repoPath ? directoryIdentity(projectHostId, repoPath) : workspace?.id ?? (located ? 'unconfirmed-project' : row.workspaceId))
      const workspaceId = object?.workspaceId ?? workspace?.id ?? (located ? 'unconfirmed-project' : row.workspaceId)
      const topicId = object?.topicId ?? row.topicId ?? null
      const topics = topicSnapshots ? scratchTopicsForWorkspace(topicSnapshots, workspace) : facts.topics[workspaceId]
      const topic = topicId ? topics?.find(item => item.id === topicId) : undefined
      const labels = [object?.name ?? project?.name ?? repoPath ?? (located ? 'Project location unconfirmed' : row.workspaceName)]
      const branch = workspace?.branch ?? checkout?.branch
      if (!object && branch) labels.push(branch)
      if (!object && topicId) labels.push(topic?.title || topicId)
      // Confirmation belongs to a placement. Retained and confirmed Sessions can share the same checkout.
      const locationUnconfirmed = identity?.sourceIssue || located && (!workspace || knownPlacements.length > 0 && identity?.locations.status !== 'confirmed')
      const originalId = object?.id ?? JSON.stringify([projectHostId, workspaceId, displayPath, topicId])
      const id = locationUnconfirmed ? JSON.stringify(['unconfirmed-placement', projectHostId, originalId]) : originalId
      const iconTarget = workspace && topic ? topicSpaceIconTarget(workspace, topic) : null
      const lane = lanes.get(id) ?? { id, workspaceId, projectId, projectWorkspaceId: project?.id ?? workspace?.id ?? null,
        ...(!topicId && workspace ? { projectSpaceId: display?.originalSpaceId ?? directoryIdentity(projectHostId, repoPath ?? workspace.path) } : {}),
        name: labels.join(' / '), labels, summary: topic?.readError ? null : topic?.summary.trim() || null,
        path: displayPath, hostId: projectHostId, topicId,
        ...(display?.sourceDeviceId !== undefined ? { sourceDeviceId: display.sourceDeviceId }
          : row.access && !workspace && !object ? { sourceDeviceId: null } : {}),
        ...(locationUnconfirmed ? { locationUnconfirmed: true } : {}),
        ...(topicId ? { objectKind: object?.kind ?? scratchTopicKind(topicId, topics),
          ...(iconTarget ? { objectIconKey: iconTarget.key } : {}) } : {}),
        recovery: checkout?.removed ? 'removed' : !object && !workspace && config && !located ? 'unknown' : null,
        activeAgentRefs: [], contextRefs: [], memberOrder: new Map<string, FocusLaneOrder>() }
      const reference = { hostId: row.hostId, id: row.id }, key = focusContextIdentityKey(row.hostId, row.id)
      if (!lane.memberOrder.has(key)) {
        if (row.liveAgent) lane.activeAgentRefs.push(reference)
        lane.contextRefs.push(reference)
        lane.memberOrder.set(key, order)
      }
      lanes.set(id, lane)
      const projectKey = focusLaneOrderKey(lane)
      const rank = groupRanks.get(projectKey) ?? { position: groupRanks.size, lastActivityAt: null }
      includeFocusLaneOrder(rank, order)
      groupRanks.set(projectKey, rank)
    }
  }
  for (const lane of lanes.values()) {
    const rank = groupRanks.get(focusLaneOrderKey(lane))!
    lane.lastActivityAt = rank.lastActivityAt ?? null
    if (rank.openingActivityAt) lane.openingActivityAt = rank.openingActivityAt
    lane.orderPriority = rank.orderPriority!
  }
  return [...lanes.values()].sort((a, b) => {
    const first = focusLaneOrderKey(a), second = focusLaneOrderKey(b)
    return compareFocusLaneActivity(a, b)
      || groupRanks.get(first)!.position - groupRanks.get(second)!.position
  })
}

/** Display identity is a Host/Project pair, independent of a checkout or view. */
export const focusProjectKey = (hostId: string, projectId: string) => JSON.stringify([hostId, projectId])
export const focusLaneProjectKey = (lane: FocusProjectLane) => focusProjectKey(lane.hostId, lane.projectId)
/** Every member keeps its original Agent Host; project memberships are sets. */
export function focusLanesByContext(lanes: readonly FocusProjectLane[]): ReadonlyMap<string, readonly FocusProjectLane[]> {
  const result = new Map<string, FocusProjectLane[]>()
  for (const lane of lanes) for (const reference of lane.contextRefs) {
    const key = focusContextIdentityKey(reference.hostId, reference.id), held = result.get(key) ?? []
    if (!held.some(value => value.id === lane.id)) held.push(lane)
    result.set(key, held)
  }
  return result
}
/** A singular decoration cannot choose a principal project from several positions. */
export function uniqueFocusLane(lanes: readonly FocusProjectLane[] | undefined): FocusProjectLane | undefined {
  return lanes?.length === 1 ? lanes[0] : undefined
}
export type FocusRetainedProject = {
  key: string; projectId: string; name: string; hostId: string
  identity: AgentFocusHistoryIdentity; lastFocusedAt: number | null
  lastActivityAt: number | null; state: 'active' | 'retired' | 'unknown'
  /** Original visit observations for reading, never current Session membership. */
  observations: readonly AgentFocusHistoryEntry[]
}
export function isRecentFocusProject(project: FocusRetainedProject, now: number) {
  const lastUsedAt = Math.max(project.lastFocusedAt ?? 0, project.lastActivityAt ?? 0)
  return project.state !== 'retired' && lastUsedAt > 0 && lastUsedAt <= now && now - lastUsedAt <= FOCUS_RECENT_PROJECT_HOURS * 3_600_000
}

const projectMemberKey = (hostId: string, projectId: string, sessionId: string) => JSON.stringify([hostId, projectId, sessionId])

/** Execution membership is independent of project ranking and repeated placements. */
export function focusProjectMembers(lanes: readonly FocusProjectLane[]) {
  const members = new Map<string, true>()
  for (const lane of lanes) for (const ref of lane.contextRefs) members.set(projectMemberKey(ref.hostId, lane.projectId, ref.id), true)
  return members
}

/** A current Context replaces only its own saved card. An earlier project
 * or a different Host can still need the same Session's Timeline. */
export function retainedFocusProjectVisits(entries: readonly AgentFocusHistoryEntry[], current: ReadonlyMap<string, true>) {
  const visits: { entry: AgentFocusHistoryEntry; identity: AgentFocusHistoryIdentity; project: NonNullable<AgentFocusHistoryIdentity['project']> }[] = []
  const hosts = new Map<string, Set<string>>()
  for (const entry of entries) {
    const identity = entry.identity
    if (identity?.kind !== 'agent' || !identity.hostId || !identity.project?.id || !identity.project.name) continue
    if (current.has(projectMemberKey(identity.hostId, identity.project.id, entry.sessionId))) continue
    visits.push({ entry, identity, project: identity.project })
    const sessionHosts = hosts.get(entry.sessionId) ?? new Set<string>()
    sessionHosts.add(identity.hostId)
    hosts.set(entry.sessionId, sessionHosts)
  }
  return { visits, hosts }
}

/** Only retained observations contribute historical projects. Never fabricate
 * current Contexts, control references or task activity from a focus visit. */
export function deriveRetainedFocusProjects(retained: ReturnType<typeof retainedFocusProjectVisits>, options: {
  now?: number; sources?: readonly AgentSessionHistoryDescriptor[]; sourcesAvailable?: boolean
  timelines?: Readonly<Record<string, AgentTimelineSnapshot>>
  onFuture?: (at: number) => void
} = {}): FocusRetainedProject[] {
  const now = options.now ?? Date.now()
  const projects = new Map<string, FocusRetainedProject>()
  const sources = new Map(options.sources?.map(source => [JSON.stringify([source.hostId, source.agentSessionId]), source]))
  const activityBySession = new Map<string, number | null>()
  const members = new Map<string, Map<string, AgentSessionHistoryDescriptor | undefined>>()
  const observations = new Map<string, Map<string, AgentFocusHistoryEntry>>()
  for (const { entry, identity, project } of retained.visits) {
    const key = focusProjectKey(identity.hostId, project.id)
    const lastFocusedAt = isKnownAgentTime(entry.focusedAt, now, options.onFuture) ? entry.focusedAt : null
    const visits = observations.get(key) ?? new Map<string, AgentFocusHistoryEntry>()
    const visit = visits.get(entry.sessionId)
    const previousAt = visit && isKnownAgentTime(visit.focusedAt, now) ? visit.focusedAt : null
    if (!visit || lastFocusedAt !== null && (previousAt === null || lastFocusedAt > previousAt)) visits.set(entry.sessionId, entry)
    observations.set(key, visits)
    const sessionKey = JSON.stringify([identity.hostId, entry.sessionId])
    const source = options.sourcesAvailable ? sources.get(sessionKey) : undefined
    const recorded = members.get(key) ?? new Map<string, AgentSessionHistoryDescriptor | undefined>()
    recorded.set(entry.sessionId, source); members.set(key, recorded)
    let lastActivityAt = activityBySession.get(sessionKey)
    if (lastActivityAt === undefined) {
      const timeline = options.timelines?.[entry.sessionId]
      lastActivityAt = projectAgentTimelineTimes({ hostId: identity.hostId, agentSessionId: entry.sessionId }, timeline, undefined, now, options.onFuture).lastActivityAt
      activityBySession.set(sessionKey, lastActivityAt)
    }
    const previous = projects.get(key)
    if (previous) {
      previous.lastActivityAt = Math.max(previous.lastActivityAt ?? 0, lastActivityAt ?? 0) || null
      if ((previous.lastFocusedAt ?? -Infinity) >= (lastFocusedAt ?? -Infinity)) continue
    }
    projects.set(key, { key, projectId: project.id, name: project.name, hostId: identity.hostId, identity, lastFocusedAt,
      lastActivityAt: Math.max(previous?.lastActivityAt ?? 0, lastActivityAt ?? 0) || null, state: 'unknown', observations: [] })
  }
  for (const project of projects.values()) {
    project.observations = [...observations.get(project.key)!.values()].sort((a, b) => {
      const time = (entry: AgentFocusHistoryEntry) => isKnownAgentTime(entry.focusedAt, now) ? entry.focusedAt : -Infinity
      return time(b) - time(a) || a.sessionId.localeCompare(b.sessionId)
    })
    const recorded = [...members.get(project.key)!.values()]
    project.state = recorded.every(source => source?.state === 'retired') ? 'retired'
      : recorded.some(source => source?.state === 'active') ? 'active' : 'unknown'
  }
  return [...projects.values()].sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key))
}
