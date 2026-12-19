import { FOCUS_AGENT_RECAP_MAX } from '@agentmux/core/focus-control'
import { spaceMountKey } from '../../../shared/space-mount'
import type { SpaceSnapshot } from '@agentmux/core'
import { spaceSessionExecutionRuntime } from '@agentmux/core/space-sessions'
import { nativeActivitySourceConflicted } from '@agentmux/core/agent-status'
import { nativeActivityConflicted } from '../../../shared/agent-native-source'
import { mergeTaskTimes, sessionTaskTimes } from './session-name-metadata'
import type { SourceAgentLocation, SpaceMountRecord } from '../../../shared/space-mount'
import type { AppConfig, SessionSnapshot, WorkspaceRecord } from '../../../shared/contracts'
import { shallow } from 'zustand/shallow'
import type { FocusContext, FocusProjection } from './focus-context'
import type { FocusProjectResource } from './focus-context-identity'
import type { FocusContextAccess } from './focus-context-access'
import type { AgentFocusHistoryEntry } from './agent-focus'
import { mountedSpaceRegions, type MountedSpaceObservation, type MountedSpaceRegion } from './space-mount-view'
import { mountedSessionFacts, type MountedSessionObservation } from './space-mount-sessions'

/** Stable semantic identity; presentation, Run and access route never mint another task. */
export const focusSourceKey = (runtimeId: string, agentSessionId: string) => JSON.stringify([runtimeId, agentSessionId])
export const focusSourceContextId = (runtimeId: string, agentSessionId: string) => JSON.stringify(['source-agent', runtimeId, agentSessionId])
export const focusSourceHostId = (runtimeId: string) => JSON.stringify(['source-runtime', runtimeId])

/** A small reading projection of an already opened Source. It grants no access. */
export type SourceTaskTimes = { lastActivityAt: number | null; lastCompletedAt?: number | null; sessionUpdatedAt?: number; conflicted?: true }
export type FocusSourceDirectoryReading = SourceTaskTimes & { name: string; recap: string | null }
export type FocusSourceDirectoryReadings = ReadonlyMap<string, ReadonlyMap<string, FocusSourceDirectoryReading>>

export function sourceTaskTimes(session: Extract<SessionSnapshot, { kind: 'agent' }> | import('@agentmux/core').AgentMuxAgentSession): SourceTaskTimes {
  const sessionUpdatedAt = 'control' in session ? session.agentSessionUpdatedAt : session.updatedAt
  const conflicted = 'control' in session ? nativeActivityConflicted(session) : nativeActivitySourceConflicted(session)
  return conflicted ? { sessionUpdatedAt, conflicted: true, lastActivityAt: null, lastCompletedAt: null }
    : { sessionUpdatedAt, ...sessionTaskTimes(session, Date.now()) }
}

export function currentSourceTimes(first: SourceTaskTimes | undefined, second: SourceTaskTimes | undefined): SourceTaskTimes | undefined {
  if (!first || !second) return first ?? second
  if (first.sessionUpdatedAt !== undefined && second.sessionUpdatedAt !== undefined && first.sessionUpdatedAt !== second.sessionUpdatedAt)
    return first.sessionUpdatedAt > second.sessionUpdatedAt ? first : second
  if (first.conflicted || second.conflicted) return first.conflicted ? first : second
  const sessionUpdatedAt = first.sessionUpdatedAt ?? second.sessionUpdatedAt
  return { ...(sessionUpdatedAt === undefined ? {} : { sessionUpdatedAt }), ...mergeTaskTimes(first, second) }
}
export function boundedFocusAgentRecap(raw: string | null | undefined): string | null {
  return raw && raw.length > FOCUS_AGENT_RECAP_MAX ? raw.slice(0, FOCUS_AGENT_RECAP_MAX - 1).trimEnd() + '…' : raw ?? null
}

export function focusSourceReadingKey(snapshot: SpaceSnapshot, member: MountedSpaceRegion, runtimeId: string) {
  const region = member.region
  return JSON.stringify([snapshot.reference.runtimeId, snapshot.reference.spaceId, snapshot.source.ownerInstanceId,
    region.regionId, region.association?.operationId, region.creationOperationId, runtimeId, region.agentSessionId])
}

export function retainedFocusSnapshot(observation: MountedSpaceObservation) {
  return observation.snapshot?.scope.space === null
    ? observation.lastPresentSnapshot ?? observation.snapshot : observation.snapshot
}

/** A retained Region alone does not prove current Tab membership. The execution
 * Host in each accepted member belongs to the answering Source's namespace. */
