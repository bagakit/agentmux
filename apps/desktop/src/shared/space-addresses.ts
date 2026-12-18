import { projectDescriptionSpace, type ProjectTopicFact, type SpatialJson } from '@agentmux/core/spatial-graph'
import { folderSpaceFacts } from '@agentmux/core/space-folder'
import type { AgentMuxSpaceFact, AgentMuxZoneFact, AgentMuxSpaceDestination, AgentMuxSpaceMutationReport, AgentMuxSpaceBindingFact, AgentMuxSpaceAddress, AgentMuxSpatialIssue, TopicCategory } from '@agentmux/core/control'
import type { AgentMuxAgentForkSource, AgentMuxRunRef } from '@agentmux/core'
import type { AppConfig, ScratchTopicSnapshot, WorkspaceRecord } from './contracts'
import { SCRATCH_WORKSPACE_ID, PMO_TEAMS_TOPIC_ID, scratchTopicPhysicalPath, directoryIdentity, homeZoneId } from '@agentmux/host/mote-model'
import { isKnowledgeTopic, knownTopicContentSpaceId } from '@agentmux/host/topic-categories'

/** Durable directory identity shared by the Space tree, CLI and Project grouping. */
export { directoryIdentity, homeZoneId } from '@agentmux/host/mote-model'
export { workspaceZoneId } from '@agentmux/core/space-identity'
import { workspaceZoneId } from '@agentmux/core/space-identity'

/** A failed Host read cannot replace the durable original identity with a logical-path guess. */
export function originalTopicAddress(workspace: Pick<WorkspaceRecord, 'id' | 'hostId' | 'path'>, topic: Pick<ScratchTopicSnapshot, 'id' | 'directoryPath' | 'identityDirectoryPath' | 'readError'>, bindings: SpaceZoneBindings): { spaceId: string; zoneId: string } | null {
  const spaceId = knownTopicContentSpaceId(workspace, topic);
  if (spaceId === null) {
    const original = Object.entries(bindings).filter(([, binding]) => binding.topicId === topic.id && binding.workspaceId === workspace.id);
    return original.length === 1 ? { spaceId: original[0]![1].spaceId, zoneId: original[0]![0] } : null;
  }
  return { spaceId, zoneId: homeZoneId(spaceId) };
}

/** Both Launcher entry points need the original Topic resource, not just a possible home address. */
export function boundTopicZone(workspace: WorkspaceRecord, topic: ScratchTopicSnapshot, bindings: SpaceZoneBindings) {
  const address = originalTopicAddress(workspace, topic, bindings)
  const binding = address && bindings[address.zoneId]
  if (!address || !binding || binding.workspaceId !== workspace.id || binding.topicId !== topic.id ||
      binding.directoryPath && binding.directoryPath !== scratchTopicPhysicalPath(workspace, topic)) return undefined
  return { zoneId: address.zoneId, relations: binding.relations }
}

/** A Core owner is a default display, never the source of the Home identity. */
export function topicSpatialAddress(config: AppConfig | null, topic: ScratchTopicSnapshot, bindings: SpaceZoneBindings = {},
  categories: readonly TopicCategory[] = [], displaySpaceId?: string, selected?: { spaceId: string | null; zoneId: string | null } | null): { spaceId: string; zoneId: string } | null {
  const workspace = config?.workspaces.find(workspace => workspace.id === SCRATCH_WORKSPACE_ID)
  if (!workspace) return null
  const source = originalTopicAddress(workspace, topic, bindings)
  if (!source) return null
  const { zoneId } = source, binding = bindings[zoneId]
  if (binding && (binding.workspaceId !== workspace.id || binding.topicId && binding.topicId !== topic.id)) return null
  if (displaySpaceId !== undefined) return binding?.relations?.[displaySpaceId] === true && binding.topicId === topic.id
    ? { spaceId: displaySpaceId, zoneId } : null
  if (!binding || binding.contentKind === 'mote' || binding.contentKind !== 'topic' && !isKnowledgeTopic(topic)) return source
  if (selected?.zoneId === zoneId && selected.spaceId && binding.relations?.[selected.spaceId] === true)
    return { spaceId: selected.spaceId, zoneId }
  const owner = boundTopicOwner(binding)
  if (owner) return { spaceId: owner, zoneId }
  if (binding.relations?.[source.spaceId] === true) return source
  // Standalone content predates Project registration. A single original display
  // remains usable without gaining ownership or overwriting an unconfirmed owner.
  if (binding.ownerSpaceId !== undefined) return null
  const linked = Object.keys(binding.relations ?? {}).filter(id => binding.relations![id] === true)
  if (linked.length === 1 && binding.topicId === topic.id) {
    const spaceId = linked[0]!
    const project = observedProjectTopic in binding ? binding[observedProjectTopic]?.spaceIds.includes(spaceId)
      : categories.some(item => item.spaceId === spaceId && item.hostId === workspace.hostId)
    if (project) return { spaceId, zoneId }
  }
  return linked.length || binding.relations ? null : source
}

