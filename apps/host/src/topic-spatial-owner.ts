import { mintObjectId } from '@agentmux/core/object-id'
import { join, dirname } from 'node:path'

import { mkdir, lstat } from 'node:fs/promises'
import { AgentMuxError, durableWriteFile } from '@agentmux/core'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import { planProjectTopicOwnership, projectCatalog, projectSpace, registerProjectDescription, type AgentMuxSpatialGraph, type AgentMuxSpatialState, type SpatialJson } from '@agentmux/core/spatial-graph'
import type { TopicCategory, TopicMigrationPreview, TopicMigrationReceipt, TopicUnavailable } from '@agentmux/core/control'
import type { WorkspaceRecord } from './content-types.js'
import type { ScratchTopicSnapshot } from './mote-topic-model.js'
import { scratchTopicPhysicalPath, scratchTopicStorageRoots } from './mote-topic-model.js'
import type { TopicDestination, TopicSpatialPort, TopicSpatialInspection, TopicSpatialIdentity } from './topic-knowledge.js'
import { directoryIdentity } from './mote-model.js'
import { isKnowledgeTopic, topicContentSpaceId, topicContentZoneId,
  UNCLASSIFIED_TOPIC_CATEGORY_ID } from './topic-categories.js'

const resource = (value: unknown): SpatialJson => JSON.parse(JSON.stringify(value)) as SpatialJson
const emptyGraph = (): AgentMuxSpatialGraph => ({ spaces: [], zones: [], bindings: [], tabs: [], regions: [], layouts: {}, tabLayouts: {}, resources: {} })
function error(message: string, code: string): never { throw new AgentMuxError(message, code) }