function observedFocusSourceMembers(snapshot: SpaceSnapshot, metadata: MountedSessionObservation | undefined) {
  const facts = mountedSessionFacts(snapshot, metadata)
  return mountedSpaceRegions(snapshot).flatMap(member => {
    const sid = member.region.agentSessionId
    if (member.region.kind !== 'agent' || !sid || !member.tab.regionIds.includes(member.region.regionId)) return []
    const fact = facts.get(member.key), current = fact?.current?.state
    const receipt = current?.status === 'observed' ? current : fact?.last?.state.status === 'observed' ? fact.last.state : undefined
    const runtimeId = spaceSessionExecutionRuntime(snapshot.reference.runtimeId, member.region.execution) ?? fact?.current?.member.runtimeId ?? undefined
    const observed = runtimeId && receipt?.authority.runtimeId === runtimeId && receipt.session.agentSessionId === sid ? receipt : undefined
    const identity = runtimeId ? focusSourceKey(runtimeId, sid) : JSON.stringify(['unconfirmed-region', snapshot.reference, member.region.regionId])
    return [{ member, sid, runtimeId, current, observed, identity }]
  })
}

const loadedMembers = new WeakMap<SpaceSnapshot, { metadata: MountedSessionObservation | undefined; members: ReturnType<typeof observedFocusSourceMembers> }>()
export function focusSourceMembers(snapshot: SpaceSnapshot, metadata: MountedSessionObservation | undefined) {
  const previous = loadedMembers.get(snapshot)
  if (previous && previous.metadata === metadata) return previous.members
  const members = observedFocusSourceMembers(snapshot, metadata)
  loadedMembers.set(snapshot, { metadata, members })
  return members
}

/** Replace only readings whose original member or authority has left this loaded Space. */
export function retainFocusSourceReadings(prior: FocusSourceDirectoryReadings, snapshot: SpaceSnapshot, metadata: MountedSessionObservation | undefined) {
  const key = spaceMountKey(snapshot.reference), readings = prior.get(key)
  if (!readings) return prior
  const valid = new Set<string>()
  if (snapshot.scope.space) for (const { member, runtimeId } of focusSourceMembers(snapshot, metadata)) {
    if (runtimeId) valid.add(focusSourceReadingKey(snapshot, member, runtimeId))
  }
  const retained = new Map([...readings].filter(([key]) => valid.has(key)))
  if (retained.size === readings.size) return prior
  const next = new Map(prior)
  if (retained.size) next.set(key, retained)
  else next.delete(key)
  return next
}

/** A reader contributes only its observed members. Hidden surfaces and other readers keep theirs. */
export function mergeFocusSourceReadings(prior: FocusSourceDirectoryReadings, observations: Record<string, MountedSpaceObservation>,
  contribution: ReadonlyMap<SpaceSnapshot, ReadonlyMap<string, FocusSourceDirectoryReading>>) {
  let result = prior
  for (const [snapshot, batch] of contribution) {
    const space = spaceMountKey(snapshot.reference)
    if (observations[space]?.snapshot !== snapshot) continue
    const original = result.get(space)
    let updated: Map<string, FocusSourceDirectoryReading> | undefined
    for (const [member, value] of batch) {
      const old = original?.get(member)
      if (old && shallow(old, value)) continue
      updated ??= new Map(original)
      updated.set(member, value)
    }
    if (updated) result = new Map(result).set(space, updated)
  }
  return result
}

/** A reading/diagnostic label never decides whether an Agent can receive input. */
export function focusSourceObservationLabel(observation: FocusContextAccess['observation']) {
  if (observation === 'current') return 'Some Agent details are unavailable'
  if (observation === 'changed') return 'The original Run has changed'
  if (observation === 'unavailable') return 'Current Run observation unavailable'
  return 'Execution identity unconfirmed'
}

/** Existing visit observations supply display names, never current access or Run facts. */
export function focusSourceHistoryNames(history: readonly AgentFocusHistoryEntry[]): ReadonlyMap<string, string> {
  const names = new Map<string, string>()
  for (const { identity } of history) {
    const source = identity?.source
    if (identity?.kind !== 'agent' || !source?.runtimeId || !identity.name.trim()) continue
    const key = focusSourceKey(source.runtimeId, source.agentSessionId)
    if (!names.has(key)) names.set(key, identity.name)
  }
  return names
}
const resourceIndexes = new WeakMap<AppConfig, Map<string, WorkspaceRecord[]>>()

