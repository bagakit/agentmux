import { confirmInboxDescription, prepareInbox, type InboxUpgrade } from './inbox-storage.js'
import type { TopicKnowledgeOwner } from './topic-knowledge.js'
import { isDeepStrictEqual } from 'node:util'
import { mintObjectId } from '@agentmux/core/object-id'
import { join, dirname } from 'node:path'

import { mkdir, lstat } from 'node:fs/promises'
import { AgentMuxError, durableWriteFile } from '@agentmux/core'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import { INBOX_CATEGORY_ID, INBOX_TITLE, planProjectTopicOwnership, projectCatalog, projectDescription, projectSpace, projectTopicClaims, registerProjectDescription, type AgentMuxSpatialGraph, type AgentMuxSpatialState, type ProjectTopicFact, type SpatialJson } from '@agentmux/core/spatial-graph'
import type { TopicCategory, TopicMigrationPreview, TopicMigrationReceipt, TopicUnavailable } from '@agentmux/core/control'
import type { WorkspaceRecord } from './content-types.js'
import type { ScratchTopicSnapshot } from './mote-topic-model.js'
import { scratchTopicPhysicalPath, scratchTopicStorageRoots } from './mote-topic-model.js'
import type { TopicDestination, TopicSpatialPort, TopicSpatialInspection, TopicSpatialIdentity } from './topic-knowledge.js'
import { directoryIdentity } from './mote-model.js'
import { isKnowledgeTopic, topicContentSpaceId, topicContentZoneId } from './topic-categories.js'

const resource = (value: unknown): SpatialJson => JSON.parse(JSON.stringify(value)) as SpatialJson
const emptyGraph = (): AgentMuxSpatialGraph => ({ spaces: [], zones: [], bindings: [], tabs: [], regions: [], layouts: {}, tabLayouts: {}, resources: {} })
function error(message: string, code: string): never { throw new AgentMuxError(message, code) }

/** The Project catalog omits Motes and older Topic Spaces without a Home descriptor.
 * Index them once per graph, including a batch of registrations, on the original Host. */
function reservedContent(graph: AgentMuxSpatialGraph, workspace: WorkspaceRecord) {
  const motes = new Set<string>()
  const homes = new Map<string, string>()
  const topics = groupByKey(graph.spaces, space => space.kind === 'topic' && space.hostId === workspace.hostId ? space.topicId ?? null : null)
  for (const space of graph.spaces)
    if (space.kind === 'mote' && space.hostId === workspace.hostId && space.topicId) motes.add(space.topicId)
  for (const zone of graph.zones) {
    if (zone.workspaceId !== workspace.id || zone.hostId !== null && zone.hostId !== workspace.hostId) continue
    if (zone.kind === 'home' && zone.directoryPath) homes.set(zone.zoneId, zone.directoryPath)
    const origin = graph.resources['zone:' + zone.zoneId]
    if (origin && typeof origin === 'object' && !Array.isArray(origin) && origin.contentKind === 'mote' && typeof origin.topicId === 'string')
      motes.add(origin.topicId)
  }
  return (topicId: string, original?: ScratchTopicSnapshot) => {
    const held = topics.get(topicId)
    if (!held) return { mote: motes.has(topicId), otherTopic: false }
    const verified = original && topicContentSpaceId(workspace, original)
    const path = original && homes.get(topicContentZoneId(workspace, original))
    const moved = original && path && path !== scratchTopicPhysicalPath(workspace, original) && !original.confirmedDirectoryPaths?.includes(path)
    return { mote: motes.has(topicId), otherTopic: Boolean(moved) || held.some(space => space.spaceId !== verified) }
  }
}

/** A registered Topic retains its product ID even when unbound or outside Host discovery. */
function assertManagedTopicId(matches: ProjectTopicFact[], topicId: string, reserved: { mote: boolean; otherTopic: boolean }, originalZoneId?: string): void {
  // A previous version could already have registered both. Keep the original managed Zone usable.
  if (matches.some(topic => topic.source === 'managed' && topic.zoneId === originalZoneId)) return
  if (reserved.mote)
    error(`ID ${topicId} belongs to a Mote. Restore its original directory or choose a fresh ID for a new Topic. Existing files and workfaces are kept.`, 'TOPIC_TARGET_IS_MOTE')
  if (matches.some(topic => topic.source === 'directory'))
    error('A directory Topic already holds this ID. Inspect the original Project or choose a fresh ID for a new Topic. Existing files and workfaces are kept.', 'SPACE_TARGET_CHANGED')
  // Readable originals return before creation preflight. Core resolves older IDs stored only on a Topic Space.
  if (reserved.otherTopic || matches.some(topic => topic.source === 'managed'))
    error(`Topic ${topicId} is already registered. Restore its original directory and retry with the same ID. Existing bindings and workfaces are kept.`, 'TOPIC_CONTENT_UNAVAILABLE')
}