export function boundTopicOwner(binding: SpaceZoneBinding | undefined): string | undefined {
  if (!binding) return
  const topic = binding[observedProjectTopic]
  if (topic && (topic.workspaceId !== binding.workspaceId || topic.source === 'managed' && topic.topicId !== binding.topicId)) return
  const owner = observedProjectTopic in binding ? topic?.ownerSpaceId : binding.ownerSpaceId
  return owner && binding.relations?.[owner] === true ? owner : undefined
}

/** Resolve execution resources independently of every display Space and current focus. */
export function projectResourceWorkspace(workspaces: readonly WorkspaceRecord[], projectId: string, sourceWorkspaceId?: string): WorkspaceRecord {
  const candidates = workspaces.filter(workspace => !workspace.closeout && workspace.id !== SCRATCH_WORKSPACE_ID &&
    directoryIdentity(workspace.hostId, workspace.repoPath ?? workspace.path) === projectId)
  if (!candidates.length) throw Object.assign(new Error('The exact resource Project is unknown. Discover it with amux app snapshot.'), { code: 'SPACE_RESOURCE_PROJECT_UNKNOWN' })
  if (sourceWorkspaceId !== undefined) {
    const selected = candidates.find(workspace => workspace.id === sourceWorkspaceId)
    if (!selected) throw Object.assign(new Error('The resource Workspace is not in the specified Project.'), { code: 'SPACE_RESOURCE_PROJECT_UNKNOWN' })
    return selected
  }
  const roots = candidates.filter(workspace => workspace.path === (workspace.repoPath ?? workspace.path) && workspace.kind !== 'worktree')
  if (roots.length === 1) return roots[0]!
  if (roots.length === 0 && candidates.length === 1) return candidates[0]!
  throw Object.assign(new Error('This Project has multiple possible execution sources. Specify --source-workspace using an exact Workspace from app snapshot.'), { code: 'SPACE_RESOURCE_SOURCE_REQUIRED' })
}

