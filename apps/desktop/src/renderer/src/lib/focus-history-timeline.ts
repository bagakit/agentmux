import { focusCreationIndentLimit, type FocusAgentCreations, type FocusCreationRow } from './focus-agent-creations'
import type { AgentFocusHistoryEntry, AgentFocusHistoryIdentity } from './agent-focus'
import type { FocusContext } from './focus-context'
import type { AppConfig } from '../../../shared/contracts'
import { workspaceProjectId } from '@agentmux/host/workspace-projects'
import type { FocusScanLane } from './focus-collection-lanes'
import { focusLanesByContext, focusProjectRoots, type FocusProjectLane } from './focus-project-lanes'
import { focusContextIdentityKey } from './focus-context-identity'
import type { FocusTimeSegment } from './focus-time-window'
import { shallow } from 'zustand/shallow'

export type FocusTimelineTrack = {
  key: string
  sessionId: string
  identity: FocusTimelineIdentity | undefined
  current: FocusContext | undefined
  segments: FocusTimeSegment[]
  inputProjectObserved?: boolean
  inputReference?: { hostId: string; agentSessionId: string } | undefined
}
/** Current display grouping only. Saved history retains its original Agent Host contract. */
export type FocusTimelineIdentity = Omit<AgentFocusHistoryIdentity, 'project'> & {
  project?: NonNullable<AgentFocusHistoryIdentity['project']> & { hostId?: string }
}
export type FocusTimelineProject = {
  key: string
  name: string
  workspaceId: string | undefined
  tracks: FocusTimelineTrack[]
}
/** Only join unique, visible endpoints in this project. A hidden parent, a
 * parallel branch or a takeover must never redirect a clip to another Session. */
export function focusTimelineBranches(tracks: readonly FocusTimelineTrack[], present: ReadonlySet<string>, creation?: FocusAgentCreations) {
  if (!creation?.index.direct.size || present.size < 2) return
  const bySubject = new Map<string, FocusTimelineTrack | null>()
  for (const track of tracks) {
    if (!present.has(track.key) || track.current?.kind === 'terminal' || track.identity?.kind === 'terminal') continue
    const hostId = track.inputReference?.hostId ?? track.identity?.hostId
    const key = track.current ? creation.contextIdentity(track.current)
      : hostId && creation.originalKey({ hostId, agentSessionId: track.inputReference?.agentSessionId ?? track.sessionId })
    if (!key || creation.ambiguous.has(key)) continue
    if (track.current && creation.endpoint(key) !== track.current) continue
    bySubject.set(key, bySubject.has(key) ? null : track)
  }
  const children = new Map<string, FocusTimelineTrack[]>()
  const paths = new Map<string, NonNullable<FocusCreationRow['path']>>()
  for (const [key, child] of bySubject) {
    const edge = creation.index.direct.get(key)
    const parent = edge && bySubject.get(edge.parent)
    if (!edge || !parent || !child) continue
    let group = children.get(parent.key)
    if (!group) children.set(parent.key, group = [])
    group.push(child)
    paths.set(child.key, creation.describe({ ...edge, hops: 1, path: () => [edge.parent, key] }))
  }
  if (!paths.size) return
  const ordered: FocusTimelineTrack[] = []
  const branches = new Map<string, FocusCreationRow>()
  // Preserve the timeline order for roots and siblings. Unlike List, a
  // timeline has no state buckets, and hidden tracks must stay subscribed.
  for (const root of tracks) {
    if (paths.has(root.key)) continue
    if (!children.has(root.key)) { ordered.push(root); continue }
    const stack: { track: FocusTimelineTrack; depth: number; guides: number[] }[] = [{ track: root, depth: 0, guides: [] }]
    while (stack.length) {
      const { track, depth, guides } = stack.pop()!
      const group = children.get(track.key) ?? []
      branches.set(track.key, { depth, guides, path: paths.get(track.key), childCount: group.length, expanded: true, references: [] })
      ordered.push(track)
      const through = depth < focusCreationIndentLimit && group.length > 1 ? [...guides, depth] : guides
      for (let i = group.length - 1; i >= 0; i--) {
        stack.push({ track: group[i]!, depth: depth + 1, guides: i === group.length - 1 ? guides : through })
      }
    }
  }
  return { ordered, branches }
}

