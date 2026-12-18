import type { AgentMuxSpaceCatalog, AgentSessionHistoryDescriptor } from '@agentmux/core'
import type { SessionSnapshot, WorkspaceRecord, ScratchTopicSnapshot } from '../../../shared/contracts'
import { SCRATCH_WORKSPACE_ID, scratchTopicIdFromWorkspacePath, scratchTopicPhysicalPath, workspaceOwnsSessionPath } from '@agentmux/host/mote-model'
import { directoryIdentity, originalTopicAddress, type SpaceZoneBinding } from '../../../shared/space-addresses'
import { desktopProjectCatalog } from './project-topic-navigation'
import { workspaceProjectId } from './workspace-projects'
import type { NavigationState } from './desktop-focus-navigation'
import { workbenchNavigationCatalog } from './workbench-navigation-catalog'
import { publishedScratchTopicPaths, scratchTopicsForConfig, scratchTopicKind } from './scratch-topic-snapshots'
import { agentSessionPresentationIndex, sessionPresentationsAtPath } from './session-presentation'
import { createWorkspaceAgentSessionsSelector, workspaceAgentSessions, type AgentSessionSnapshot } from './surface-tool-dock'

export type WorkspaceAgentExecutionResolver = (reference: {
  tabId: string; regionId: string; agentSessionId: string
}) => { hostId: string } | null
export type WorkspaceAgentScopeState = Pick<NavigationState,
  'config' | 'sessions' | 'tabs' | 'layouts' | 'spaceZoneBindings' | 'scratchTopicSnapshots' |
  'workbenchSpaceSelection' | 'topicCategories' | 'projectGroups' | 'spatialRequests'>
export type WorkspaceAgentMember = {
  subject: { hostId: string; agentSessionId: string }
  basis: 'spatial' | 'collaborator' | 'workspace'
  workspacePath?: string
}
export type WorkspaceAgentList = { key: string; title: string; sessions: readonly AgentSessionSnapshot[]; members: readonly WorkspaceAgentMember[]; issue: string | null }
export type WorkspaceAgentSources = ReadonlyMap<string, AgentSessionHistoryDescriptor>
type Reference = Parameters<WorkspaceAgentExecutionResolver>[0]
type CollectionTopicEvidence = {
  topicId: string; spaceId: string; paths: readonly string[]; collaborators: ScratchTopicSnapshot['collaborators']
}
type ObjectScope = {
  key: string; title: string; topicId: string | null; hostId: string; paths: readonly string[]
  collaborators: ScratchTopicSnapshot['collaborators']; kind: 'topic' | 'mote' | 'unknown' | 'collection'
  spaceId: string | null; zoneId: string | null; issue: string | null
  collectionTopics?: ReadonlyMap<string, CollectionTopicEvidence>
}
const noExecution: WorkspaceAgentExecutionResolver = () => null
const same = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((value, i) => value === b[i])
const sessionKey = (session: AgentSessionSnapshot) => JSON.stringify([session.control.hostId, session.control.agentSessionId])
const referenceKey = (ref: Reference) => JSON.stringify([ref.tabId, ref.regionId, ref.agentSessionId])
const subjectKey = (subject: WorkspaceAgentMember['subject']) => JSON.stringify([subject.hostId, subject.agentSessionId])
const memberRank = { workspace: 0, collaborator: 1, spatial: 2 } as const
function addMember(target: Map<string, WorkspaceAgentMember>, subject: WorkspaceAgentMember['subject'], basis: WorkspaceAgentMember['basis'], workspacePath?: string) {
  const key = subjectKey(subject), previous = target.get(key)
  if (!previous || memberRank[previous.basis] < memberRank[basis]) target.set(key, { subject, basis, ...(workspacePath ? { workspacePath } : {}) })
}
const sameMembers = (a: readonly WorkspaceAgentMember[], b: readonly WorkspaceAgentMember[]) => a.length === b.length && a.every((value, i) => {
  const other = b[i]!
  return value.subject.hostId === other.subject.hostId && value.subject.agentSessionId === other.subject.agentSessionId && value.basis === other.basis && value.workspacePath === other.workspacePath
})
/** Metadata is already observed by the caller. This index requests nothing and expires with that input. */
const sourcePaths = new WeakMap<WorkspaceAgentSources, ReadonlyMap<string, ReadonlyMap<string, readonly AgentSessionHistoryDescriptor[]>>>()
function sourcesAtPaths(sources: WorkspaceAgentSources, hostId: string) {
  let index = sourcePaths.get(sources)
  if (!index) {
    const hosts = new Map<string, Map<string, AgentSessionHistoryDescriptor[]>>()
    for (const source of sources.values()) if (source.history) {
      const paths = hosts.get(source.hostId) ?? new Map<string, AgentSessionHistoryDescriptor[]>()
      const bucket = paths.get(source.history.workspacePath) ?? []
      bucket.push(source); paths.set(source.history.workspacePath, bucket); hosts.set(source.hostId, paths)
    }
    sourcePaths.set(sources, index = hosts)
  }
  return index.get(hostId)
}