/** A known directory Topic owns its product ID across the graph, even if archived or unbound. */
function assertManagedTopicId(graph: AgentMuxSpatialGraph | undefined, topicId: string, originalZoneId?: string): void {
  if (!graph?.zones.some(zone => zone.projectTopic?.topicId === topicId)) return
  const matches = projectCatalog(graph).topics.filter(topic => topic.topicId === topicId)
  // A previous version could already have registered both. Keep the original managed Zone usable.
  if (matches.some(topic => topic.source === 'managed' && topic.zoneId === originalZoneId)) return
  if (matches.some(topic => topic.source === 'directory'))
    error('A directory Topic already holds this ID. Inspect the original Project or choose a fresh ID for a new Topic. Existing files and workfaces are kept.', 'SPACE_TARGET_CHANGED')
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

function confirmedProject(graph: AgentMuxSpatialGraph | undefined, workspace: WorkspaceRecord, spaceId: string) {
  const project = graph && projectSpace(graph, graph.spaces.find(item => item.spaceId === spaceId))
  if (!project || project.hostId !== workspace.hostId)
    error('Choose a confirmed Project on the original Topic Host. Refresh the project list and retry with its exact Space.', 'PROJECT_TOPIC_TARGET_CHANGED')
  return { spaceId: project.spaceId, hostId: project.hostId }
}

function hasExplicitOwner(graph: AgentMuxSpatialGraph, zoneId: string): boolean {
  const origin = graph.resources['zone:' + zoneId]
  return !!origin && typeof origin === 'object' && !Array.isArray(origin) && Object.hasOwn(origin, 'ownerSpaceId')
}

/** Legacy discoveries can make an old classification ambiguous, never confirm an owner. */
function membershipReader(graph: AgentMuxSpatialGraph, workspace: WorkspaceRecord, categories: TopicCategory[]) {
  const spaces = new Map(graph.spaces.map(space => [space.spaceId, space]))
  const catalog = projectCatalog(graph)
  const managed = new Map(catalog.topics.filter(topic => topic.source === 'managed').map(topic => [topic.zoneId, topic]))
  const hosts = new Map([...categories, ...catalog.projects.filter(project => project.categoryId)].map(item => [item.spaceId, item.hostId]))
  const bindings = groupByKey(graph.bindings, binding => hosts.has(binding.spaceId) ? binding.zoneId : null)
  return (topic: ScratchTopicSnapshot) => {
    const zoneId = topicContentZoneId(workspace, topic), contentId = topicContentSpaceId(workspace, topic)
    assertKnowledgeTopicIdentity(graph.resources['zone:' + zoneId], spaces.get(contentId), contentId, workspace, topic)
    const previousCategorySpaceIds = (bindings.get(zoneId) ?? []).map(binding => binding.spaceId)
    const local = previousCategorySpaceIds.filter(id => hosts.get(id) === workspace.hostId)
    const explicit = hasExplicitOwner(graph, zoneId)
    if (!explicit && !local.length) return { zoneId, previousCategorySpaceIds, ownerSpaceId: null }
    const current = managed.get(zoneId)
    if (current?.topicId !== topic.id || !current.ownerSpaceId || current.hostId !== workspace.hostId ||
        !explicit && (local.length !== 1 || current.ownerSpaceId !== local[0]))
      error('The original Topic owner is unconfirmed. Inspect its project bindings and retry with one confirmed owner. All bindings and workfaces are kept.', 'PROJECT_TOPIC_OWNER_UNKNOWN')
    return { zoneId, previousCategorySpaceIds, ownerSpaceId: current.ownerSpaceId }
  }
}

/** One explicit topology conversion. No file, layout, Region, execution or content identity is moved. */
export function registerKnowledgeTopic(graph: AgentMuxSpatialGraph, workspace: WorkspaceRecord,
  topic: ScratchTopicSnapshot, project: TopicProject, ownerSpaceId = membershipReader(graph, workspace, [])(topic).ownerSpaceId): void {
  const contentId = topicContentSpaceId(workspace, topic), zoneId = topicContentZoneId(workspace, topic)
  // Files and spatial registration are separate transactions. Recheck the graph used for CAS.
  assertManagedTopicId(graph, topic.id, zoneId)
  if (project.hostId !== workspace.hostId)
    error('Choose a project on the original Topic Host. Existing bindings are kept.', 'TOPIC_CATEGORY_UNAVAILABLE')
  if ('categoryId' in project) registerProjectDescription(graph, project)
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
  async assertNewTopicId(topicId: string, spaceId?: string): Promise<void> {
    const graph = (await this.ports.state.read())?.graph
    assertManagedTopicId(graph, topicId)
    if (spaceId !== undefined) confirmedProject(graph, this.ports.workspace(), spaceId)
  }
  async ensureCategory(category: TopicCategory): Promise<void> {
    const current = await this.ports.state.read(), graph = structuredClone(current?.graph ?? emptyGraph())
    registerProjectDescription(graph, category)
    if (JSON.stringify(graph) !== JSON.stringify(current?.graph)) await this.ports.state.commit({ expectedRevision: current?.revision ?? 0, graph })
  }
  private async destination(graph: AgentMuxSpatialGraph, workspace: WorkspaceRecord,
    topic: ScratchTopicSnapshot, requested: TopicDestination) {
    if (typeof requested === 'object') {
      const project = confirmedProject(graph, workspace, requested.spaceId)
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
    const { ownerSpaceId } = membershipReader(graph, workspace, categories)(topic)
    // A concurrent creation may already have confirmed a different project.
    if (ownerSpaceId && ownerSpaceId !== project.spaceId) return this.inspect(topic)
    registerKnowledgeTopic(graph, workspace, topic, project, ownerSpaceId)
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
    const { previousCategorySpaceIds, ownerSpaceId } = membershipReader(graph, workspace, categories)(topic)
    registerKnowledgeTopic(graph, workspace, topic, project, ownerSpaceId)
    const next = await this.ports.state.commit({ expectedRevision, graph })
    return { ...this.inspection(next, [topic], workspace)(topic), previousCategorySpaceIds }
  }
  private defaultDescriptor(): TopicCategory {
    const workspace = this.ports.workspace(), directoryPath = join(scratchTopicStorageRoots(workspace.path).topics, 'category--' + UNCLASSIFIED_TOPIC_CATEGORY_ID)
    return { categoryId: UNCLASSIFIED_TOPIC_CATEGORY_ID, title: '未分类', hostId: workspace.hostId,
      spaceId: directoryIdentity(workspace.hostId, directoryPath), directoryPath, revision: null }
  }
  async migratePreview(): Promise<TopicMigrationPreview> {
    const [state, topics, categories] = await Promise.all([this.ports.state.read(), this.ports.topics(), this.ports.categories()])
    const category = categories.find(category => category.categoryId === UNCLASSIFIED_TOPIC_CATEGORY_ID) ?? this.defaultDescriptor()
    const graph = state?.graph ?? emptyGraph(), workspace = this.ports.workspace()
    const membership = membershipReader(graph, workspace, categories)
    const standalone = new Set(graph.spaces.filter(space => space.kind === 'topic').map(space => space.spaceId))
    const available = new Set(categories.filter(item => !item.readError).map(item => item.spaceId))
    const unavailable: TopicUnavailable[] = []
    const migrating = topics.filter(isKnowledgeTopic).flatMap(topic => {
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
    return { spatialRevision: state?.revision ?? 0, topics: migrating, category,
      required: migrating.length > 0, unavailable }
  }
  async migrateApply(expectedRevision: number): Promise<TopicMigrationReceipt> {
    const preview = await this.migratePreview()
    if (preview.spatialRevision !== expectedRevision) error('Spatial state changed after preview. Read the new revision; the original graph is retained.', 'SPATIAL_STATE_CONFLICT')
    if (preview.unavailable.length) error('Some Topic content is unconfirmed. Restore the reported objects before applying this migration.', 'TOPIC_MIGRATION_UNCONFIRMED')
    if (!preview.required) return { spatialRevision: expectedRevision, backupPath: null, migratedTopicIds: [], diskDurability: 'confirmed' }
    const fallback = preview.topics.some(item => item.categorySpaceId === preview.category.spaceId)
      ? await this.ports.ensureDefaultCategory() : undefined
    const [state, topics, categories] = await Promise.all([this.ports.state.read(), this.ports.topics(), this.ports.categories()])
    if ((state?.revision ?? 0) !== expectedRevision) error('Spatial state changed. Any prepared content is retained for exact readback; preview again.', 'SPATIAL_STATE_CONFLICT')
    const graph = structuredClone(state?.graph ?? emptyGraph())
    const workspace = this.ports.workspace(), membership = membershipReader(graph, workspace, categories)
    for (const item of preview.topics) {
      const topic = topics.find(topic => topic.id === item.topicId)
      if (!topic || topic.readError || !isKnowledgeTopic(topic) || topicContentSpaceId(workspace, topic) !== item.sourceSpaceId)
        error('Topic discovery changed after preview. Original graph is retained; preview again.', 'TOPIC_MIGRATION_UNCONFIRMED')
      const { ownerSpaceId, previousCategorySpaceIds } = membership(topic)
      // The user may already have assigned this legacy Home to a directory Project.
      const destination = ownerSpaceId && !previousCategorySpaceIds.includes(ownerSpaceId)
        ? confirmedProject(graph, workspace, ownerSpaceId)
        : categories.find(category => category.spaceId === item.categorySpaceId) ?? fallback
      if (!destination || destination.spaceId !== item.categorySpaceId || 'readError' in destination && destination.readError)
        error('Project discovery changed after preview. Original graph is retained; preview again.', 'TOPIC_MIGRATION_UNCONFIRMED')
      registerKnowledgeTopic(graph, workspace, topic, destination, ownerSpaceId)
    }
    retireTopicSpaces(graph, preview.topics)
    const backupPath = state ? join(dirname(this.ports.state.path), 'backups', `topic-hierarchy-${expectedRevision}-${mintObjectId()}.json`) : null
    if (backupPath) {
      await mkdir(dirname(backupPath), { recursive: true, mode: 0o700 })
      const directory = await lstat(dirname(backupPath))
      if (!directory.isDirectory() || directory.isSymbolicLink()) error('The backup directory is not a confirmed regular directory. Original graph is retained.', 'TOPIC_BACKUP_UNCONFIRMED')
      await durableWriteFile(backupPath, JSON.stringify(state) + '\n', { requireDirectorySync: true })
    }
    const next = await this.ports.state.commit({ expectedRevision, graph, allowEntityRemoval: true })
    return { spatialRevision: next.revision, backupPath, migratedTopicIds: preview.topics.map(topic => topic.topicId), diskDurability: 'confirmed' }
  }
}