/** Classifying content cannot replace its original Core identity, even if SOUL is missing. */
function assertKnowledgeTopicIdentity(original: SpatialJson | undefined, content: AgentMuxSpatialGraph['spaces'][number] | undefined,
  contentId: string, workspace: WorkspaceRecord, topic: ScratchTopicSnapshot): void {
  if (content?.kind === 'mote' ||
    original && typeof original === 'object' && !Array.isArray(original) && original.contentKind === 'mote')
    error('The original Core identity belongs to a Mote. Its workface and content are retained; inspect its original identity before changing its classification.', 'TOPIC_TARGET_IS_MOTE')
  if (content?.kind === 'topic' && content.topicId !== undefined && content.topicId !== topic.id ||
    original !== undefined && (!original || typeof original !== 'object' || Array.isArray(original) ||
    original.contentKind !== undefined && original.contentKind !== 'topic' ||
    original.topicId !== undefined && original.topicId !== topic.id ||
    original.workspaceId !== undefined && original.workspaceId !== workspace.id ||
    original.spaceId !== undefined && original.spaceId !== contentId))
    error('The original content identity contradicts this Topic. Inspect its original identity; its workface and content are retained.', 'TOPIC_IDENTITY_UNCONFIRMED')
}

type TopicProject = TopicCategory | Pick<TopicCategory, 'spaceId' | 'hostId'>

function hasExplicitOwner(graph: AgentMuxSpatialGraph, zoneId: string): boolean {
  const origin = graph.resources['zone:' + zoneId]
  return !!origin && typeof origin === 'object' && !Array.isArray(origin) && Object.hasOwn(origin, 'ownerSpaceId')
}

/** Legacy discoveries can make an old classification ambiguous, never confirm an owner. */
function membershipReader(graph: AgentMuxSpatialGraph, workspace: WorkspaceRecord, categories: TopicCategory[]) {
  const spaces = new Map(graph.spaces.map(space => [space.spaceId, space]))
  const { catalog, unclaimed } = projectTopicClaims(graph)
  const managed = new Map(catalog.topics.filter(topic => topic.source === 'managed').map(topic => [topic.zoneId, topic]))
  const registrations = groupByKey(catalog.topics, topic => topic.topicId)
  const reserved = reservedContent(graph, workspace)
  const hosts = new Map([...categories, ...catalog.projects.filter(project => project.categoryId)].map(item => [item.spaceId, item.hostId]))
  const bindings = groupByKey(graph.bindings, binding => hosts.has(binding.spaceId) ? binding.zoneId : null)
  return (topic: ScratchTopicSnapshot, intent?: 'move') => {
    const zoneId = topicContentZoneId(workspace, topic), contentId = topicContentSpaceId(workspace, topic)
    assertKnowledgeTopicIdentity(graph.resources['zone:' + zoneId], spaces.get(contentId), contentId, workspace, topic)
    const previousCategorySpaceIds = (bindings.get(zoneId) ?? []).map(binding => binding.spaceId)
    const original = { zoneId, previousCategorySpaceIds, matches: registrations.get(topic.id) ?? [], reserved: reserved(topic.id, topic) }
    const local = previousCategorySpaceIds.filter(id => hosts.get(id) === workspace.hostId)
    const explicit = hasExplicitOwner(graph, zoneId)
    if (!explicit && !local.length) return { ...original, ownerSpaceId: null }
    const current = managed.get(zoneId)
    if (explicit && unclaimed.has(zoneId) && current?.topicId === topic.id && current.hostId === workspace.hostId &&
        (!local.length || intent === 'move')) return { ...original, ownerSpaceId: null }
    if (current?.topicId !== topic.id || !current.ownerSpaceId || current.hostId !== workspace.hostId ||
        !explicit && (local.length !== 1 || current.ownerSpaceId !== local[0]))
      error('The original Topic owner is unconfirmed. Inspect its project bindings and retry with one confirmed owner. All bindings and workfaces are kept.', 'PROJECT_TOPIC_OWNER_UNKNOWN')
    return { ...original, ownerSpaceId: current.ownerSpaceId }
  }
}

/** One explicit topology conversion. No file, layout, Region, execution or content identity is moved. */
export function registerKnowledgeTopic(graph: AgentMuxSpatialGraph, workspace: WorkspaceRecord,
  topic: ScratchTopicSnapshot, project: TopicProject, membership = membershipReader(graph, workspace, [])(topic)): void {
  const contentId = topicContentSpaceId(workspace, topic), { zoneId, ownerSpaceId, matches } = membership
  // Files and spatial registration are separate transactions. Recheck the graph used for CAS.
  assertManagedTopicId(matches, topic.id, membership.reserved, zoneId)
  if (project.hostId !== workspace.hostId)
    error('Choose a project on the original Topic Host. Existing bindings are kept.', 'TOPIC_CATEGORY_UNAVAILABLE')
  if ('categoryId' in project) {
    confirmInboxDescription(graph, project)
    registerProjectDescription(graph, project)
  }
  const existing = graph.zones.find(zone => zone.zoneId === zoneId)
  if (existing && (existing.workspaceId !== workspace.id || existing.hostId !== null && existing.hostId !== workspace.hostId))
    error('The original Topic Zone contradicts its resource. Its workface is retained; inspect the exact Zone.', 'TOPIC_ZONE_CONTEXT_CONFLICT')
  if (!existing) graph.zones.push({ zoneId, workspaceId: workspace.id, kind: 'home', hostId: workspace.hostId,
    directoryPath: scratchTopicPhysicalPath(workspace, topic), branch: null })
  const key = 'zone:' + zoneId
  const original = graph.resources[key]
  const origin = original && typeof original === 'object' && !Array.isArray(original) ? original : {}
  graph.resources[key] = { ...origin, spaceId: contentId, workspaceId: workspace.id, topicId: topic.id, contentKind: 'topic' }
  const planned = planProjectTopicOwnership(graph, {
    source: 'managed', topicId: topic.id, zoneId, ownerSpaceId, targetSpaceId: project.spaceId
  })
  graph.bindings = planned.graph.bindings
  graph.resources = planned.graph.resources
  // tab.space is its original resource context, not a display parent. It remains unchanged.
}