const UNKNOWN_PROJECT = 'unknown-project'
type TimelineAddress = Pick<FocusTimelineIdentity, 'hostId' | 'project'>
function projectKey(identity: TimelineAddress | undefined, hostId?: string): string {
  return identity?.project ? JSON.stringify([identity.project.hostId ?? identity.hostId, identity.project.id]) : JSON.stringify([identity?.hostId ?? hostId ?? null, UNKNOWN_PROJECT])
}
export function focusTimelineTrackKey(sessionId: string, identity: TimelineAddress | undefined, hostId?: string): string {
  return JSON.stringify([projectKey(identity, hostId), identity?.hostId ?? hostId ?? null, sessionId])
}
const trackKey = focusTimelineTrackKey

/** Project the board's confirmed groups onto the original Topic rows. The
 * execution Workspace and each retained visit keep their own identities. */
export function focusTimelineLanes(lanes: readonly FocusScanLane[], config: Pick<AppConfig, 'workspaces'> | null): FocusProjectLane[] {
  const roots = focusProjectRoots(config)
  return lanes.flatMap(lane => {
    if (!lane.collection) return [lane]
    const { categories, confirmed, topics } = lane.collection
    const category = confirmed && categories.length === 1 ? categories[0] : undefined
    const root = category && roots.get(JSON.stringify([category.hostId, category.directoryPath]))
    const registered = root && !root.closeout && workspaceProjectId(root) === category?.spaceId ? root.id : null
    return topics.map(({ projectSpaceId: _previousSpace, ...topic }) => ({
      ...topic, projectId: registered ?? category?.spaceId ?? '', projectWorkspaceId: registered,
      ...(category ? { projectSpaceId: category.spaceId } : {}),
      labels: [lane.name, topic.labels.at(-1) ?? topic.name]
    }))
  })
}

function currentProject(lanes: readonly FocusProjectLane[] | undefined) {
  const first = lanes?.[0]
  return (first?.projectWorkspaceId || first?.projectSpaceId) && lanes!.every(lane => !lane.locationUnconfirmed && lane.hostId === first.hostId && lane.projectId === first.projectId)
    ? { id: first.projectId, name: first.labels[0]!, hostId: first.hostId } : undefined
}

function currentIdentity(context: FocusContext, project: FocusTimelineIdentity['project']): FocusTimelineIdentity {
  return {
    name: context.name, kind: context.kind, providerId: context.providerId, hostId: context.hostId, workspacePath: context.workspacePath,
    ...(project ? { project } : {}),
    ...(context.workspace?.branch ? { branch: context.workspace.branch } : {}),
    ...(context.topicId ? { topicId: context.topicId } : {})
  }
}
export type FocusInputTrack = Pick<FocusTimelineTrack, 'sessionId' | 'key' | 'identity'> & { reference?: { hostId: string; agentSessionId: string } }

