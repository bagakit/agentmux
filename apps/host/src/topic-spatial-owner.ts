import { mintObjectId } from '@agentmux/core/object-id'
import { join, dirname } from 'node:path'

import { mkdir, lstat } from 'node:fs/promises'
import { AgentMuxError, durableWriteFile } from '@agentmux/core'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import { projectCatalog, projectZoneTopic, type AgentMuxSpatialGraph, type AgentMuxSpatialState, type SpatialJson } from '@agentmux/core/spatial-graph'
import type { TopicCategory, TopicMigrationPreview, TopicMigrationReceipt, TopicUnavailable } from '@agentmux/core/control'
import type { WorkspaceRecord } from './content-types.js'
import type { ScratchTopicSnapshot } from './mote-topic-model.js'
import { scratchTopicPhysicalPath, scratchTopicStorageRoots } from './mote-topic-model.js'
import type { TopicSpatialPort, TopicSpatialInspection, TopicSpatialIdentity } from './topic-knowledge.js'
import { directoryIdentity } from './mote-model.js'
import { categoryResource, categorySpaceFact, categoriesFromSpatial, isKnowledgeTopic, topicContentSpaceId, topicContentZoneId,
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
function assertKnowledgeTopicIdentity(graph: AgentMuxSpatialGraph, workspace: WorkspaceRecord, topic: ScratchTopicSnapshot): void {
  const contentId = topicContentSpaceId(workspace, topic)
  const original = graph.resources['zone:' + topicContentZoneId(workspace, topic)]
  if (graph.spaces.some(space => space.spaceId === contentId && space.kind === 'mote') ||
    original && typeof original === 'object' && !Array.isArray(original) && original.contentKind === 'mote')
    error('The original Core identity belongs to a Mote. Its workface and content are retained; inspect its original identity before changing its classification.', 'TOPIC_TARGET_IS_MOTE')
  if (original !== undefined && (!original || typeof original !== 'object' || Array.isArray(original) ||
    original.contentKind !== undefined && original.contentKind !== 'topic' ||
    original.topicId !== undefined && original.topicId !== topic.id ||
    original.workspaceId !== undefined && original.workspaceId !== workspace.id ||
    original.spaceId !== undefined && original.spaceId !== contentId))
    error('The original content identity contradicts this Topic. Inspect its original identity; its workface and content are retained.', 'TOPIC_IDENTITY_UNCONFIRMED')
}

/** Reconcile Host category discovery with the same Core revision before replacing a binding. */
function topicMembership(graph: AgentMuxSpatialGraph, workspace: WorkspaceRecord, topic: ScratchTopicSnapshot,
  destination: TopicCategory, categories: TopicCategory[]) {
  assertKnowledgeTopicIdentity(graph, workspace, topic)
  if (destination.hostId !== workspace.hostId)
    error('Choose a project on the original Topic Host. Existing bindings are kept.', 'TOPIC_CATEGORY_UNAVAILABLE')
  const zoneId = topicContentZoneId(workspace, topic)
  const hosts = new Map([...categoriesFromSpatial(graph), ...categories, destination].map(item => [item.spaceId, item.hostId]))
  const previousCategorySpaceIds = graph.bindings.filter(binding => binding.zoneId === zoneId && hosts.has(binding.spaceId))
    .map(binding => binding.spaceId)
  const local = previousCategorySpaceIds.filter(id => hosts.get(id) === workspace.hostId)
  // A first classification has no owner to replace. Foreign displays never transfer ownership.
  if (!local.length) return { zoneId, previousCategorySpaceIds, ownerSpaceId: null }
  const zone = graph.zones.find(item => item.zoneId === zoneId)
  const current = zone && projectZoneTopic(graph, zone)
  if (local.length !== 1 || current?.source !== 'managed' || current.topicId !== topic.id || current.ownerSpaceId !== local[0])
    error('The original Topic owner is unconfirmed. Inspect its project bindings and retry with one confirmed owner. All bindings and workfaces are kept.', 'PROJECT_TOPIC_OWNER_UNKNOWN')
  return { zoneId, previousCategorySpaceIds, ownerSpaceId: current.ownerSpaceId }
}

export function registerTopicCategory(graph: AgentMuxSpatialGraph, category: TopicCategory): void {
  const fact = categorySpaceFact(category)
  const index = graph.spaces.findIndex(space => space.spaceId === category.spaceId)
  if (index < 0) graph.spaces.push(fact)
  else graph.spaces[index] = fact
  graph.resources['space:' + category.spaceId] = categoryResource(category)
}

/** One explicit topology conversion. No file, layout, Region, execution or content identity is moved. */
export function registerKnowledgeTopic(graph: AgentMuxSpatialGraph, workspace: WorkspaceRecord,
  topic: ScratchTopicSnapshot, category: TopicCategory): void {
  const contentId = topicContentSpaceId(workspace, topic), zoneId = topicContentZoneId(workspace, topic)
  // Files and spatial registration are separate transactions. Recheck the graph used for CAS.
  assertManagedTopicId(graph, topic.id, zoneId)
  registerTopicCategory(graph, category)
  const existing = graph.zones.find(zone => zone.zoneId === zoneId)
  if (existing && (existing.workspaceId !== workspace.id || existing.hostId !== null && existing.hostId !== workspace.hostId))
    error('The original Topic Zone contradicts its resource. Its workface is retained; inspect the exact Zone.', 'TOPIC_ZONE_CONTEXT_CONFLICT')
  if (!existing) graph.zones.push({ zoneId, workspaceId: workspace.id, kind: 'home', hostId: workspace.hostId,
    directoryPath: scratchTopicPhysicalPath(workspace, topic), branch: null })
  // Every old Space relation is retained in the Category, including legal foreign Zones.
  graph.bindings = graph.bindings.map(binding => binding.spaceId === contentId ? { ...binding, spaceId: category.spaceId } : binding)
  if (!graph.bindings.some(binding => binding.zoneId === zoneId && binding.spaceId === category.spaceId))
    graph.bindings.push({ zoneId, spaceId: category.spaceId })
  graph.bindings = [...new Map(graph.bindings.map(binding => [JSON.stringify(binding), binding])).values()]
  graph.spaces = graph.spaces.filter(space => space.spaceId !== contentId)
  const original = graph.resources['zone:' + zoneId]
  const origin = original && typeof original === 'object' && !Array.isArray(original) ? original : {}
  graph.resources['zone:' + zoneId] = resource({ ...origin, spaceId: contentId, workspaceId: workspace.id, topicId: topic.id, contentKind: 'topic' })
  // tab.space is its original resource context, not a display parent. It remains unchanged.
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
    const state = await this.ports.state.read()
    const graph = state?.graph
    const requested = new Set(topics.map(topic => topic.id))
    const zoneIds = new Set(topics.map(topic => topicContentZoneId(workspace, topic)))
    let legacyIds: Map<string, string> | undefined
    const zones = groupByKey(graph?.zones ?? [], zone => {
      const origin = graph?.resources['zone:' + zone.zoneId]
      if (!graph || zone.workspaceId !== workspace.id || !origin || typeof origin !== 'object' || Array.isArray(origin)) return null
      // An original Desktop Home may carry its ID only on the matching Topic Space.
      let topicId = origin.topicId
      if (topicId === undefined && origin.contentKind === 'topic' && zone.hostId === workspace.hostId) {
        legacyIds ??= new Map(projectCatalog(graph).topics.filter(topic => topic.source === 'managed').map(topic => [topic.zoneId, topic.topicId]))
        topicId = legacyIds.get(zone.zoneId)
      }
      if (typeof topicId !== 'string' || !requested.has(topicId)) return null
      zoneIds.add(zone.zoneId)
      return topicId
    })
    const motes = new Map(graph?.spaces.filter(space => space.kind === 'mote' && space.hostId === workspace.hostId && space.topicId && requested.has(space.topicId))
      .map(space => [space.spaceId, space]))
    const categories = new Set(graph ? categoriesFromSpatial(graph).map(category => category.spaceId) : [])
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
      return { zoneId, resourceConfirmed, ...(moteBinding ? { moteSpaceId: contentId } : {}),
        categorySpaceIds: members.filter(binding => categories.has(binding.spaceId)).map(binding => binding.spaceId),
        chatIds: (tabs.get(zoneId) ?? []).map(tab => tab.tabId), spatialRevision: state?.revision ?? 0,
        ...(origin && typeof origin === 'object' && !Array.isArray(origin) && (origin.contentKind === 'topic' || origin.contentKind === 'mote') &&
          (origin.topicId === topic.id || origin.topicId === undefined && resourceConfirmed && legacyIds?.get(zoneId) === topic.id) &&
          origin.workspaceId === workspace.id && zone
          ? { contentKind: origin.contentKind, contentIdentity: contentId } : {}) }
    }
  }
  /** One graph observation selects promoted entries before knowledge search charges its content budget. */
  async promotedTopicIds(): Promise<string[]> {
    const state = await this.ports.state.read()
    if (!state) error('The original Topic membership is unconfirmed. Existing exact knowledge remains available.', 'TOPIC_IDENTITY_UNCONFIRMED')
    const categoryIds = new Set(categoriesFromSpatial(state.graph).map(category => category.spaceId))
    const categoryZones = new Set(state.graph.bindings.filter(binding => categoryIds.has(binding.spaceId)).map(binding => binding.zoneId))
    return state.graph.zones.filter(zone => zone.workspaceId === this.ports.workspace().id && categoryZones.has(zone.zoneId)).flatMap(zone => {
      const origin = state.graph.resources['zone:' + zone.zoneId]
      return origin && typeof origin === 'object' && !Array.isArray(origin) && (origin.contentKind === 'topic' || origin.contentKind === 'mote') && typeof origin.topicId === 'string' ? [origin.topicId] : []
    })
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
  async assertNewTopicId(topicId: string): Promise<void> {
    assertManagedTopicId((await this.ports.state.read())?.graph, topicId)
  }
  async ensureCategory(category: TopicCategory): Promise<void> {
    const current = await this.ports.state.read(), graph = structuredClone(current?.graph ?? emptyGraph())
    registerTopicCategory(graph, category)
    if (JSON.stringify(graph) !== JSON.stringify(current?.graph)) await this.ports.state.commit({ expectedRevision: current?.revision ?? 0, graph })
  }
  async ensureTopic(topic: ScratchTopicSnapshot, categoryId?: string): Promise<TopicSpatialInspection> {
    if (!isKnowledgeTopic(topic)) error('This exact content belongs to a Mote. Choose an ordinary Topic.', 'TOPIC_TARGET_IS_MOTE')
    const categories = categoryId ? await this.ports.categories() : []
    const category = categoryId ? categories.find(category => category.categoryId === categoryId) : await this.ports.ensureDefaultCategory()
    if (!category || category.readError) error('The exact Topic Category is unavailable. Original content is retained.', 'TOPIC_CATEGORY_UNAVAILABLE')
    const current = await this.ports.state.read(), graph = structuredClone(current?.graph ?? emptyGraph())
    const workspace = this.ports.workspace()
    const { ownerSpaceId } = topicMembership(graph, workspace, topic, category, categories)
    // A concurrent creation may already have confirmed a different project.
    if (ownerSpaceId && ownerSpaceId !== category.spaceId) return this.inspect(topic)
    registerKnowledgeTopic(graph, workspace, topic, category)
    if (JSON.stringify(graph) !== JSON.stringify(current?.graph)) await this.ports.state.commit({ expectedRevision: current?.revision ?? 0, graph, allowEntityRemoval: true })
    return this.inspect(topic)
  }
  async moveTopic(topicId: string, categoryId: string, expectedRevision: number) {
    const [topics, categories, state] = await Promise.all([this.ports.topics(), this.ports.categories(), this.ports.state.read()])
    if ((state?.revision ?? 0) !== expectedRevision) error('Topic membership changed. Inspect the exact Topic and retry with its current revision.', 'SPATIAL_STATE_CONFLICT')
    const topic = topics.find(topic => topic.id === topicId), category = categories.find(category => category.categoryId === categoryId)
    if (!topic || !isKnowledgeTopic(topic)) error('An exact ordinary Topic is required; the existing object is retained.', 'TOPIC_TARGET_UNKNOWN')
    if (topic.readError || !category || category.readError) error('Topic or Category content is unavailable. Its original membership is retained.', 'TOPIC_CONTENT_UNAVAILABLE')
    const workspace = this.ports.workspace(), graph = structuredClone(state?.graph ?? emptyGraph())
    const { zoneId, previousCategorySpaceIds, ownerSpaceId } = topicMembership(graph, workspace, topic, category, categories)
    registerKnowledgeTopic(graph, workspace, topic, category)
    if (ownerSpaceId && ownerSpaceId !== category.spaceId)
      graph.bindings = graph.bindings.filter(binding => binding.zoneId !== zoneId || binding.spaceId !== ownerSpaceId)
    const next = await this.ports.state.commit({ expectedRevision, graph, allowEntityRemoval: true })
    const retained = new Set([...previousCategorySpaceIds, category.spaceId])
    const categorySpaceIds = next.graph.bindings.filter(binding => binding.zoneId === zoneId && retained.has(binding.spaceId)).map(binding => binding.spaceId)
    return { zoneId, categorySpaceIds, chatIds: next.graph.tabs.filter(tab => tab.zoneId === zoneId).map(tab => tab.tabId),
      previousCategorySpaceIds, spatialRevision: next.revision }
  }
  private defaultDescriptor(): TopicCategory {
    const workspace = this.ports.workspace(), directoryPath = join(scratchTopicStorageRoots(workspace.path).topics, 'category--' + UNCLASSIFIED_TOPIC_CATEGORY_ID)
    return { categoryId: UNCLASSIFIED_TOPIC_CATEGORY_ID, title: '未分类', hostId: workspace.hostId,
      spaceId: directoryIdentity(workspace.hostId, directoryPath), directoryPath, revision: null }
  }
  async migratePreview(): Promise<TopicMigrationPreview> {
    const [state, topics, categories] = await Promise.all([this.ports.state.read(), this.ports.topics(), this.ports.categories()])
    const category = categories.find(category => category.categoryId === UNCLASSIFIED_TOPIC_CATEGORY_ID) ?? this.defaultDescriptor()
    const savedCategories = state ? categoriesFromSpatial(state.graph) : []
    const categoryIds = new Set([...savedCategories, ...categories].map(category => category.spaceId)), unavailable: TopicUnavailable[] = []
    const migrating = topics.filter(isKnowledgeTopic).flatMap(topic => {
      if (topic.readError) { unavailable.push({ code: 'TOPIC_CONTENT_UNAVAILABLE', message: topic.readError, recovery: 'Restore this original content before converting it. Its identity and workface are retained.', source: topic.id }); return [] }
      const sourceSpaceId = topicContentSpaceId(this.ports.workspace(), topic), zoneId = topicContentZoneId(this.ports.workspace(), topic)
      // An unreadable object is an observation gap, never permission to reclassify a Mote.
      if (topic.readError || state?.graph.spaces.some(space => space.spaceId === sourceSpaceId && space.kind === 'mote')) {
        unavailable.push({ code: 'TOPIC_CONTENT_UNAVAILABLE', message: topic.readError ?? 'The original object is a Mote.',
          recovery: 'Restore this exact content before converting it; its workface and Runs are retained.', source: topic.id })
        return []
      }
      const bound = state?.graph.bindings.find(binding => binding.zoneId === zoneId && categoryIds.has(binding.spaceId))
      const original = state?.graph.resources['zone:' + zoneId]
      const converted = original && typeof original === 'object' && !Array.isArray(original) && original.topicId === topic.id
      if (bound && !categories.some(category => category.spaceId === bound.spaceId && !category.readError))
        unavailable.push({ code: 'TOPIC_CATEGORY_UNAVAILABLE', message: 'The original Category description is currently unavailable.',
          recovery: 'Restore the original Category. Its confirmed membership and all Topic work remain available.', source: bound.spaceId })
      if (converted && bound && !state?.graph.spaces.some(space => space.spaceId === sourceSpaceId)) return []
      return [{ topicId: topic.id, sourceSpaceId, zoneId, categorySpaceId: bound?.spaceId ?? category.spaceId }]
    })
    if (category.readError) unavailable.push({ code: 'TOPIC_CATEGORY_UNAVAILABLE', message: category.readError,
      recovery: 'Restore the Category description; all original Topic contents remain in place.', source: category.categoryId })
    return { spatialRevision: state?.revision ?? 0, topics: migrating, category,
      required: migrating.length > 0 || !state?.graph.spaces.some(space => space.spaceId === category.spaceId), unavailable }
  }
  async migrateApply(expectedRevision: number): Promise<TopicMigrationReceipt> {
    const preview = await this.migratePreview()
    if (preview.spatialRevision !== expectedRevision) error('Spatial state changed after preview. Read the new revision; the original graph is retained.', 'SPATIAL_STATE_CONFLICT')
    if (preview.unavailable.length) error('Some Topic content is unconfirmed. Restore the reported objects before applying this migration.', 'TOPIC_MIGRATION_UNCONFIRMED')
    if (!preview.required) return { spatialRevision: expectedRevision, backupPath: null, migratedTopicIds: [], diskDurability: 'confirmed' }
    const category = await this.ports.ensureDefaultCategory()
    const [state, topics, categories] = await Promise.all([this.ports.state.read(), this.ports.topics(), this.ports.categories()])
    if ((state?.revision ?? 0) !== expectedRevision) error('Spatial state changed. The created Category content is retained for exact readback; preview again.', 'SPATIAL_STATE_CONFLICT')
    const graph = structuredClone(state?.graph ?? emptyGraph())
    registerTopicCategory(graph, category)
    for (const item of preview.topics) {
      const topic = topics.find(topic => topic.id === item.topicId), destination = categories.find(category => category.spaceId === item.categorySpaceId) ??
        (item.categorySpaceId === category.spaceId ? category : undefined)
      if (!topic || topic.readError || !isKnowledgeTopic(topic) || !destination || destination.readError)
        error('Topic discovery changed after preview. Original graph is retained; preview again.', 'TOPIC_MIGRATION_UNCONFIRMED')
      registerKnowledgeTopic(graph, this.ports.workspace(), topic, destination)
    }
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