/** One structural Region index shared across consumers; Runtime publications do not rebuild it. */
type ZoneAgent = Reference & { executionHostId?: string }
const referenceIndexes = new WeakMap<AgentMuxSpaceCatalog, Map<string, ZoneAgent[]>>()
export function agentRegionsByZone(catalog: AgentMuxSpaceCatalog): ReadonlyMap<string, readonly ZoneAgent[]> {
  let index = referenceIndexes.get(catalog)
  if (!index) {
    index = new Map()
    const tabZones = new Map(catalog.tabs.map(tab => [tab.tabId, tab.zoneId]))
    for (const region of catalog.regions) {
      const zoneId = tabZones.get(region.tabId)
      if (region.kind !== 'agent' || !region.agentSessionId || !zoneId) continue
      const bucket = index.get(zoneId) ?? []
      bucket.push({ tabId: region.tabId, regionId: region.regionId, agentSessionId: region.agentSessionId,
        ...(region.execution ? { executionHostId: region.execution.hostId } : {}) })
      index.set(zoneId, bucket)
    }
    referenceIndexes.set(catalog, index)
  }
  return index
}
function references(catalog: AgentMuxSpaceCatalog, zones: ReadonlySet<string>): Reference[] {
  const index = agentRegionsByZone(catalog)
  return [...zones].flatMap(zone => index.get(zone) ?? [])
}
function append(target: Map<string, AgentSessionSnapshot>, session: SessionSnapshot, hostId?: string, sid?: string, providerId?: string) {
  if (session.kind !== 'agent' || session.control.kind !== 'agent' || session.hostId !== session.control.hostId ||
    hostId !== undefined && session.control.hostId !== hostId || sid !== undefined && session.control.agentSessionId !== sid ||
    providerId !== undefined && session.providerId !== providerId) return
  const key = sessionKey(session), old = target.get(key)
  if (!old || old.id !== old.control.agentSessionId && session.id === session.control.agentSessionId) target.set(key, session)
}
function addReferences(target: Map<string, AgentSessionSnapshot>, sessions: readonly SessionSnapshot[], refs: readonly Reference[], resolve: WorkspaceAgentExecutionResolver,
  confirmed?: Map<string, { hostId: string }>, members?: Map<string, WorkspaceAgentMember>): boolean {
  if (!refs.length) return false
  const index = agentSessionPresentationIndex(sessions)
  let unconfirmed = false
  for (const ref of refs) {
    const observed = resolve(ref), key = referenceKey(ref)
    if (observed) confirmed?.set(key, observed)
    else unconfirmed = true
    const execution = observed ?? confirmed?.get(key)
    if (!execution) { unconfirmed = true; continue }
    if (members) addMember(members, { hostId: execution.hostId, agentSessionId: ref.agentSessionId }, 'spatial')
    for (const session of index.get(ref.agentSessionId) ?? []) append(target, session, execution.hostId, ref.agentSessionId)
  }
  return unconfirmed
}
function addCollaborators(target: Map<string, AgentSessionSnapshot>, sessions: readonly SessionSnapshot[], hostId: string,
  collaborators: ScratchTopicSnapshot['collaborators'], members?: Map<string, WorkspaceAgentMember>, sources?: WorkspaceAgentSources) {
  if (!collaborators.length) return
  const index = agentSessionPresentationIndex(sessions)
  for (const plaque of collaborators) {
    const subject = { hostId, agentSessionId: plaque.sessionId }, presentations = (index.get(plaque.sessionId) ?? []).filter(session => session.control.hostId === hostId)
    for (const session of presentations) append(target, session, hostId, plaque.sessionId, plaque.providerId)
    const provider = sources?.get(subjectKey(subject))?.history?.providerId
    if (members && (!provider || provider === plaque.providerId) && (!presentations.length || presentations.some(session => session.providerId === plaque.providerId))) addMember(members, subject, 'collaborator')
  }
}
function catalogFor(state: WorkspaceAgentScopeState) {
  return workbenchNavigationCatalog(state, scratchTopicsForConfig(state.config, state.scratchTopicSnapshots))
}
function topicPaths(workspace: WorkspaceRecord, topicId: string, topic: ScratchTopicSnapshot | undefined,
  binding: SpaceZoneBinding | undefined, topics: readonly ScratchTopicSnapshot[] | null, retained: readonly string[] = []): string[] {
  const paths = new Set(retained)
  for (const path of [...topic?.confirmedDirectoryPaths ?? [], topic?.identityDirectoryPath, topic?.physicalDirectoryPath, binding?.directoryPath]) {
    if (path) paths.add(path)
  }
  if (topic && !topic.readError) paths.add(scratchTopicPhysicalPath(workspace, topic))
  for (const path of paths) {
    const owner = scratchTopicIdFromWorkspacePath(workspace.path, path, publishedScratchTopicPaths(topics))
    if ((owner || topic) && owner !== topicId) paths.delete(path)
  }
  return [...paths]
}
function collectionAgentScope(state: WorkspaceAgentScopeState, resource: WorkspaceRecord,
  topics: readonly ScratchTopicSnapshot[] | null, spaceId: string | null, held: ObjectScope | null): ObjectScope | null {
  if (!spaceId || spaceId === directoryIdentity(resource.hostId, resource.path)) return null
  const projects = desktopProjectCatalog(state)
  const collection = projects.overviewById.get(spaceId)
  const key = JSON.stringify(['collection-agent-list', resource.id, resource.hostId, resource.path, spaceId])
  const previous = held?.key === key ? held : null
  const byId = new Map(topics?.map(topic => [topic.id, topic]))
  const collectionTopics = new Map<string, CollectionTopicEvidence>()
  let issue = collection ? collection.readError ?? null : 'The original project directory is unconfirmed. Confirmed members remain available.'
  for (const member of projects.bySpace.get(spaceId) ?? []) {
    if (member.source === 'directory') collectionTopics.set(member.zoneId, {
      topicId: member.topicId, spaceId, paths: [], collaborators: []
    })
  }
  for (const [zoneId, binding] of Object.entries(state.spaceZoneBindings)) {
    if (!binding.topicId || binding.workspaceId !== resource.id || binding.relations?.[spaceId] !== true) continue
    const topicId = binding.topicId, topic = byId.get(topicId)
    const observedKind = scratchTopicKind(topicId, topic ? [topic] : null)
    const kind = observedKind === 'mote' ? observedKind : binding.contentKind ?? observedKind
    if (kind !== 'topic') {
      if (kind === 'unknown') issue ??= 'Some original project Topic identities are unconfirmed. Refresh the original directory.'
      continue
    }
    const old = previous?.collectionTopics?.get(zoneId)
    const missing = !topic || Boolean(topic.readError)
    const retained = missing && old?.topicId === topicId && old.spaceId === binding.spaceId ? old : undefined
    if (missing) issue ??= topic?.readError ?? 'Some original project Topic metadata is unconfirmed. Confirmed members remain available.'
    const paths = topicPaths(resource, topicId, topic, binding, topics, retained?.paths)
    collectionTopics.set(zoneId, { topicId, spaceId: binding.spaceId,
      paths, collaborators: [...retained?.collaborators ?? [], ...topic?.collaborators ?? []] })
  }
  const members = [...collectionTopics.values()]
  return { key, title: collection?.title ?? previous?.title ?? 'Project unavailable', topicId: null, hostId: resource.hostId, kind: 'collection', spaceId, zoneId: null,
    paths: [...new Set(members.flatMap(member => member.paths))], collaborators: members.flatMap(member => member.collaborators), collectionTopics, issue }
}
function objectScope(state: WorkspaceAgentScopeState, workspace: WorkspaceRecord, catalog: AgentMuxSpaceCatalog, held: ObjectScope | null): ObjectScope | null {
  const choice = state.workbenchSpaceSelection
  if (choice?.workspaceId !== workspace.id) return null
  if (choice.zoneId) {
    const member = desktopProjectCatalog(state).byZone.get(choice.zoneId)
    if (member?.source === 'directory') {
      const bound = choice.spaceId !== null && member.spaceIds.includes(choice.spaceId)
      return { key: JSON.stringify(['directory-topic', member.hostId, member.workspaceId, member.zoneId, member.topicId]),
        title: member.title || member.topicId, hostId: member.hostId ?? workspace.hostId, topicId: member.topicId,
        kind: 'topic', spaceId: choice.spaceId, zoneId: member.zoneId, paths: [], collaborators: [],
        issue: bound ? null : 'This Topic is no longer confirmed in the selected project. Check its original location.' }
    }
  }
  const resource = state.config?.workspaces.find(value => value.id === SCRATCH_WORKSPACE_ID)
  if (!resource) return null
  const space = catalog.spaces.find(space => space.spaceId === choice.spaceId)
  const selectedZone = choice.zoneId ? state.spaceZoneBindings[choice.zoneId] : undefined
  const topicId = choice.topicId ?? (selectedZone?.workspaceId === resource.id ? selectedZone.topicId : undefined)
    ?? (space?.kind === 'mote' ? space.topicId : undefined)
  const topics = scratchTopicsForConfig(state.config, state.scratchTopicSnapshots)
  if (!topicId) return choice.zoneId || workspace.id !== resource.id ? null : collectionAgentScope(state, resource, topics, choice.spaceId, held)
  const topic = topics?.find(value => value.id === topicId)
  const originals = Object.entries(state.spaceZoneBindings).filter(([, value]) => value.topicId === topicId && value.workspaceId === resource.id)
  const record = originals.length === 1 ? originals[0] : undefined
  const address = topic ? originalTopicAddress(resource, topic, state.spaceZoneBindings) : record ? { zoneId: record[0], spaceId: record[1].spaceId } : null
  const origin = address ? state.spaceZoneBindings[address.zoneId] : undefined
  const kind = origin?.contentKind ?? scratchTopicKind(topicId, topics)
  const paths = topicPaths(resource, topicId, topic, origin, topics)
  const hasZone = address && catalog.zones.some(zone => zone.zoneId === address.zoneId)
  const member = catalog.bindings.some(binding => binding.spaceId === choice.spaceId && binding.zoneId === choice.zoneId)
  const selectionMatches = kind === 'mote' ? choice.spaceId === address?.spaceId && (!choice.zoneId || member)
    : choice.zoneId === address?.zoneId && (member || choice.spaceId === null && !catalog.bindings.some(binding => binding.zoneId === choice.zoneId))
  const issue = topic?.readError ?? (!address || !hasZone || !selectionMatches || kind === 'unknown'
    ? 'The selected object membership is unconfirmed. Its exact reference and existing Agents are kept; refresh the original directory or spatial facts.'
    : !topic ? 'Original directory discovery is unavailable. Confirmed spatial membership remains available; retry the same directory.' : null)
  return { key: JSON.stringify(['object-agent-list', resource.id, resource.hostId, resource.path, topicId, address?.spaceId, address?.zoneId]), title: topic?.title ?? catalog.spaces.find(space => space.spaceId === address?.spaceId)?.name ?? 'Agents',
    topicId, hostId: resource.hostId, paths, collaborators: topic?.collaborators ?? [], kind,
    spaceId: address?.spaceId ?? null, zoneId: address?.zoneId ?? null, issue }
}
function objectZones(scope: ObjectScope, catalog: AgentMuxSpaceCatalog): Set<string> {
  if (scope.collectionTopics) return new Set(scope.collectionTopics.keys())
  if (scope.kind === 'mote' && scope.spaceId) return new Set(catalog.bindings.filter(binding => binding.spaceId === scope.spaceId).map(binding => binding.zoneId))
  return new Set(scope.zoneId ? [scope.zoneId] : [])
}
function workspaceZones(state: WorkspaceAgentScopeState, workspace: WorkspaceRecord, catalog: AgentMuxSpaceCatalog): Set<string> {
  if (workspace.id !== SCRATCH_WORKSPACE_ID) {
    const projectId = workspaceProjectId(workspace)
    return new Set(catalog.bindings.filter(binding => binding.spaceId === projectId).map(binding => binding.zoneId))
  }
  const spaces = new Set(Object.values(state.spaceZoneBindings).filter(value => value.workspaceId === workspace.id).map(value => value.spaceId))
  return new Set([...catalog.zones.filter(zone => zone.workspaceId === workspace.id).map(zone => zone.zoneId),
    ...catalog.bindings.filter(binding => spaces.has(binding.spaceId)).map(binding => binding.zoneId)])
}