function referenceKey(reference: { hostId: string; agentSessionId: string }): string {
  return JSON.stringify([reference.hostId, reference.agentSessionId])
}
/** One derived view of retained facts, shared by the source chooser and timeline. */
export function observeFocusInputTracks(entries: readonly AgentFocusHistoryEntry[]): ReadonlyMap<string, FocusInputTrack> {
  const facts = new Map<string, { sessionId: string; observed: AgentFocusHistoryEntry; conflict: boolean }>()
  for (const entry of entries) {
    if (!entry.identity?.project) continue
    const key = referenceKey({ hostId: entry.identity.hostId, agentSessionId: entry.sessionId })
    const fact = facts.get(key)
    if (!fact) { facts.set(key, { sessionId: entry.sessionId, observed: entry, conflict: false }); continue }
    if (fact.observed.identity!.project!.id !== entry.identity.project.id) fact.conflict = true
    if (entry.focusedAt > fact.observed.focusedAt) fact.observed = entry
  }
  return new Map([...facts].map(([key, fact]) => {
    const identity = fact.conflict ? undefined : fact.observed.identity
    return [key, { sessionId: fact.sessionId, identity, key: trackKey(fact.sessionId, identity, fact.observed.identity!.hostId) }]
  }))
}
/** Context observations organize input; they never prove a message's past project. */
export function resolveFocusInputTrack(observations: ReadonlyMap<string, FocusInputTrack>, reference: { hostId: string; agentSessionId: string }): FocusInputTrack {
  const observed = observations.get(referenceKey(reference))
  return observed ?? { sessionId: reference.agentSessionId, identity: undefined, key: trackKey(reference.agentSessionId, undefined, reference.hostId) }
}

function sameIdentity(left: FocusTimelineIdentity | undefined, right: FocusTimelineIdentity | undefined): boolean {
  if (left === right) return true
  if (!left || !right) return false
  const { project: leftProject, source: leftSource, ...leftFacts } = left
  const { project: rightProject, source: rightSource, ...rightFacts } = right
  return shallow(leftFacts, rightFacts) && shallow(leftProject, rightProject) && shallow(leftSource, rightSource)
}
function sameTrack(left: FocusTimelineTrack, right: FocusTimelineTrack): boolean {
  if (left.key !== right.key || left.sessionId !== right.sessionId || left.current !== right.current
    || left.inputReference !== right.inputReference || left.inputProjectObserved !== right.inputProjectObserved) return false
  // A current-only identity is derived from this exact Context and its lane.
  // A recorded visit owns its own identity, even on a currently live row.
  if (left.current && !left.segments.length && !right.segments.length) {
    return shallow(left.identity?.project, right.identity?.project)
  }
  return shallow(left.segments, right.segments) && sameIdentity(left.identity, right.identity)
}

/** Historical segments use their own observation. Current ownership only describes current facts.
 * The current projection may share unchanged tracks; it never retains removed facts. */
export function groupFocusTimeline(contexts: readonly FocusContext[], lanes: readonly FocusProjectLane[], segments: ReadonlyMap<string, readonly FocusTimeSegment[]>, readonlyInputTracks: readonly FocusInputTrack[] = [], previous: readonly FocusTimelineProject[] = []): FocusTimelineProject[] {
  const groups = new Map<string, FocusTimelineProject>()
  const tracks = new Map<string, FocusTimelineTrack>()
  const byContext = focusLanesByContext(lanes)
  const ensure = (sessionId: string, identity: FocusTimelineIdentity | undefined, hostId?: string) => {
    const groupKey = projectKey(identity, hostId), key = trackKey(sessionId, identity, hostId)
    let track = tracks.get(key)
    if (!track) {
      const group = groups.get(groupKey) ?? { key: groupKey, name: identity?.project?.name ?? 'Project not recorded', workspaceId: identity?.project?.id, tracks: [] }
      track = { key, sessionId, identity, current: undefined, segments: [] }
      tracks.set(key, track); group.tracks.push(track); groups.set(groupKey, group)
    }
    return track
  }
  for (const [id, visits] of segments) for (const visit of visits) {
    const track = ensure(id, visit.identity)
    track.segments.push(visit)
    if (!track.identity || track.segments.length > 1) track.identity = visit.identity
  }
  for (const context of contexts) {
    const identity = currentIdentity(context, currentProject(byContext.get(focusContextIdentityKey(context.hostId, context.id))))
    const track = ensure(context.id, identity)
    track.current = context
    // This identity is used only for current-only rows; it cannot fill an old observation.
    if (!track.segments.length) track.identity = identity
  }
  // Only actually read, timed input occupies a row. Its Context observations
  // organize the row; message-time ownership remains explicitly unknown.
  for (const readonlyInputTrack of readonlyInputTracks) {
    const track = ensure(readonlyInputTrack.sessionId, readonlyInputTrack.identity, readonlyInputTrack.reference?.hostId)
    track.inputProjectObserved = !!readonlyInputTrack.identity?.project
    track.inputReference = readonlyInputTrack.reference
  }
  const previousTracks = new Map(previous.flatMap(project => project.tracks.map(track => [track.key, track] as const)))
  for (const project of groups.values()) project.tracks = project.tracks.map(track => {
    const retained = previousTracks.get(track.key)
    return retained && sameTrack(retained, track) ? retained : track
  })
  return [...groups.values()]
}