/** Only the previewed hierarchy migration can retire a Space and relocate its other displays. */
function retireTopicSpaces(graph: AgentMuxSpatialGraph, items: TopicMigrationPreview['topics']): void {
  const standalone = new Set(graph.spaces.filter(space => space.kind === 'topic').map(space => space.spaceId))
  const replacements = new Map(items.filter(item => standalone.has(item.sourceSpaceId)).map(item => [item.sourceSpaceId, item.categorySpaceId]))
  if (!replacements.size) return
  const bindings = graph.bindings.map(binding => {
    const spaceId = replacements.get(binding.spaceId)
    return spaceId ? { ...binding, spaceId } : binding
  })
  graph.bindings = [...new Map(bindings.map(binding => [JSON.stringify([binding.zoneId, binding.spaceId]), binding])).values()]
  graph.spaces = graph.spaces.filter(space => !replacements.has(space.spaceId))
}

type Ports = {
  state: AgentMuxSpatialStateStore
  workspace(): WorkspaceRecord
  topics(): Promise<ScratchTopicSnapshot[]>
  categories(): Promise<TopicCategory[]>
  ensureDefaultCategory(): Promise<TopicCategory>
  inbox?: TopicKnowledgeOwner
}

/** Request-local indexes let all entries share one authoritative graph observation. */
function groupByKey<T>(items: readonly T[], key: (item: T) => string | null | undefined): Map<string, T[]> {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const id = key(item)
    if (!id) continue
    const group = groups.get(id)
    if (group) group.push(item)
    else groups.set(id, [item])
  }
  return groups
}

// A classified Home can predate explicit ownership even after its standalone Space has gone.
// Select from existing registrations before asking the Host to scan any content.
function implicitHomes(graph: AgentMuxSpatialGraph) {
  const projects = new Map(graph.spaces.map(space => [space.spaceId, projectDescription(graph, space)]))
  const bound = new Set(graph.bindings.filter(binding => projects.get(binding.spaceId)).map(binding => binding.zoneId))
  const candidates = new Set<string>()
  const homes = groupByKey(graph.zones, zone => {
    if (zone.projectTopic) return zone.projectTopic.topicId
    const origin = graph.resources['zone:' + zone.zoneId]
    if (!origin || typeof origin !== 'object' || Array.isArray(origin) || typeof origin.topicId !== 'string') return
    if (bound.has(zone.zoneId) && origin.contentKind === 'topic' && typeof origin.spaceId === 'string' &&
        !projects.has(origin.spaceId) && !Object.hasOwn(origin, 'ownerSpaceId')) candidates.add(origin.topicId)
    return origin.topicId
  })
  // A second Zone with the same ID must remain visible to the ambiguity check.
  for (const id of homes.keys()) if (!candidates.has(id)) homes.delete(id)
  return { homes, projects }
}

type OwnerUpgrade = { inbox?: InboxUpgrade; upgraded: string[]; pending: string[]; issues: { topicId: string; message: string }[]; backupPath?: string }

function confirmImplicitOwners(workspace: WorkspaceRecord, { homes, projects }: ReturnType<typeof implicitHomes>,
  topics: ScratchTopicSnapshot[], categories: TopicCategory[], membership: ReturnType<typeof membershipReader>) {
  const confirmed: TopicMigrationPreview['topics'] = [], unavailable: (TopicUnavailable & { source: string })[] = []
  if (!homes.size) return { confirmed, unavailable }
  const contents = groupByKey(topics, topic => topic.id)
  const descriptions = groupByKey(categories, category => category.spaceId)
  for (const [topicId, originals] of homes) {
    try {
      const matches = contents.get(topicId), topic = matches?.[0], zone = originals[0]!
      if (!topic || matches.length !== 1 || originals.length !== 1 || topic.readError || topic.kind !== 'topic' || topic.moteArchive)
        error('The original ordinary Topic is unavailable or ambiguous. Its existing ownership is retained.', 'TOPIC_CONTENT_UNAVAILABLE')
      const { ownerSpaceId, zoneId } = membership(topic)
      if (zone.zoneId !== zoneId || zone.kind !== 'home' || zone.workspaceId !== workspace.id || zone.hostId !== workspace.hostId ||
          !zone.directoryPath || zone.directoryPath !== scratchTopicPhysicalPath(workspace, topic) && !topic.confirmedDirectoryPaths?.includes(zone.directoryPath))
        error('The Topic directory does not confirm this original Home. Inspect its original location.', 'TOPIC_IDENTITY_UNCONFIRMED')
      if (!ownerSpaceId) error('The original Topic owner is unconfirmed. Check the Project bindings.', 'PROJECT_TOPIC_OWNER_UNKNOWN')
      const project = projects.get(ownerSpaceId), records = descriptions.get(ownerSpaceId), category = records?.[0]
      if (!project || !category || records.length !== 1 || category.readError || category.hostId !== workspace.hostId ||
          category.categoryId !== project.categoryId || category.directoryPath !== project.directoryPath)
        error('The original Project description is unconfirmed. Restore its original directory.', 'TOPIC_CATEGORY_UNAVAILABLE')
      confirmed.push({ topicId, zoneId, sourceSpaceId: topicContentSpaceId(workspace, topic), categorySpaceId: ownerSpaceId })
    } catch (cause) {
      if (!(cause instanceof AgentMuxError)) throw cause
      unavailable.push({ code: cause.code, source: topicId, message: cause.message,
        recovery: 'Inspect the original Topic and its Project bindings. All existing work remains in place.' })
    }
  }
  return { confirmed, unavailable }
}