/** Extra resource association only; directories, Git and runtime facts remain at their owners. */
export type SpaceZoneBinding = {
  /** Original creation/resource context; never a unique display parent. */
  spaceId: string
  workspaceId: string
  /** Topic content identity and confirmed resource path projected from the same Core Zone. */
  topicId?: string
  directoryPath?: string
  /** Provenance for a default directory; not an override of the Core Zone's effective path. */
  workspacePath?: string
  /** Read projection of the Core Zone, not a second durable resource descriptor. */
  resource?: Omit<AgentMuxZoneFact, 'zoneId' | 'workspaceId'>
  contentKind?: 'topic' | 'mote'
  /** An absent owner field identifies legacy content. A null owner is unconfirmed. */
  ownerSpaceId?: string | null
  /** Confirmed memberships and explicit edits on this same durable record. */
  relations?: Record<string, boolean>
  /** Runtime-only scope of the Core observation, shared by all projected Zones. */
  [observedSpatialSpaces]?: ReadonlySet<string>
  /** Derived from the original Core catalog. Never write a legacy inference to the descriptor. */
  [observedProjectTopic]?: ProjectTopicFact | null
  [directoryTopicDescriptor]?: SpatialJson | undefined
}
// The scope belongs to the live Core projection and never enters the preference file.
export const observedProjectTopic = Symbol('observedProjectTopic')
export const directoryTopicDescriptor = Symbol('directoryTopicDescriptor')
export const observedSpatialSpaces = Symbol('observedSpatialSpaces')
export type SpaceZoneBindings = Record<string, SpaceZoneBinding>
/** Original spatial admissions and bounded follow-up input; layout, Session and delivery facts keep their existing owners. */
export type SpatialRequestBinding = {
  requestId: string
  inputDigest: string
  operation: 'agent.open' | 'space.mv' | 'agent.message'
  /** Original business intent on this same creation record, never a second operation ledger. */
  purpose?: 'goal-global-patrol' | 'browser-agent'
  /** Original Browser click and authored first input, on the existing creation admission. */
  browserAgent?: {
    browserId: string; navigationId: string; controlRevision: number
    source: { displayWorkspaceId: string; groupId: string; tabId: string; regionId: string }
    /** Browser resource remains fixed even when the new Agent uses another execution directory. */
    workspaceId: string; hostId: string; executionPath: string
    browserResource?: { hostId: string; path: string }
    executionWorkspaceId?: string
    environment?: { mode: 'normal' | 'private'; profileId: string | null }
    messageOperationId: string; prompt: string; note: string
    recipient?: import('./contracts').AgentSessionControl
    /** Original queue admitted; further clicks inspect its input rather than recreating it. */
    inputStarted?: true
  }
  tabId: string
  regionId: string
  agentSessionId: string
  createAgent: boolean
  /** First failure of this admitted operation; later reads cannot replace its evidence. */
  originalFailure?: AgentMuxSpatialIssue
  /** Consumes a proven pre-dispatch rejection before its explicit continuation crosses IPC. */
  recoveryLaunchClaimed?: true
  /** Original Core owner, independent of any later display move. */
  executionHostId?: string
  /** Original selected tool resource, independent of display and Agent Run cwd. */
  toolWorkspace?: { id: string; hostId: string; path: string }
  /** User's recovery choice. Correlation only; Core remains the creation/history owner. */
  recovery?: { hostId: string; agentSessionId: string; tabId: string; regionId: string } & (
    | { mode: 'takeover' | 'analyze'; historySource: 'captured' | 'native'; executorId?: string }
    /** A new conversation with the original Executor once Core holds none to continue; reads no history. */
    | { mode: 'start-new'; executorId: string; historySource?: never })
  /** An explicit message recipient reference, never a payload or delivery receipt. */
  recoveryRecipient?: { hostId: string; agentSessionId: string; topicId: string; tabId: string; regionId: string }
  /** Only a failed handoff before queue admission can grant another first send. */
  recoveryInput?: { phase: 'unsent' } | { phase: 'reserved'; expectedRun: AgentMuxRunRef }
  /** Exact source of this admitted fork, including before a new Session can be observed. */
  forkSource?: AgentMuxAgentForkSource
  from?: AgentMuxSpaceAddress
  target: Pick<AgentMuxSpaceDestination, 'spaceId' | 'zoneId' | 'tabId' | 'regionId' | 'displayWorkspaceId' | 'groupId'>
  resource?: { hostId: string; path: string; kind: 'directory' | 'worktree'; branch: string | null; sourceWorkspaceId: string }
}
export type SpaceZoneResourceInput = { spaceId: string; resource: NonNullable<AgentMuxSpaceDestination['newZone']> }
export type SpaceZoneResourceResult = {
  config: AppConfig
  workspace: WorkspaceRecord | null
  resource: NonNullable<AgentMuxSpaceMutationReport['resource']>
  issue?: { code: string; message: string }
}

export function spaceZoneMembership(binding: SpaceZoneBinding | undefined, spaceId: string): boolean | undefined {
  return binding?.relations?.[spaceId] ?? (binding?.[observedSpatialSpaces]?.has(spaceId) ? false : undefined)
}

/** Keep all original displays in presentation order, including the empty set.
 * A Tab's retained content Space cannot restore a removed Project binding. */
export function spatialCategorySeeds(bindings: SpaceZoneBindings, categories: readonly TopicCategory[]): Map<string, readonly string[]> {
  const rank = new Map<string, number>()
  for (const category of categories) if (!rank.has(category.spaceId)) rank.set(category.spaceId, rank.size)
  const result = new Map<string, readonly string[]>()
  for (const [zoneId, binding] of Object.entries(bindings)) {
    if (binding.workspaceId !== SCRATCH_WORKSPACE_ID || binding.contentKind === 'mote' || !binding.relations && binding.ownerSpaceId === undefined) continue
    const linked = Object.keys(binding.relations ?? {}).filter(id => binding.relations![id] === true)
    if (!binding.topicId && !(homeZoneId(binding.spaceId) === zoneId && linked.some(id => rank.has(id)))) continue
    result.set(zoneId, linked.sort((a, b) => (rank.get(a) ?? rank.size) - (rank.get(b) ?? rank.size)))
  }
  return result
}