/** With the same lanes, visits, inputs and order, a single replacement at
 * the same address changes only the current row. Visits own their identity. */
export function replaceFocusTimelineContext(projects: FocusTimelineProject[], before: readonly FocusContext[], contexts: readonly FocusContext[]): FocusTimelineProject[] | undefined {
  if (before.length !== contexts.length) return
  let changed: number | undefined
  for (let i = 0; i < contexts.length; i++) {
    if (before[i] === contexts[i]) continue
    if (changed !== undefined || before[i]!.id !== contexts[i]!.id || before[i]!.hostId !== contexts[i]!.hostId) return
    changed = i
  }
  if (changed === undefined) return projects
  const original = before[changed]!, current = contexts[changed]!
  // Only the final occurrence of a duplicate address supplies the current row.
  for (let i = changed + 1; i < contexts.length; i++) {
    if (contexts[i]!.id === current.id && contexts[i]!.hostId === current.hostId) return projects
  }
  for (const [index, project] of projects.entries()) {
    const row = project.tracks.findIndex(track => track.current === original)
    if (row < 0) continue
    const tracks = project.tracks.slice(), track = tracks[row]!
    tracks[row] = { ...track, current, identity: track.segments.length ? track.identity : currentIdentity(current, track.identity?.project) }
    const next = projects.slice()
    next[index] = { ...project, tracks }
    return next
  }
}

export type FocusTimelineOrderSubject = Pick<FocusContext, 'id' | 'hostId' | 'name' | 'lastActivityAt'>
export type FocusTimelineOrderCandidate = {
  key: string; name: string; activityAt: number | null
  tracks: Array<{ key: string; name: string }>
}
/** A page's presentation ranks, never another Session, message or activity record. */
export type FocusTimelineOrder = {
  projects: ReadonlyMap<string, number>
  tracks: ReadonlyMap<string, number>
}
const nameOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const compareKey = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0
const compareName = (a: { key: string; name: string }, b: { key: string; name: string }) => nameOrder.compare(a.name, b.name) || compareKey(a.key, b.key)

/** Collect rank candidates from retained/current facts, independent of the viewport.
 * Focus timestamps select a recorded name only; they never supply task activity. */