function retainOwner(graph: AgentMuxSpatialGraph, item: TopicMigrationPreview['topics'][number]) {
  const key = 'zone:' + item.zoneId
  graph.resources[key] = { ...graph.resources[key] as object, ownerSpaceId: item.categorySpaceId }
}

/** Host adapter over the existing Core spatial owner, shared by GUI and public CUI. */
export class TopicSpatialOwner implements TopicSpatialPort {
  constructor(private readonly ports: Ports) {}
  async inspect(topic: TopicSpatialIdentity) {
    return (await this.readInspection([topic]))(topic)
  }

  async readInspection(topics: readonly TopicSpatialIdentity[], workspace = this.ports.workspace()) {
    return this.inspection(await this.ports.state.read(), topics, workspace)
  }

  private inspection(state: AgentMuxSpatialState | null, topics: readonly TopicSpatialIdentity[], workspace: WorkspaceRecord) {
    const graph = state?.graph
    const catalog = graph && projectCatalog(graph)
    const managed = new Map(catalog?.topics.filter(topic => topic.source === 'managed').map(topic => [topic.zoneId, topic]))
    const projects = new Map(catalog?.projects.map(project => [project.spaceId, project]))
    const requested = new Set(topics.map(topic => topic.id))
    const zoneIds = new Set(topics.map(topic => topicContentZoneId(workspace, topic)))
    const zones = groupByKey(graph?.zones ?? [], zone => {
      const origin = graph?.resources['zone:' + zone.zoneId]
      if (!graph || zone.workspaceId !== workspace.id || !origin || typeof origin !== 'object' || Array.isArray(origin)) return null
      // An original Desktop Home may carry its ID only on the matching Topic Space.
      let topicId = origin.topicId
      if (topicId === undefined && origin.contentKind === 'topic' && zone.hostId === workspace.hostId) {
        topicId = managed.get(zone.zoneId)?.topicId
      }
      if (typeof topicId !== 'string' || !requested.has(topicId)) return null
      zoneIds.add(zone.zoneId)
      return topicId
    })
    const motes = new Map(graph?.spaces.filter(space => space.kind === 'mote' && space.hostId === workspace.hostId && space.topicId && requested.has(space.topicId))
      .map(space => [space.spaceId, space]))
    const bindings = groupByKey(graph?.bindings ?? [], binding => zoneIds.has(binding.zoneId) ? binding.zoneId : null)
    const tabs = groupByKey(graph?.tabs ?? [], tab => tab.zoneId && zoneIds.has(tab.zoneId) ? tab.zoneId : null)
    return (topic: TopicSpatialIdentity): TopicSpatialInspection => {
      const original = zones.get(topic.id) ?? []
      if (topic.readError && original.length !== 1) error('The original Topic identity is currently unconfirmed. Its workface and content are retained.', 'TOPIC_IDENTITY_UNCONFIRMED')
      const zoneId = topic.readError ? original[0]!.zoneId : topicContentZoneId(workspace, topic)
      const origin = graph?.resources['zone:' + zoneId]
      const contentId = topic.readError && origin && typeof origin === 'object' && !Array.isArray(origin) && typeof origin.spaceId === 'string'
        ? origin.spaceId : topicContentSpaceId(workspace, topic)
      const members = bindings.get(zoneId) ?? []
      const moteBinding = motes.get(contentId)?.topicId === topic.id && members.some(binding => binding.spaceId === contentId)
      const zone = original.find(candidate => candidate.zoneId === zoneId)
      const physicalPath = scratchTopicPhysicalPath(workspace, topic)
      const resourceConfirmed = Boolean(zone && zone.kind === 'home' && (zone.hostId === null || zone.hostId === workspace.hostId) &&
        (zone.directoryPath === physicalPath || (zone.directoryPath && topic.confirmedDirectoryPaths?.includes(zone.directoryPath))) &&
        origin && typeof origin === 'object' && !Array.isArray(origin) && origin.spaceId === contentId)
      const registration = managed.get(zoneId)
      const projectSpaceIds = members.filter(binding => projects.has(binding.spaceId)).map(binding => binding.spaceId)
      const categorySpaceIds = projectSpaceIds.filter(id => projects.get(id)?.categoryId)
      // A Mote can also have a Project display. Only a verified original Topic or its
      // retained owner establishes provenance here. Legacy promotions have their own receipt.
      const retainedTopic = registration?.topicId === topic.id && registration.spaceIds.length > 0 ||
        Boolean(zone?.hostId === workspace.hostId && origin && typeof origin === 'object' && !Array.isArray(origin) &&
          origin.spaceId === contentId && origin.workspaceId === workspace.id && origin.topicId === topic.id &&
          typeof origin.ownerSpaceId === 'string' && projectSpaceIds.includes(origin.ownerSpaceId) &&
          projects.get(origin.ownerSpaceId)?.hostId === workspace.hostId)
      return { zoneId, resourceConfirmed, retainedTopic, ...(moteBinding ? { moteSpaceId: contentId } : {}),
        ownerSpaceId: registration?.topicId === topic.id ? registration.ownerSpaceId : null,
        projectSpaceIds, categorySpaceIds,
        chatIds: (tabs.get(zoneId) ?? []).map(tab => tab.tabId), spatialRevision: state?.revision ?? 0,
        ...(origin && typeof origin === 'object' && !Array.isArray(origin) && (origin.contentKind === 'topic' || origin.contentKind === 'mote') &&
          (origin.topicId === topic.id || origin.topicId === undefined && resourceConfirmed && registration?.topicId === topic.id) &&
          origin.workspaceId === workspace.id && zone
          ? { contentKind: origin.contentKind, contentIdentity: contentId } : {}) }
    }
  }
  /** Register a personality on the same content and Zone; every workface and execution stays intact. */
  async promoteTopic(topic: ScratchTopicSnapshot, source: { zoneId: string; contentIdentity: string }): Promise<TopicSpatialInspection> {
    const workspace = this.ports.workspace(), state = await this.ports.state.read()
    const zoneId = topicContentZoneId(workspace, topic), spaceId = topicContentSpaceId(workspace, topic)
    if (zoneId !== source.zoneId || spaceId !== source.contentIdentity)
      error('The original promotion identity changed. Inspect this operation; original work is retained.', 'TOPIC_PROMOTION_IDENTITY_CONFLICT')
    const graph = structuredClone(state?.graph ?? emptyGraph()), zone = graph.zones.find(item => item.zoneId === zoneId)
    const origin = graph.resources['zone:' + zoneId]
    if (!zone || zone.workspaceId !== workspace.id || zone.hostId !== workspace.hostId || !origin || typeof origin !== 'object' || Array.isArray(origin) ||
      origin.topicId !== topic.id || origin.workspaceId !== workspace.id || (origin.contentKind !== 'topic' && origin.contentKind !== 'mote'))
      error('The original Topic Zone is unconfirmed. Inspect the same operation after restoring its spatial owner; all work is retained.', 'TOPIC_IDENTITY_UNCONFIRMED')
    const existing = graph.spaces.find(item => item.spaceId === spaceId)
    if (existing && (existing.topicId !== topic.id || existing.hostId !== workspace.hostId || (existing.kind !== 'topic' && existing.kind !== 'mote')))
      error('The original Mote Space conflicts with another object. No workface was changed.', 'TOPIC_PROMOTION_IDENTITY_CONFLICT')
    const mote = { spaceId, kind: 'mote' as const, topicId: topic.id, name: topic.title, hostId: workspace.hostId,
      directoryPath: scratchTopicPhysicalPath(workspace, topic), projectId: null }
    if (existing) Object.assign(existing, mote)
    else graph.spaces.push(mote)
    if (!graph.bindings.some(binding => binding.spaceId === spaceId && binding.zoneId === zoneId)) graph.bindings.push({ spaceId, zoneId })
    zone.directoryPath = mote.directoryPath
    graph.resources['zone:' + zoneId] = resource({ ...origin, spaceId, contentKind: 'mote' })
    if (JSON.stringify(graph) !== JSON.stringify(state?.graph)) await this.ports.state.commit({ expectedRevision: state?.revision ?? 0, graph })
    return this.inspect(topic)
  }
  private async confirmedProject(graph: AgentMuxSpatialGraph, workspace: WorkspaceRecord, spaceId: string): Promise<TopicProject> {
    const project = projectSpace(graph, graph.spaces.find(item => item.spaceId === spaceId))
    if (!project || project.hostId !== workspace.hostId)
      error('Choose a confirmed Project on the original Topic Host. Refresh the project list and retry with its exact Space.', 'PROJECT_TOPIC_TARGET_CHANGED')
    if (project.categoryId !== INBOX_CATEGORY_ID) return { spaceId, hostId: project.hostId }
    const original = (await this.ports.categories()).find(item => item.categoryId === INBOX_CATEGORY_ID && item.spaceId === spaceId)
    if (!original || original.readError)
      error('Restore the original Inbox description before creating work.', 'TOPIC_CATEGORY_UNAVAILABLE')
    confirmInboxDescription(graph, original)
    return original
  }
  async assertNewTopicId(topicId: string, spaceId?: string, original?: ScratchTopicSnapshot): Promise<void> {
    const graph = (await this.ports.state.read())?.graph ?? emptyGraph()
    const workspace = this.ports.workspace()
    assertManagedTopicId(projectCatalog(graph).topics.filter(topic => topic.topicId === topicId), topicId, reservedContent(graph, workspace)(topicId, original))
    if (spaceId !== undefined) await this.confirmedProject(graph, workspace, spaceId)
  }
  async assertInboxCreation(category: TopicCategory): Promise<void> {
    const current = await this.ports.state.read()
    if (current) confirmInboxDescription(current.graph, category, true)
  }
  async ensureCategory(category: TopicCategory, intent?: 'rename'): Promise<void> {
    const register = async (state: AgentMuxSpatialState | null) => {
      const original = state?.graph ?? emptyGraph()
      if (intent !== 'rename') confirmInboxDescription(original, category)
      const graph = { ...original, spaces: [...original.spaces], resources: { ...original.resources } }
      if (registerProjectDescription(graph, category))
        await this.ports.state.commit({ expectedRevision: state?.revision ?? 0, graph })
    }
    const current = await this.ports.state.read()
    try { await register(current) }
    catch (cause) {
      if (!(cause instanceof AgentMuxError) || cause.code !== 'SPATIAL_STATE_CONFLICT') throw cause
      // A layout checkpoint can win between saving category.md and registering it.
      // Replay only the same description, never another rename or a stale graph.
      const latest = await this.ports.state.read()
      const target = (state: AgentMuxSpatialState | null) => [
        state?.graph.spaces.find(space => space.spaceId === category.spaceId),
        state?.graph.resources['space:' + category.spaceId]
      ]
      if (!latest || !isDeepStrictEqual(target(current), target(latest))) throw cause
      const disk = (await this.ports.categories()).find(entry => entry.categoryId === category.categoryId)
      if (disk?.spaceId !== category.spaceId || disk.readError || disk.revision !== category.revision || disk.title !== category.title)
        throw cause
      await register(latest)
    }
  }
  private async destination(graph: AgentMuxSpatialGraph, workspace: WorkspaceRecord,
    topic: ScratchTopicSnapshot, requested: TopicDestination) {
    if (typeof requested === 'object') {
      const project = await this.confirmedProject(graph, workspace, requested.spaceId)
      // New records have a durable owner. Only older classifications may need Host discovery.
      const zoneId = topicContentZoneId(workspace, topic)
      const legacy = !hasExplicitOwner(graph, zoneId) && graph.bindings.some(binding => binding.zoneId === zoneId)
      return { project, categories: legacy ? await this.ports.categories() : [] }
    }
    const categories = await this.ports.categories()
    const project = categories.find(category => category.categoryId === requested)
    if (!project || project.readError) error('The exact Topic Category is unavailable. Original content is retained.', 'TOPIC_CATEGORY_UNAVAILABLE')
    return { project, categories }
  }
  async ensureTopic(topic: ScratchTopicSnapshot, requested?: TopicDestination): Promise<TopicSpatialInspection> {
    if (!isKnowledgeTopic(topic)) error('This exact content belongs to a Mote. Choose an ordinary Topic.', 'TOPIC_TARGET_IS_MOTE')
    const current = await this.ports.state.read(), graph = structuredClone(current?.graph ?? emptyGraph())
    const workspace = this.ports.workspace()
    const { project, categories } = requested === undefined
      ? { project: await this.ports.ensureDefaultCategory(), categories: [] }
      : await this.destination(graph, workspace, topic, requested)
    const membership = membershipReader(graph, workspace, categories)(topic)
    // A concurrent creation may already have confirmed a different project.
    if (membership.ownerSpaceId && membership.ownerSpaceId !== project.spaceId) return this.inspect(topic)
    registerKnowledgeTopic(graph, workspace, topic, project, membership)
    if (JSON.stringify(graph) !== JSON.stringify(current?.graph)) await this.ports.state.commit({ expectedRevision: current?.revision ?? 0, graph })
    return this.inspect(topic)
  }
  async moveTopic(topicId: string, requested: TopicDestination, expectedRevision: number) {
    const [topics, state] = await Promise.all([this.ports.topics(), this.ports.state.read()])
    if ((state?.revision ?? 0) !== expectedRevision) error('Topic membership changed. Inspect the exact Topic and retry with its current revision.', 'SPATIAL_STATE_CONFLICT')
    const topic = topics.find(topic => topic.id === topicId)
    if (!topic || !isKnowledgeTopic(topic)) error('An exact ordinary Topic is required; the existing object is retained.', 'TOPIC_TARGET_UNKNOWN')
    if (topic.readError) error('Topic content is unavailable. Its original membership is retained.', 'TOPIC_CONTENT_UNAVAILABLE')
    const workspace = this.ports.workspace(), graph = structuredClone(state?.graph ?? emptyGraph())
    const { project, categories } = await this.destination(graph, workspace, topic, requested)
    const membership = membershipReader(graph, workspace, categories)(topic, 'move')
    registerKnowledgeTopic(graph, workspace, topic, project, membership)
    const next = await this.ports.state.commit({ expectedRevision, graph })
    return { ...this.inspection(next, [topic], workspace)(topic), previousCategorySpaceIds: membership.previousCategorySpaceIds }
  }
  private defaultDescriptor(): TopicCategory {
    const workspace = this.ports.workspace(), directoryPath = join(scratchTopicStorageRoots(workspace.path).topics, 'category--' + INBOX_CATEGORY_ID)
    return { categoryId: INBOX_CATEGORY_ID, title: INBOX_TITLE, hostId: workspace.hostId,
      spaceId: directoryIdentity(workspace.hostId, directoryPath), directoryPath, revision: null }
  }
  private async backup(state: AgentMuxSpatialState) {
    const backupPath = join(dirname(this.ports.state.path), 'backups', `topic-hierarchy-${state.revision}-${mintObjectId()}.json`)
    await mkdir(dirname(backupPath), { recursive: true, mode: 0o700 })
    const directory = await lstat(dirname(backupPath))
    if (!directory.isDirectory() || directory.isSymbolicLink()) error('The backup directory is not a confirmed regular directory. Original graph is retained.', 'TOPIC_BACKUP_UNCONFIRMED')
    await durableWriteFile(backupPath, JSON.stringify(state) + '\n', { requireDirectorySync: true })
    return backupPath
  }
  async upgradeInboxWorkfaces(read: () => Promise<ReadonlySet<string>>) {
    const plan = () => this.upgradeImplicitOwners(true, undefined, { read, workfacesOnly: true })
    try { return await plan() }
    catch (cause) {
      // Startup maintenance can win the title update. Recompute from both owners once.
      if (!(cause instanceof AgentMuxError) || !['SPATIAL_STATE_CONFLICT', 'TOPIC_CONTENT_CONFLICT'].includes(cause.code)) throw cause
      return await plan()
    }
  }
  async upgradeImplicitOwners(execute: boolean, expectedRevision?: number,
    survey?: { read(): Promise<ReadonlySet<string>>; workfacesOnly?: boolean },
    preview?: AgentMuxSpatialState | null): Promise<OwnerUpgrade> {
    const state = execute || preview === undefined ? await this.ports.state.read() : preview
    if (expectedRevision !== undefined && (state?.revision ?? 0) !== expectedRevision)
      error('Spatial state changed after preview. Inspect the original Topic owners again.', 'SPATIAL_STATE_CONFLICT')
    const result: OwnerUpgrade = { upgraded: [], pending: [], issues: [] }
    if (!state) return result
    const implicit = survey?.workfacesOnly ? undefined : implicitHomes(state.graph)
    const workspace = this.ports.workspace()
    let inbox: Awaited<ReturnType<typeof prepareInbox>>
    if (this.ports.inbox) {
      const descriptor = this.defaultDescriptor()
      try {
        inbox = await prepareInbox(state.graph, workspace, descriptor, this.ports.inbox, await survey?.read())
        if (survey?.workfacesOnly && !inbox?.receipt.zoneIds.length) return result
      } catch (cause) {
        result.issues.push({ topicId: descriptor.categoryId, message: cause instanceof Error ? cause.message : String(cause) })
      }
    }
    if (!implicit?.homes.size && !inbox) return result
    const inspect = async () => {
      if (!implicit?.homes.size) return []
      const [topics, categories] = await Promise.all([this.ports.topics(), this.ports.categories()])
      const { confirmed, unavailable } = confirmImplicitOwners(workspace, implicit, topics, categories,
        membershipReader(state.graph, workspace, categories))
      for (const issue of unavailable) {
        result.issues.push({ topicId: issue.source, message: issue.message })
        implicit.homes.delete(issue.source)
      }
      return confirmed
    }
    const planned = await inspect()
    if (!execute || (!planned.length && !inbox)) return { ...result, pending: planned.map(item => item.topicId),
      ...(inbox ? { inbox: inbox.receipt } : {}) }
    const backupPath = await this.backup(state)
    // A Topic can become a Mote on disk before its spatial registration changes.
    const confirmed = await inspect()
    if (!confirmed.length && !inbox) return result
    const confirmCollection = async () => {
      if (!inbox?.receipt.zoneIds.length || !survey) return
      const collected = await survey.read()
      if (inbox.receipt.zoneIds.some(id => collected.has(id)))
        error('Survey membership changed. Refresh the original workfaces before retrying.', 'SPATIAL_STATE_CONFLICT')
    }
    const graph = inbox ? await inbox.apply(async () => {
      if ((await this.ports.state.read())?.revision !== state.revision)
        error('Spatial state changed. Review the original Inbox before retrying.', 'SPATIAL_STATE_CONFLICT')
      await confirmCollection()
    }) : structuredClone(state.graph)
    await confirmCollection()
    for (const item of confirmed) retainOwner(graph, item)
    await this.ports.state.commit({ expectedRevision: state.revision, graph })
    return { ...result, upgraded: confirmed.map(item => item.topicId), backupPath,
      ...(inbox ? { inbox: { ...inbox.receipt, status: 'updated' } } : {}) }
  }
  async migratePreview(): Promise<TopicMigrationPreview> {
    const [state, topics, categories] = await Promise.all([this.ports.state.read(), this.ports.topics(), this.ports.categories()])
    const category = categories.find(category => category.categoryId === INBOX_CATEGORY_ID) ?? this.defaultDescriptor()
    const graph = state?.graph ?? emptyGraph(), workspace = this.ports.workspace()
    const membership = membershipReader(graph, workspace, categories)
    const standalone = new Set(graph.spaces.filter(space => space.kind === 'topic').map(space => space.spaceId))
    const available = new Set(categories.filter(item => !item.readError).map(item => item.spaceId))
    const implicit = implicitHomes(graph)
    const { confirmed, unavailable } = confirmImplicitOwners(workspace, implicit, topics, categories, membership)
    const migrating = topics.filter(topic => !implicit.homes.has(topic.id) && isKnowledgeTopic(topic)).flatMap(topic => {
      if (topic.readError) { unavailable.push({ code: 'TOPIC_CONTENT_UNAVAILABLE', message: topic.readError, recovery: 'Restore this original content before converting it. Its identity and workface are retained.', source: topic.id }); return [] }
      const sourceSpaceId = topicContentSpaceId(workspace, topic)
      try {
        const { ownerSpaceId, zoneId, previousCategorySpaceIds } = membership(topic)
        if (ownerSpaceId && previousCategorySpaceIds.includes(ownerSpaceId) && !available.has(ownerSpaceId))
          unavailable.push({ code: 'TOPIC_CATEGORY_UNAVAILABLE', source: ownerSpaceId, message: 'The original Category description is currently unavailable.',
            recovery: 'Restore the original Category. Its confirmed membership and all Topic work remain available.' })
        if (ownerSpaceId && !standalone.has(sourceSpaceId)) return []
        return [{ topicId: topic.id, sourceSpaceId, zoneId, categorySpaceId: ownerSpaceId ?? category.spaceId }]
      } catch (cause) {
        if (!(cause instanceof AgentMuxError)) throw cause
        unavailable.push({ code: cause.code, source: topic.id, message: cause.message,
          recovery: 'Inspect the original Topic and its Project bindings. All existing work remains in place.' })
        return []
      }
    })
    if (category.readError && migrating.some(item => item.categorySpaceId === category.spaceId)) unavailable.push({ code: 'TOPIC_CATEGORY_UNAVAILABLE', message: category.readError,
      recovery: 'Restore the Category description; all original Topic contents remain in place.', source: category.categoryId })
    migrating.push(...confirmed)
    return { spatialRevision: state?.revision ?? 0, topics: migrating, category,
      required: migrating.length > 0, unavailable }
  }
  async migrateApply(expectedRevision: number): Promise<TopicMigrationReceipt> {
    const preview = await this.migratePreview()
    if (preview.spatialRevision !== expectedRevision) error('Spatial state changed after preview. Read the new revision; the original graph is retained.', 'SPATIAL_STATE_CONFLICT')
    if (preview.unavailable.length) error('Some Topic content is unconfirmed. Restore the reported objects before applying this migration.', 'TOPIC_MIGRATION_UNCONFIRMED')
    if (!preview.required) return { spatialRevision: expectedRevision, backupPath: null, migratedTopicIds: [], diskDurability: 'confirmed' }
    const fallback = !preview.category.revision && preview.topics.some(item => item.categorySpaceId === preview.category.spaceId)
      ? await this.ports.ensureDefaultCategory() : undefined
    const [state, topics, categories] = await Promise.all([this.ports.state.read(), this.ports.topics(), this.ports.categories()])
    if ((state?.revision ?? 0) !== expectedRevision) error('Spatial state changed. Any prepared content is retained for exact readback; preview again.', 'SPATIAL_STATE_CONFLICT')
    const graph = structuredClone(state?.graph ?? emptyGraph())
    const workspace = this.ports.workspace(), membership = membershipReader(graph, workspace, categories)
    const implicit = implicitHomes(graph)
    const { confirmed } = confirmImplicitOwners(workspace, implicit, topics, categories, membership)
    const owners = new Map(confirmed.map(item => [item.zoneId, item]))
    for (const item of preview.topics) {
      if (implicit.homes.has(item.topicId)) {
        const owner = owners.get(item.zoneId)
        if (owner?.topicId !== item.topicId || owner.categorySpaceId !== item.categorySpaceId)
          error('The original Topic or Project changed. Preview its ownership again.', 'TOPIC_MIGRATION_UNCONFIRMED')
        retainOwner(graph, owner)
        continue
      }
      const topic = topics.find(topic => topic.id === item.topicId)
      if (!topic || topic.readError || !isKnowledgeTopic(topic) || topicContentSpaceId(workspace, topic) !== item.sourceSpaceId)
        error('Topic discovery changed after preview. Original graph is retained; preview again.', 'TOPIC_MIGRATION_UNCONFIRMED')
      const original = membership(topic)
      const { ownerSpaceId, previousCategorySpaceIds } = original
      // The user may already have assigned this legacy Home to a directory Project.
      const destination = ownerSpaceId && !previousCategorySpaceIds.includes(ownerSpaceId)
        ? await this.confirmedProject(graph, workspace, ownerSpaceId)
        : categories.find(category => category.spaceId === item.categorySpaceId) ?? fallback
      if (!destination || destination.spaceId !== item.categorySpaceId || 'readError' in destination && destination.readError)
        error('Project discovery changed after preview. Original graph is retained; preview again.', 'TOPIC_MIGRATION_UNCONFIRMED')
      registerKnowledgeTopic(graph, workspace, topic, destination, original)
    }
    retireTopicSpaces(graph, preview.topics)
    const backupPath = state ? await this.backup(state) : null
    const next = await this.ports.state.commit({ expectedRevision, graph, allowEntityRemoval: true })
    return { spatialRevision: next.revision, backupPath, migratedTopicIds: preview.topics.map(topic => topic.topicId), diskDurability: 'confirmed' }
  }
}