/** Order validation covers the Workspace total and its exact current logical scope. */
export function workspaceAgentListMembers(state: WorkspaceAgentScopeState, workspace: WorkspaceRecord,
  resolveExecution: WorkspaceAgentExecutionResolver = noExecution): readonly AgentSessionSnapshot[] {
  const topics = scratchTopicsForConfig(state.config, state.scratchTopicSnapshots)
  const natural = workspaceAgentSessions(state.sessions, workspace, topics)
  const result = new Map<string, AgentSessionSnapshot>()
  for (const session of natural) append(result, session)
  if (workspace.id === SCRATCH_WORKSPACE_ID) for (const topic of topics ?? []) addCollaborators(result, state.sessions, workspace.hostId, topic.collaborators)
  const catalog = catalogFor(state)
  addReferences(result, state.sessions, references(catalog, workspaceZones(state, workspace, catalog)), resolveExecution)
  return [...result.values()]
}

/** A disposable projection over original membership and execution owners, never another registry. */
export function createWorkspaceAgentListSelector(resolveExecution: WorkspaceAgentExecutionResolver = noExecution) {
  const natural = createWorkspaceAgentSessionsSelector()
  let inputs: readonly unknown[] = [], scope: ObjectScope | null = null, held: ObjectScope | null = null
  let refs: readonly Reference[] = [], refInputs: readonly unknown[] = []
  const confirmedExecutions = new Map<string, { hostId: string }>()
  let previous: WorkspaceAgentList | null = null
  return (state: WorkspaceAgentScopeState, workspace: WorkspaceRecord, sourceSessions: readonly SessionSnapshot[] = state.sessions, sources?: WorkspaceAgentSources): WorkspaceAgentList => {
    const topics = scratchTopicsForConfig(state.config, state.scratchTopicSnapshots), catalog = catalogFor(state)
    const nextInputs = [workspace, state.workbenchSpaceSelection, topics, state.spaceZoneBindings, catalog]
    if (!same(inputs, nextInputs)) {
      scope = objectScope(state, workspace, catalog, held)
      const metadata = topics?.find(topic => topic.id === scope?.topicId)
      if (scope?.topicId && scope.issue && held?.key === scope.key && (!metadata || metadata.readError)) scope = {
        ...held, ...scope, paths: [...new Set([...held.paths, ...scope.paths])].filter(path => !topics?.some(topic =>
          topic.id !== scope!.topicId && scratchTopicIdFromWorkspacePath(workspace.path, path, [topic]) === topic.id)),
        collaborators: [...held.collaborators, ...scope.collaborators]
      }
      if (scope && (!scope.issue || scope.kind === 'collection')) held = scope
      if (!scope || held?.key !== scope.key) held = scope
      inputs = nextInputs
    }
    const key = scope?.key ?? JSON.stringify(['workspace-agent-list', workspace.id, workspace.hostId, workspace.path])
    if (previous?.key !== key) confirmedExecutions.clear()
    const nextRefInputs = [catalog, scope, workspace]
    if (!same(refInputs, nextRefInputs)) {
      refs = references(catalog, scope ? objectZones(scope, catalog) : workspaceZones(state, workspace, catalog))
      const retained = new Set(refs.map(referenceKey))
      for (const key of confirmedExecutions.keys()) if (!retained.has(key)) confirmedExecutions.delete(key)
      refInputs = nextRefInputs
    }
    const result = new Map<string, AgentSessionSnapshot>(), members = new Map<string, WorkspaceAgentMember>()
    const addWorkspace = (session: { hostId: string; workspacePath: string }, agentSessionId: string) => addMember(members, { hostId: session.hostId, agentSessionId }, 'workspace', session.workspacePath)
    if (scope) {
      for (const path of scope.paths) for (const session of sessionPresentationsAtPath(sourceSessions, scope.hostId, path)) append(result, session, scope.hostId)
    } else {
      for (const session of natural(sourceSessions, workspace, topics)) append(result, session)
    }
    for (const session of result.values()) addWorkspace(session, session.control.agentSessionId)
    if (sources) {
      const paths = sourcesAtPaths(sources, scope?.hostId ?? workspace.hostId)
      const relevant = scope?.paths ?? (workspace.id === SCRATCH_WORKSPACE_ID ? [...paths?.keys() ?? []].filter(path => workspaceOwnsSessionPath(workspace, { hostId: workspace.hostId, workspacePath: path }, topics)) : [workspace.path])
      for (const path of relevant) for (const source of paths?.get(path) ?? []) addWorkspace({ hostId: source.hostId, workspacePath: path }, source.agentSessionId)
    }
    if (scope) addCollaborators(result, sourceSessions, scope.hostId, scope.collaborators, members, sources)
    else if (workspace.id === SCRATCH_WORKSPACE_ID) for (const topic of topics ?? []) addCollaborators(result, sourceSessions, workspace.hostId, topic.collaborators, members, sources)
    const unknownExecution = addReferences(result, sourceSessions, refs, resolveExecution, confirmedExecutions, members)
    const sessions = [...result.values()], title = scope?.title ?? workspace.name
    const issue = scope?.issue ?? (unknownExecution ? 'Some original Agent execution identities are unconfirmed. Confirmed members remain available; refresh those exact spatial references.' : null)
    const values = [...members.values()], sameOriginals = previous?.key === key && sameMembers(previous.members, values)
    if (previous && previous.key === key && previous.title === title && previous.issue === issue && same(previous.sessions, sessions) && sameOriginals) return previous
    previous = { key, title, sessions: previous?.key === key && same(previous.sessions, sessions) ? previous.sessions : sessions, members: sameOriginals ? previous!.members : values, issue }
    return previous
  }
}