/** These resources are the answering Source's own facts, never a path-name guess. */
export function focusSourceWorkspace(target: Pick<SpaceMountRecord, 'reference'>, member: MountedSpaceRegion, snapshot: SpaceSnapshot | undefined,
  config: AppConfig | null, runtimeByHost: ReadonlyMap<string, string> = new Map(), originalSpace?: SourceAgentLocation['space']): FocusProjectResource | undefined {
  const zone = member.zone, space = snapshot?.scope.space ?? originalSpace
  if (!zone?.directoryPath || !zone.hostId || !space || space.kind !== 'folder') return
  // A local alias here belongs to the original Source; its confirmed carrier is
  // the observer's route for that same project, not another execution hop.
  const hostId = JSON.stringify(['source-host', target.reference.runtimeId, zone.hostId])
  let index = config && resourceIndexes.get(config)
  if (config && !index) {
    index = new Map()
    for (const workspace of config.workspaces) {
      const key = JSON.stringify([workspace.id, workspace.path]), members = index.get(key) ?? []
      members.push(workspace); index.set(key, members)
    }
    resourceIndexes.set(config, index)
  }
  const matches = index?.get(JSON.stringify([zone.workspaceId, zone.directoryPath]))?.filter(workspace =>
    zone.hostId === 'local' && runtimeByHost.get(workspace.hostId) === target.reference.runtimeId) ?? []
  const configured = matches.length === 1 ? matches[0] : undefined
  if (configured) return configured
  // A carrier can name the Source's own machine, never another Host inside it.
  // Conflicting or ambiguous routes do not establish a device for the badge.
  const devices = zone.hostId === 'local' ? config?.hosts.filter(host => {
    const observed = runtimeByHost.get(host.id), bound = host.kind === 'ssh' ? host.runtimeId : undefined
    return (observed ?? bound) === target.reference.runtimeId && (!bound || bound === target.reference.runtimeId)
  }) : undefined
  return { id: JSON.stringify(['source-workspace', target.reference.runtimeId, zone.workspaceId]), name: space.name, hostId, path: zone.directoryPath, kind: 'folder',
    sourceDeviceId: devices?.length === 1 ? devices[0]!.id : null,
    ...(space.directoryPath && space.directoryPath !== zone.directoryPath ? { repoPath: space.directoryPath } : {}),
    ...(zone.branch ? { branch: zone.branch } : {}) }
}

// Source routing and visit records need the original address and name only.
// Keeping the small values here also lets retired recaps leave the projection.
export type FocusSourceMember = Pick<FocusContext, 'id' | 'kind' | 'hostId' | 'control' | 'access' | 'providerId' | 'workspacePath' | 'name'>
function sourceMember({ id, kind, hostId, control, access, providerId, workspacePath, name }: FocusContext): FocusSourceMember {
  return { id, kind, hostId, ...(control && { control }), ...(access && { access }), providerId, workspacePath, name }
}

export function createFocusSourceMemberSelector() {
  let previous: FocusProjection | undefined
  let members: FocusSourceMember[] = []
  return (projection: FocusProjection) => {
    if (projection.contexts !== previous?.contexts) {
      const change = projection.replacement
      if (previous && change?.before.deref() === previous && change.group === 'contexts') {
        const member = sourceMember(projection.contexts[change.row]!)
        if (!shallow(members[change.row], member)) {
          members = members.slice()
          members[change.row] = member
        }
      } else {
        members = projection.contexts.map(sourceMember)
      }
    }
    previous = projection
    return members
  }
}

/** An open inspection can outlive a Source route or its folding into a local card. */
export function currentFocusSourceAccess({ runtimeId, agentSessionId }: FocusContextAccess['identity'],
  { contexts, aliases }: { contexts: readonly FocusSourceMember[]; aliases: ReadonlyMap<string, FocusContextAccess> }) {
  if (!runtimeId) return
  const matches = [...contexts.map(row => row.access), ...aliases.values()].filter(access =>
    access?.identity.runtimeId === runtimeId && access.identity.agentSessionId === agentSessionId)
  return matches.length === 1 ? matches[0] : undefined
}

/** Existing Contexts can be reused only through the original Runtime witness. */
export function matchingFocusContext(contexts: readonly FocusSourceMember[], runtimeByHost: ReadonlyMap<string, string>, runtimeId: string, sid: string): FocusSourceMember | undefined {
  const matches = contexts.filter(context => context.kind === 'agent' && !context.access &&
    (context.control?.agentSessionId ?? context.id) === sid && runtimeByHost.get(context.control?.hostId ?? context.hostId) === runtimeId)
  return matches.length === 1 ? matches[0] : undefined
}

/** An unobserved task is still a Context, never a fabricated Session or recovery decision. */
export function unobservedFocusContext(runtimeId: string, sid: string, workspace: WorkspaceRecord | undefined, name: string | undefined,
  issue: string | undefined, access: FocusContextAccess): FocusContext {
  const observation = focusSourceObservationLabel(access.observation)
  const detail = !runtimeId && access.locations.length === 1 ? `Position ${access.locations[0]!.regionId} · ${observation}` : observation
  return { id: focusSourceContextId(runtimeId, sid), hostId: focusSourceHostId(runtimeId), name: name ?? `Agent · ${sid}`,
    kind: 'agent', providerId: null, workspace, workspaceId: workspace?.id ?? '', workspaceName: workspace?.name ?? 'Project unconfirmed',
    workspacePath: workspace?.path ?? '', topicId: null, runId: '', runUnobserved: true, processState: 'interrupted',
    state: 'running', stateLabel: 'Activity unknown', activitySemantic: 'unknown', bucket: 'idle', liveAgent: false,
    actionable: false, lastActivityAt: null, workingEnteredAt: null, detail,
    detailIsRecap: false, detailKind: 'observation', recap: null, access }
}