export function spatialSources(config: AppConfig | null, topics: readonly ScratchTopicSnapshot[], bindings: SpaceZoneBindings = {},
  retained: readonly { workspaceId: string; space: { zoneId: string; spaceId: string } }[] = [], categories: readonly TopicCategory[] = [],
  categorySeeds?: ReadonlyMap<string, readonly string[]>): {
  spaces: AgentMuxSpaceFact[]; zones: AgentMuxZoneFact[]; bindings: AgentMuxSpaceBindingFact[]
} {
  const spaces = new Map<string, AgentMuxSpaceFact>()
  const zones = new Map<string, AgentMuxZoneFact>()
  const seeds = new Map<string, Set<string>>()
  const conflictingResources = new Set<string>()
  const topicDisplays = categorySeeds ?? spatialCategorySeeds(bindings, categories)
  const workspaces = new Map(config?.workspaces.map(workspace => [workspace.id, workspace]))
  const scratchWorkspace = workspaces.get(SCRATCH_WORKSPACE_ID)
  const topicHomes = new Map<string, string>(scratchWorkspace ? topics.flatMap(topic => {
    const address = originalTopicAddress(scratchWorkspace, topic, bindings);
    if (!address) return [];
    const path = bindings[address.zoneId]?.directoryPath ?? (topic.readError && !topic.physicalDirectoryPath ? null : scratchTopicPhysicalPath(scratchWorkspace, topic));
    return path ? [[address.spaceId, path] as [string, string]] : [];
  }) : [])
  const addZone = (zoneId: string, workspaceId: string, spaceId: string, homePath?: string): void => {
    const workspace = workspaces.get(workspaceId)
    // Read the original factory/context pair without minting or rewriting its opaque identity.
    let homeContext: unknown, directoryContext: unknown
    try { homeContext = JSON.parse(zoneId); directoryContext = JSON.parse(spaceId) } catch { /* Unknown original context is retained. */ }
    const originalHome = Array.isArray(homeContext) && homeContext.length === 2 && homeContext[1] === 'home' &&
      typeof homeContext[0] === 'string' && homeZoneId(homeContext[0]) === zoneId
    const resourcePath = homePath ?? (originalHome && zoneId === homeZoneId(spaceId) && workspace?.id === SCRATCH_WORKSPACE_ID ? topicHomes.get(spaceId) ?? (
      Array.isArray(directoryContext) && directoryContext.length === 2 && directoryContext[0] === workspace.hostId &&
      typeof directoryContext[1] === 'string' && (directoryContext[1].startsWith('/') || /^[A-Za-z]:[\\/]/.test(directoryContext[1]) || directoryContext[1].startsWith('\\\\')) ? directoryContext[1] : undefined) : undefined)
    let fact: AgentMuxZoneFact = workspace && (!originalHome || resourcePath) ? {
      // A confirmed directory anchor changes the resource, not the Zone's original kind.
      zoneId, workspaceId, kind: resourcePath && originalHome ? 'home' : workspace.kind === 'worktree' ? 'worktree' : 'directory',
      hostId: workspace.hostId, directoryPath: resourcePath ?? workspace.path, branch: workspace.branch ?? null
    } : { zoneId, workspaceId, kind: 'unknown', hostId: null, directoryPath: null, branch: null,
      issue: 'The original Zone resource context is unavailable; its identity and bindings are retained.' }
    const binding = bindings[zoneId]
    const resource = binding?.workspaceId === workspaceId ? binding.resource : undefined
    if (resource) {
      // Only a confirmed default on the original Host follows a Workspace rebind.
      // Explicit directories, unavailable facts and foreign Hosts retain the Core observation.
      const followsWorkspace = binding!.directoryPath === undefined && !originalHome && workspace &&
        resource.kind !== 'unknown' && resource.hostId === workspace.hostId && resource.directoryPath !== null
      fact = { zoneId, workspaceId, ...resource, ...(followsWorkspace ? {
        directoryPath: workspace.path, kind: workspace.kind === 'worktree' ? 'worktree' : 'directory',
        branch: workspace.branch ?? null
      } : {}) }
    }
    const previous = zones.get(zoneId)
    if (previous && (previous.workspaceId !== workspaceId || previous.kind === 'home' && fact.kind === 'home' &&
      (previous.hostId !== fact.hostId || previous.directoryPath !== fact.directoryPath))) conflictingResources.add(zoneId)
    if (conflictingResources.has(zoneId)) zones.set(zoneId, { ...(previous ?? fact), kind: 'unknown', hostId: null, directoryPath: null, branch: null,
      issue: 'Original Zone resource contexts conflict; its identity and every saved binding are retained.' })
    else if (!previous || previous.kind === 'unknown' && fact.kind !== 'unknown' || fact.kind === 'home') zones.set(zoneId, fact)
    const members = seeds.get(zoneId) ?? new Set<string>()
    if (!topicDisplays.has(zoneId)) members.add(spaceId)
    seeds.set(zoneId, members)
  }
  for (const workspace of workspaces.values()) {
    if (workspace.closeout) continue
    if (workspace.id === SCRATCH_WORKSPACE_ID) continue
    const root = workspace.repoPath ?? workspace.path
    const { space } = folderSpaceFacts(workspace), spaceId = space.spaceId
    const existing = spaces.get(spaceId)
    if (!existing || workspace.path === root) spaces.set(spaceId, space)
    addZone(workspaceZoneId(spaceId, workspace.id), workspace.id, spaceId)
  }
  const scratch = workspaces.get(SCRATCH_WORKSPACE_ID)
  if (scratch) {
    const container = directoryIdentity(scratch.hostId, scratch.path)
    spaces.set(container, { spaceId: container, kind: 'container', name: scratch.name,
      hostId: scratch.hostId, directoryPath: scratch.path, projectId: null })
    addZone(homeZoneId(container), scratch.id, container, scratch.path)
    for (const category of categories) {
      const current = spaces.get(category.spaceId)
      if (category.spaceId === container) continue
      const next = projectDescriptionSpace(current, category)
      if (next) spaces.set(category.spaceId, next)
    }
    for (const topic of topics) {
      const source = originalTopicAddress(scratch, topic, bindings)
      if (!source) continue
      const { spaceId, zoneId } = source
      const path = bindings[zoneId]?.directoryPath ?? scratchTopicPhysicalPath(scratch, topic)
      const knownKind = bindings[zoneId]?.contentKind
      const kind = knownKind ?? (!isKnowledgeTopic(topic) ? 'mote' : topic.readError ? 'container' : 'topic')
      const displays = topicDisplays.get(zoneId)
      // The Host has confirmed the original Mote directory even if a document within it could not be read.
      const originalMoteDirectory = kind === 'mote' && topic.identityDirectoryPath && topic.physicalDirectoryPath
      if (kind === 'mote' || !spaces.has(spaceId) && (kind !== 'topic' || !displays || displays.includes(spaceId))) spaces.set(spaceId, { spaceId, kind,
        name: topic.id === PMO_TEAMS_TOPIC_ID ? 'Mote' : topic.title, hostId: scratch.hostId,
        directoryPath: path, projectId: null, topicId: topic.id, ...(topic.readError && !originalMoteDirectory ? { issue: topic.readError } : {}) })
      addZone(zoneId, scratch.id, spaceId, path)
    }
  }
  for (const [zoneId, binding] of Object.entries(bindings)) {
    if (binding && typeof binding.spaceId === 'string' && typeof binding.workspaceId === 'string') addZone(zoneId, binding.workspaceId, binding.spaceId, binding.directoryPath)
  }
  for (const tab of retained) addZone(tab.space.zoneId, tab.workspaceId, tab.space.spaceId, bindings[tab.space.zoneId]?.directoryPath)
  const relations: AgentMuxSpaceBindingFact[] = []
  let motes: Map<string, SpaceZoneBinding> | undefined
  for (const [zoneId, members] of seeds) {
    const binding = bindings[zoneId]
    const displays = topicDisplays.get(zoneId)
    if (!displays) for (const [spaceId, linked] of Object.entries(binding?.relations ?? {})) {
      if (linked === true) members.add(spaceId)
    }
    for (const spaceId of displays ?? members) {
      if (spaceZoneMembership(binding, spaceId) === false) continue
      // This is the original durable Space identity, not a resource-location inference.
      if (!spaces.has(spaceId)) {
        let identity: unknown
        try { identity = JSON.parse(spaceId) } catch { identity = null }
        if (Array.isArray(identity) && identity.length === 2 && typeof identity[0] === 'string' && typeof identity[1] === 'string') {
          if (!motes) {
            motes = new Map()
            for (const item of Object.values(bindings)) if (item.contentKind === 'mote' && !motes.has(item.spaceId)) motes.set(item.spaceId, item)
          }
          const origin = motes.get(spaceId)
          spaces.set(spaceId, { spaceId, kind: origin ? 'mote' : 'container', ...(origin?.topicId ? { topicId: origin.topicId } : {}), name: origin ? 'Mote' : identity[1].split('/').filter(Boolean).at(-1) ?? identity[1],
            hostId: identity[0], directoryPath: identity[1], projectId: null,
            issue: 'Filesystem Space discovery is unavailable; its durable Zone binding is retained.' })
        }
      }
      relations.push({ zoneId, spaceId })
    }
  }
  return { spaces: [...spaces.values()], zones: [...zones.values()], bindings: relations }
}