export function focusTimelineOrderCandidates(contexts: readonly FocusTimelineOrderSubject[], lanes: readonly FocusProjectLane[], entries: readonly AgentFocusHistoryEntry[], inputTracks: readonly FocusInputTrack[] = []): FocusTimelineOrderCandidate[] {
  const groups = new Map<string, { key: string; name: string; namedAt: number; activityAt: number | null; tracks: Map<string, { key: string; name: string; namedAt: number }> }>()
  const remember = (sessionId: string, identity: Pick<FocusTimelineIdentity, 'hostId' | 'name' | 'project'> | undefined, namedAt: number, activityAt: number | null = null, hostId?: string) => {
    const key = projectKey(identity, hostId)
    const group = groups.get(key) ?? { key, name: identity?.project?.name ?? 'Project not recorded', namedAt, activityAt: null, tracks: new Map() }
    if (namedAt >= group.namedAt) { group.name = identity?.project?.name ?? 'Project not recorded'; group.namedAt = namedAt }
    if (activityAt !== null && Number.isFinite(activityAt) && activityAt > 0) group.activityAt = Math.max(group.activityAt ?? 0, activityAt)
    const id = trackKey(sessionId, identity, hostId), track = group.tracks.get(id)
    if (!track || namedAt >= track.namedAt) group.tracks.set(id, { key: id, name: identity?.name ?? sessionId, namedAt })
    groups.set(key, group)
  }
  for (const entry of entries) remember(entry.sessionId, entry.identity, entry.focusedAt)
  const byContext = focusLanesByContext(lanes)
  for (const { id, hostId, name, lastActivityAt } of contexts) {
    const project = currentProject(byContext.get(focusContextIdentityKey(hostId, id)))
    remember(id, { hostId, name, ...(project && { project }) }, Infinity, lastActivityAt)
  }
  for (const inputTrack of inputTracks) remember(inputTrack.sessionId, inputTrack.identity, -Infinity, null, inputTrack.reference?.hostId)
  return [...groups.values()].map(group => ({ key: group.key, name: group.name, activityAt: group.activityAt,
    tracks: [...group.tracks.values()].map(({ key, name }) => ({ key, name })) }))
}
export function createFocusTimelineOrder(candidates: readonly FocusTimelineOrderCandidate[]): FocusTimelineOrder {
  const projects = [...candidates].sort((a, b) => (b.activityAt ?? -Infinity) - (a.activityAt ?? -Infinity) || compareName(a, b))
  const tracks = projects.flatMap(project => [...project.tracks].sort(compareName))
  return { projects: new Map(projects.map((project, index) => [project.key, index])), tracks: new Map(tracks.map((track, index) => [track.key, index])) }
}
/** Keep surviving ranks; append newly observed keys and discard only truly absent facts. */
export function extendFocusTimelineOrder(order: FocusTimelineOrder, candidates: readonly FocusTimelineOrderCandidate[]): FocusTimelineOrder {
  // Candidate keys are unique by exact project and track. Names and activity
  // can change while the page keeps the ranks it has already shown.
  if (order.projects.size === candidates.length) {
    let trackCount = 0
    const retained = candidates.every(project => {
      trackCount += project.tracks.length
      return order.projects.has(project.key) && project.tracks.every(track => order.tracks.has(track.key))
    })
    if (retained && trackCount === order.tracks.size) return order
  }
  const fresh = createFocusTimelineOrder(candidates)
  const extend = (before: ReadonlyMap<string, number>, available: ReadonlyMap<string, number>) => {
    const next = new Map([...before].filter(([key]) => available.has(key)))
    let ordinal = Math.max(-1, ...next.values()) + 1
    for (const key of available.keys()) if (!next.has(key)) next.set(key, ordinal++)
    return next.size === before.size && [...next].every(([key, rank]) => before.get(key) === rank) ? before : next
  }
  const projects = extend(order.projects, fresh.projects), tracks = extend(order.tracks, fresh.tracks)
  return projects === order.projects && tracks === order.tracks ? order : { projects, tracks }
}
export function orderFocusTimelineProjects(projects: readonly FocusTimelineProject[], order: FocusTimelineOrder): FocusTimelineProject[] {
  const compareRank = (ranks: ReadonlyMap<string, number>, a: { key: string }, b: { key: string }) => (ranks.get(a.key) ?? Number.MAX_SAFE_INTEGER) - (ranks.get(b.key) ?? Number.MAX_SAFE_INTEGER) || compareKey(a.key, b.key)
  return [...projects].sort((a, b) => compareRank(order.projects, a, b)).map(project => ({ ...project,
    tracks: [...project.tracks].sort((a, b) => compareRank(order.tracks, a, b)) }))
}
