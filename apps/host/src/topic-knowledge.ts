import { TopicPromotionOwner } from './topic-promotion.js'
import { mintObjectId, isObjectId } from '@agentmux/core/object-id'
import { constants, lstat, mkdir, open, readdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { AgentMuxError, type AgentMuxRpcCallContext, type TopicCategory, type KnowledgeTopic,
  type TopicMethod, type TopicParams, type TopicResult, type AgentMuxRpcTopicsOwner,
  parseFileListResult, parseFileReadResult, type FileReadParams,
  type TopicMigrationPreview, type TopicMigrationReceipt, type TopicKnowledge, type TopicKnowledgeItem, type TopicKnowledgeDocument, type TopicKnowledgeRead, type TopicKnowledgeWrite, type TopicKnowledgeResource, type TopicKnowledgeEntryResource, type TopicUnavailable,
  type TopicSearchRecord, type TopicSearchObservation } from '@agentmux/core'
import type { WorkspaceRecord } from './content-types.js'
import { directoryIdentity } from './mote-model.js'
import { isMoteDirectoryEntry, isMoteNewTarget, moteArchiveIssue, type MoteDirectoryView } from './mote-directory.js'
import { INBOX_CATEGORY_ID, INBOX_TITLE, LEGACY_INBOX_TITLE, inboxProjectTitle } from '@agentmux/core/spatial-graph'
import { PMO_TEAMS_TOPIC_ID, SCRATCH_WORKSPACE_ID, scratchTopicPhysicalPath,
  scratchTopicStorageRoots, SCRATCH_TOPIC_WIKI_PATH, SCRATCH_TOPIC_WIKI_STATE_PATH, type ScratchTopicSnapshot, type ScratchTopicList } from './mote-topic-model.js'
import { isTopicMethod, parseTopicParams, parseTopicResult, parseTopicKnowledge, sameTopicKnowledgeResource } from '@agentmux/core/control'
import { ensureScratchStorageRoot } from './mote-directories.js'
import { knownTopicContentSpaceId } from './topic-categories.js'
import type { ScratchTopics } from './mote-resources.js'
import type { WorkspaceFiles } from './content-types.js'
import type { FileReadOwner } from './file-read-owner.js'
import { TopicSearchHistoryOwner, searchHistoryUnavailable, TOPIC_SEARCH_HISTORY_MAX_BYTES, TOPIC_SEARCH_HISTORY_MAX_RECORDS } from './topic-search-history.js'

import { DOCUMENT_MAX_BYTES, SEARCH_MAX_BYTES, SEARCH_MAX_CANDIDATES } from './knowledge-budget.js'
const DOCUMENT_FORMATS = new Set(['md', 'markdown', 'txt', 'rst', 'adoc', 'org', 'json', 'csv', 'yaml', 'yml', 'html'])
const DOCUMENT_ARTIFACTS = new Set(['node_modules', 'dist', 'build', 'coverage', 'target'])
type KnowledgeReadBudget = { chargedBytes: number; readBytes: number; unconfirmedReads: number; candidates: number;
  topicsVisited: number; stopped: boolean; stopReason: TopicSearchRecord['stopReason']; signal: AbortSignal }
const LEGACY_OBJECT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u
const storedObjectId = (value: string): boolean => isObjectId(value) || LEGACY_OBJECT_ID.test(value)
function isOriginalDocument(path: string): boolean {
  if (path === SCRATCH_TOPIC_WIKI_PATH) return true
  if (path.split('/').some(part => part.startsWith('.') || DOCUMENT_ARTIFACTS.has(part))) return false
  if (path.startsWith('knowledge/') && path.endsWith('.json') && storedObjectId(path.slice('knowledge/'.length, -5))) return false
  return DOCUMENT_FORMATS.has(path.split('.').at(-1)!.toLowerCase())
}

/** A legacy category ID is resolved from Host content. An explicit Space must already be a Project. */
export type TopicDestination = string | { spaceId: string }
export type TopicSpatialInspection = {
  ownerSpaceId: string | null
  projectSpaceIds: string[]
  retainedTopic?: boolean
  zoneId: string; categorySpaceIds: string[]; chatIds: string[]; spatialRevision: number;
  moteSpaceId?: string
  contentIdentity?: string
  contentKind?: 'topic' | 'mote'
  resourceConfirmed?: boolean
}
export type TopicSpatialIdentity = Pick<ScratchTopicSnapshot, 'id' | 'directoryPath' | 'identityDirectoryPath' | 'physicalDirectoryPath' | 'confirmedDirectoryPaths' | 'readError'>
/** Borrows the original Core graph; content metadata never copies membership. */
export interface TopicSpatialPort {
  inspect(topic: TopicSpatialIdentity): Promise<TopicSpatialInspection>
  readInspection(topics: readonly TopicSpatialIdentity[], workspace?: WorkspaceRecord): Promise<(topic: TopicSpatialIdentity) => TopicSpatialInspection>
  promoteTopic(topic: ScratchTopicSnapshot, source: { zoneId: string; contentIdentity: string }): Promise<TopicSpatialInspection>
  assertNewTopicId(topicId: string, spaceId?: string, verifiedContentId?: string): Promise<void>
  assertInboxCreation(category: TopicCategory): Promise<void>
  ensureCategory(category: TopicCategory, intent?: 'rename'): Promise<unknown>
  ensureTopic(topic: ScratchTopicSnapshot, destination?: TopicDestination): Promise<TopicSpatialInspection>
  moveTopic(topicId: string, destination: TopicDestination, expectedRevision: number): Promise<TopicSpatialInspection & { previousCategorySpaceIds: string[] }>
  migratePreview(): Promise<TopicMigrationPreview>
  migrateApply(expectedRevision: number): Promise<TopicMigrationReceipt>
}
function checkCategoryTitle(categoryId: string, title: string) {
  if (categoryId === INBOX_CATEGORY_ID && title.trim() === LEGACY_INBOX_TITLE)
    throw new AgentMuxError('This name is the original Inbox alias. Choose a different name for this Project.', 'TOPIC_CATEGORY_INVALID')
}
function missing(error: unknown): boolean { return (error as NodeJS.ErrnoException).code === 'ENOENT' }
function hash(bytes: string): string { return 'sha256:' + createHash('sha256').update(bytes).digest('hex') }
const originalInboxRevision = hash('# ' + LEGACY_INBOX_TITLE + '\n')

/** Only the exact original scaffold may be upgraded automatically. */
export function needsInboxTitleUpgrade(category: TopicCategory): boolean {
  return category.categoryId === INBOX_CATEGORY_ID && !category.readError && category.revision === originalInboxRevision &&
    inboxProjectTitle(category.categoryId, category.title) === INBOX_TITLE
}

function issue(error: unknown, source?: string) {
  return { code: error instanceof AgentMuxError ? error.code : 'TOPIC_CONTENT_UNAVAILABLE',
    message: error instanceof Error ? error.message : String(error),
    recovery: 'Read this exact object again after its original content or spatial owner is available.', ...(source ? { source } : {}) }
}
async function regularDirectory(path: string, create = false): Promise<string> {
  if (create) await ensureScratchStorageRoot(path)
  const info = await lstat(path)
  if (!info.isDirectory() || info.isSymbolicLink()) throw new AgentMuxError('Topic content requires its original regular directory.', 'TOPIC_DIRECTORY_UNCONFIRMED')
  return await realpath(path)
}
type ConfirmedDirectory = { path: string; device: bigint; inode: bigint }
function originalKnowledgeUnavailable() {
  return new AgentMuxError('The original Topic location could not be confirmed. Restore the original Workspace and Topic to continue.',
    'TOPIC_KNOWLEDGE_RESOURCE_UNCONFIRMED')
}
async function confirmDirectory(path: string): Promise<ConfirmedDirectory> {
  try {
    const observed = await lstat(path, { bigint: true })
    if (observed.isDirectory() && await realpath(path) === path) return { path, device: observed.dev, inode: observed.ino }
  } catch (error) { if (!missing(error)) throw error }
  throw originalKnowledgeUnavailable()
}
async function retainDirectory(original: ConfirmedDirectory): Promise<void> {
  const current = await confirmDirectory(original.path)
  if (current.device !== original.device || current.inode !== original.inode) throw originalKnowledgeUnavailable()
}

async function boundedFile(path: string, maxBytes = 1024 * 1024, onReadCost?: (bytes: number) => void, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted()
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  let scannedBytes = 0
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size > maxBytes) throw new AgentMuxError('Topic content is not a bounded regular file.', 'TOPIC_CONTENT_INVALID')
    let bytes: Buffer
    if (onReadCost) {
      bytes = Buffer.alloc(info.size)
      while (scannedBytes < info.size) {
        signal?.throwIfAborted()
        const read = await handle.read(bytes, scannedBytes, Math.min(64 * 1024, info.size - scannedBytes), scannedBytes)
        if (!read.bytesRead) throw new AgentMuxError('The original entry changed during its bounded read.', 'TOPIC_CONTENT_UNAVAILABLE')
        scannedBytes += read.bytesRead
      }
      const after = await handle.stat()
      if (after.size !== info.size || after.mtimeMs !== info.mtimeMs || after.ctimeMs !== info.ctimeMs) throw new AgentMuxError('The original entry changed during its bounded read.', 'TOPIC_CONTENT_UNAVAILABLE')
    } else bytes = await handle.readFile()
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } finally { onReadCost?.(scannedBytes); await handle.close() }
}
async function syncDirectory(path: string): Promise<void> {
  const handle = await open(path, 'r')
  try { await handle.sync() } finally { await handle.close() }
}
/** The same filesystem and revision-aware save owners are consumed by GUI and public CUI. */
export class TopicKnowledgeOwner implements AgentMuxRpcTopicsOwner {
  private spatial?: TopicSpatialPort
  private promotion?: TopicPromotionOwner
  private originalFiles?: Pick<FileReadOwner, 'list' | 'read'>
  constructor(private readonly scratch: Pick<ScratchTopics, 'list' | 'read' | 'ensure' | 'topicAppearanceIdentity' | 'readDirectoryArchive' | 'prepareMotePromotion' | 'promoteMoteDirectory'>,
    private readonly files: Pick<WorkspaceFiles, 'write'>, private readonly workspace: () => WorkspaceRecord,
    private readonly history?: TopicSearchHistoryOwner, private readonly promotionAdmission?: () => Promise<void>) {}
  setSpatialPort(port: TopicSpatialPort): void { this.spatial = port; this.promotion = new TopicPromotionOwner(this.scratch, () => this.scope(), port, this.promotionAdmission) }
  setFileReadPort(port: Pick<FileReadOwner, 'list' | 'read'>): void { this.originalFiles = port }
  private scope(): WorkspaceRecord {
    const workspace = this.workspace()
    if (workspace.id !== SCRATCH_WORKSPACE_ID || workspace.hostId !== 'local') throw new AgentMuxError('Use the original local Topics content workspace.', 'TOPIC_WORKSPACE_UNAVAILABLE')
    return workspace
  }
  private spatialPort(): TopicSpatialPort {
    if (!this.spatial) throw new AgentMuxError('Topic spatial membership is currently unconfirmed. Existing content and Agents remain available.', 'CONTROL_UNAVAILABLE')
    return this.spatial
  }
  private categoryPath(categoryId: string): string { return join(scratchTopicStorageRoots(this.scope().path).topics, `category--${categoryId}`) }
  /** A descriptor of an exact missing category is used only by read-only migration previews. */
  categoryDescriptor(categoryId: string, title: string): TopicCategory {
    const workspace = this.scope(), directoryPath = this.categoryPath(categoryId)
    return { categoryId, title, hostId: workspace.hostId, directoryPath,
      spaceId: directoryIdentity(workspace.hostId, directoryPath), revision: null }
  }
  async listCategories(): Promise<TopicCategory[]> {
    const root = scratchTopicStorageRoots(this.scope().path).topics
    let names: string[]
    try { await regularDirectory(root); names = await readdir(root) }
    catch (error) { if (missing(error)) return []; throw error }
    return await Promise.all(names.filter(name => name.startsWith('category--') && storedObjectId(name.slice('category--'.length))).sort().map(async name => {
      const id = name.slice('category--'.length), descriptor = this.categoryDescriptor(id, id)
      try { return await this.readCategory(id) }
      catch (error) { return { ...descriptor, readError: issue(error).message } }
    }))
  }
  private async readCategory(categoryId: string): Promise<TopicCategory> {
    const directory = await regularDirectory(this.categoryPath(categoryId)), path = join(directory, 'category.md')
    const content = await boundedFile(path, 65536), title = /^#\s+(.+)$/mu.exec(content)?.[1]?.trim()
    if (!title || title.length > 120) throw new AgentMuxError('Topic Category needs a readable title in category.md.', 'TOPIC_CATEGORY_INVALID')
    return { ...this.categoryDescriptor(categoryId, inboxProjectTitle(categoryId, title)), revision: hash(content) }
  }
  private async save(directory: string, path: string, content: string, expectedRevision: string | null, beforeWrite?: () => Promise<void>): Promise<string> {
    await regularDirectory(directory)
    const scope = { ...this.scope(), path: directory }
    const result = await this.files.write(scope, { path, content, expectedRevision }, beforeWrite ? { beforeWrite } : undefined)
    if (result.status === 'conflict') throw new AgentMuxError(`Topic content changed. Refresh before retrying (current revision: ${result.observedRevision ?? 'absent'}).`, 'TOPIC_CONTENT_CONFLICT', JSON.stringify({ observedRevision: result.observedRevision }))
    if (result.status !== 'written') throw new AgentMuxError(result.message + ' Inspect the exact saved object before deciding; do not automatically repeat this write.', result.status === 'unknown' ? 'TOPIC_SAVE_UNCONFIRMED' : result.code)
    await syncDirectory(directory)
    const confirmed = await boundedFile(join(directory, path))
    if (hash(confirmed) !== result.revision) throw new AgentMuxError('The saved Topic content changed before confirmation. Read its current contents before deciding.', 'TOPIC_SAVE_UNCONFIRMED')
    return result.revision
  }
  private async createCategoryContent(categoryId: string, title: string): Promise<TopicCategory> {
    const root = scratchTopicStorageRoots(this.scope().path).topics
    await regularDirectory(root, true)
    const directory = this.categoryPath(categoryId)
    await regularDirectory(directory, true)
    let current: TopicCategory | null = null
    try { current = await this.readCategory(categoryId) } catch (error) { if (!missing(error)) throw error }
    if (current) return current
    await this.save(directory, 'category.md', `# ${title.trim()}\n`, null)
    await syncDirectory(root)
    return await this.readCategory(categoryId)
  }
  async readInbox(): Promise<TopicCategory | undefined> {
    try { await regularDirectory(scratchTopicStorageRoots(this.scope().path).topics) }
    catch (cause) { if (missing(cause)) return; throw cause }
    try { return await this.readCategory(INBOX_CATEGORY_ID) }
    catch (cause) { if (!missing(cause)) throw cause }
    try { await regularDirectory(this.categoryPath(INBOX_CATEGORY_ID)) }
    catch (cause) { if (missing(cause)) return; throw cause }
    throw new AgentMuxError('Restore the original Inbox category.md before updating this Project.', 'TOPIC_CATEGORY_INVALID')
  }
  async ensureDefaultCategoryContent(title = INBOX_TITLE): Promise<TopicCategory> {
    checkCategoryTitle(INBOX_CATEGORY_ID, title)
    const original = await this.readInbox()
    if (original) return original
    await this.spatial?.assertInboxCreation(this.categoryDescriptor(INBOX_CATEGORY_ID, title))
    return this.createCategoryContent(INBOX_CATEGORY_ID, title)
  }
  async upgradeInboxTitle(category: TopicCategory, confirm?: () => Promise<void>): Promise<TopicCategory> {
    if (!needsInboxTitleUpgrade(category)) return category
    const original = this.categoryDescriptor(INBOX_CATEGORY_ID, INBOX_TITLE)
    if (original.spaceId !== category.spaceId || original.hostId !== category.hostId || original.directoryPath !== category.directoryPath)
      throw new AgentMuxError('The original Inbox Project changed. Check its directory before retrying.', 'TOPIC_DIRECTORY_UNCONFIRMED')
    await regularDirectory(scratchTopicStorageRoots(this.scope().path).topics)
    const directory = await confirmDirectory(await regularDirectory(original.directoryPath))
    await this.save(original.directoryPath, 'category.md', '# ' + INBOX_TITLE + '\n', originalInboxRevision, async () => {
      await confirm?.()
      if (await regularDirectory(original.directoryPath) !== directory.path) originalKnowledgeUnavailable()
      await retainDirectory(directory)
    })
    return await this.readCategory(INBOX_CATEGORY_ID)
  }
  async listTopicSnapshots(): Promise<ScratchTopicList> { return await this.scratch.list(this.scope()) }
  /** Client appearance borrows exact identity and directory facts, never knowledge-body reads. */
  async topicAppearanceDirectory(workspaceId: string, topicId: string, objectKey: string): Promise<string> {
    const workspace = this.scope()
    if (workspace.id !== workspaceId) throw new Error('The original Topic workspace changed. Reopen its image editor.')
    const identity = await this.scratch.topicAppearanceIdentity(workspace, topicId, objectKey)
    if ((await this.spatialPort().inspect(identity)).contentKind !== 'topic')
      throw new Error('The original ordinary Topic identity is unconfirmed. Its files and workface remain available; refresh its spatial identity.')
    return identity.physicalDirectoryPath
  }
  async categoryAppearanceDirectory(categoryId: string, objectKey: string): Promise<{ hostId: string; directoryPath: string }> {
    parseTopicParams('topic.ls', { categoryId })
    const category = await this.readCategory(categoryId)
    if (category.spaceId !== objectKey) throw new Error('The original Category changed. Reopen its image editor.')
    return { hostId: category.hostId, directoryPath: category.directoryPath }
  }
  private async confirmTopicScaffold(topic: ScratchTopicSnapshot): Promise<void> {
    const directory = scratchTopicPhysicalPath(this.scope(), topic)
    for (const path of ['topic.md', SCRATCH_TOPIC_WIKI_PATH, SCRATCH_TOPIC_WIKI_STATE_PATH]) {
      const handle = await open(join(directory, path), constants.O_RDONLY | constants.O_NOFOLLOW)
      try {
        if (!(await handle.stat()).isFile()) throw new AgentMuxError('The created Topic file is unconfirmed.', 'TOPIC_SAVE_UNCONFIRMED')
        await handle.sync()
      } finally { await handle.close() }
    }
    for (const path of ['outcome', 'refs', '.agents', '.agentmux']) await syncDirectory(await regularDirectory(join(directory, path)))
    await syncDirectory(await regularDirectory(directory))
    await syncDirectory(scratchTopicStorageRoots(this.scope().path).topics)
  }
  private async requireTopic(topicId: string, intent?: 'create'): Promise<ScratchTopicSnapshot | null> {
    const topic = await this.scratch.read(this.scope(), topicId, { requireTopicFile: intent === 'create' })
    if (topic && isMoteDirectoryEntry(topic)) throw new AgentMuxError('Choose an ordinary knowledge Topic. This target is a Mote; its original content and work remain available.', 'TOPIC_TARGET_IS_MOTE')
    return topic
  }
  /** Missing personality metadata cannot override an original Core Mote identity. */
  private async confirmKnowledgeTopic(topic: ScratchTopicSnapshot, observed?: TopicSpatialInspection): Promise<TopicSpatialInspection> {
    if (topic.readError) throw new AgentMuxError('This content scope is unconfirmed. Repair the original metadata before reading its knowledge; the original files and work remain available.', 'TOPIC_SCOPE_UNCONFIRMED')
    const original = observed ?? await this.spatialPort().inspect(topic)
    if (original.contentKind !== 'topic' && original.contentKind !== 'mote') throw new AgentMuxError('The original Topic kind is not confirmed. Refresh its original spatial identity before this knowledge operation; content, workfaces and healthy Agents remain available.', 'TOPIC_IDENTITY_UNCONFIRMED')
    return original
  }
  private knowledgeResource(topic: ScratchTopicSnapshot, spatial: TopicSpatialInspection): TopicKnowledgeResource | undefined {
    if (!spatial.resourceConfirmed) return undefined
    const workspace = this.scope()
    return { hostId: workspace.hostId, workspaceId: workspace.id, workspacePath: workspace.path,
      zoneId: spatial.zoneId, zonePath: scratchTopicPhysicalPath(workspace, topic) }
  }
  private async requireKnowledgeTopic(topicId: string, expectedResource?: TopicKnowledgeResource, ordinaryTopic = false): Promise<{
    topic: ScratchTopicSnapshot | null; resource?: TopicKnowledgeResource; directory?: ConfirmedDirectory
  }> {
    const workspace = this.scope()
    if (expectedResource && (workspace.hostId !== expectedResource.hostId || workspace.id !== expectedResource.workspaceId ||
        workspace.path !== expectedResource.workspacePath)) throw originalKnowledgeUnavailable()
    const topic = await this.scratch.read(workspace, topicId)
    if (!topic) {
      if (expectedResource) throw originalKnowledgeUnavailable()
      return { topic }
    }
    const spatial = await this.confirmKnowledgeTopic(topic)
    if (!ordinaryTopic && !expectedResource) return { topic }
    if (ordinaryTopic && spatial.contentKind !== 'topic') throw originalKnowledgeUnavailable()
    const resource = this.knowledgeResource(topic, spatial)
    if (!resource || expectedResource && !sameTopicKnowledgeResource(resource, expectedResource)) throw originalKnowledgeUnavailable()
    return { topic, resource, directory: await confirmDirectory(resource.zonePath) }
  }
  private async retainKnowledgeResource(topic: ScratchTopicSnapshot, original: ConfirmedDirectory, resource: TopicKnowledgeResource, ordinaryTopic = false): Promise<void> {
    await retainDirectory(original)
    const spatial = await this.confirmKnowledgeTopic(topic)
    if (ordinaryTopic && spatial.contentKind !== 'topic') throw originalKnowledgeUnavailable()
    const current = this.knowledgeResource(topic, spatial)
    if (!current || !sameTopicKnowledgeResource(current, resource)) throw originalKnowledgeUnavailable()
  }
  private async boundKnowledgeDirectory(original: ConfirmedDirectory, create = false): Promise<ConfirmedDirectory | null> {
    await retainDirectory(original)
    const path = join(original.path, 'knowledge')
    if (create) {
      // An absent original parent must not be recreated by a recursive mkdir.
      try { await mkdir(path) }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') { await retainDirectory(original); throw error } }
    }
    try {
      await lstat(path)
    } catch (error) {
      if (!missing(error)) throw error
      await retainDirectory(original)
      return null
    }
    const directory = await confirmDirectory(path)
    await retainDirectory(original)
    return directory
  }
  private async readBoundKnowledge(topic: ScratchTopicSnapshot, entryId: string, original: ConfirmedDirectory, resource: TopicKnowledgeResource, ordinaryTopic = false): Promise<TopicKnowledge | null> {
    const directory = await this.boundKnowledgeDirectory(original)
    const entry = directory ? await this.readKnowledgeFile(topic, entryId, directory.path) : null
    if (directory) await retainDirectory(directory)
    await this.retainKnowledgeResource(topic, original, resource, ordinaryTopic)
    return entry
  }
  private topicFact(topic: ScratchTopicSnapshot, spatial: TopicSpatialInspection, workspace = this.scope()): KnowledgeTopic {
    return { topicId: topic.id, hostId: workspace.hostId, zoneId: spatial.zoneId, workspaceId: workspace.id,
      ...(spatial.contentIdentity === undefined ? {} : { contentIdentity: spatial.contentIdentity }),
      directoryPath: scratchTopicPhysicalPath(workspace, topic), title: topic.title, summary: topic.summary,
      ownerSpaceId: spatial.ownerSpaceId, projectSpaceIds: spatial.projectSpaceIds,
      categorySpaceIds: spatial.categorySpaceIds, chatIds: spatial.chatIds, spatialRevision: spatial.spatialRevision, ...(spatial.contentKind ? { contentKind: spatial.contentKind } : {}),
      ...(topic.readError ? { readError: topic.readError } : {}) }
  }
  /** Join the original directory observation to its Core identity without changing the original files. */
  private async directorySnapshot(workspace: WorkspaceRecord, snapshot: ScratchTopicSnapshot, spatial: TopicSpatialInspection): Promise<ScratchTopicSnapshot> {
    const spaceId = spatial.moteSpaceId ?? (spatial.contentKind === 'mote' ? spatial.contentIdentity : undefined)
    if (!spaceId || snapshot.kind === 'mote' && snapshot.moteArchive) return snapshot
    // A legacy Mote may still occupy its original Topic directory after promotion.
    let archive = snapshot.moteArchive
    if (!archive) {
      try { archive = await this.scratch.readDirectoryArchive(workspace, snapshot.id, spaceId) }
      catch (error) { archive = { state: 'unknown', issue: issue(error).message } }
    }
    return { ...snapshot, kind: 'mote', moteArchive: archive, ...(snapshot.kind === 'topic'
      ? { motePersonalityIssue: 'SOUL.md: the original Mote personality file is missing.' } : {}) }
  }

  async readDirectoryTopic(workspace: WorkspaceRecord, topicId: string): Promise<ScratchTopicSnapshot | null> {
    const snapshot = await this.scratch.read(workspace, topicId)
    return snapshot ? (await this.observeDirectorySnapshots(workspace, [snapshot]))[0]! : null
  }
  async listDirectoryTopics(workspace: WorkspaceRecord): Promise<ScratchTopicList> {
    return this.observeDirectorySnapshots(workspace, await this.scratch.list(workspace))
  }

  /** Desktop keeps original content and the latest archive observation even when the spatial read fails. */
  private async observeDirectorySnapshots(workspace: WorkspaceRecord, snapshots: ScratchTopicList): Promise<ScratchTopicList> {
    const candidates = snapshots.filter(snapshot => snapshot.kind !== 'mote' || !snapshot.moteArchive)
    if (!candidates.length) return snapshots
    const inspection = this.spatialPort().readInspection(candidates, workspace)
    const result: ScratchTopicList = []
    for (const snapshot of snapshots) {
      if (snapshot.kind === 'mote' && snapshot.moteArchive) { result.push(snapshot); continue }
      try { result.push(await this.directorySnapshot(workspace, snapshot, (await inspection)(snapshot))) }
      catch (error) {
        // A missing personality cannot override a previously confirmed Mote when the graph is unavailable.
        const retained = { ...snapshot, readError: [snapshot.readError, issue(error).message].filter(Boolean).join(' · ') }
        if (retained.kind === 'topic') delete retained.kind
        result.push(retained)
      }
    }
    if (snapshots.issues) result.issues = snapshots.issues
    return result
  }

  private async knowledgeDirectory(topic: ScratchTopicSnapshot, create = false): Promise<string> {
    const directory = await regularDirectory(scratchTopicPhysicalPath(this.scope(), topic))
    const knowledge = join(directory, 'knowledge')
    return await regularDirectory(knowledge, create)
  }
  private async readKnowledge(topic: ScratchTopicSnapshot, entryId: string, maxBytes?: number, onReadCost?: (bytes: number) => void, signal?: AbortSignal): Promise<TopicKnowledge | null> {
    try {
      const directory = await this.knowledgeDirectory(topic)
      return await this.readKnowledgeFile(topic, entryId, directory, maxBytes, onReadCost, signal)
    } catch (error) { if (missing(error)) return null; throw error }
  }
  private async readKnowledgeFile(topic: ScratchTopicSnapshot, entryId: string, directory: string, maxBytes?: number, onReadCost?: (bytes: number) => void, signal?: AbortSignal): Promise<TopicKnowledge | null> {
    try {
      const content = await boundedFile(join(directory, entryId + '.json'), maxBytes, onReadCost, signal)
      const entry = parseTopicKnowledge({ ...JSON.parse(content), revision: hash(content) })
      if (entry.topicId !== topic.id || entry.entryId !== entryId) throw new AgentMuxError('Knowledge bytes belong to another original entry. Keep both identities and inspect the original file.', 'TOPIC_KNOWLEDGE_IDENTITY_CONFLICT')
      return entry
    } catch (error) { if (missing(error)) return null; throw error }
  }
  private canContinue(topic: ScratchTopicSnapshot, budget: KnowledgeReadBudget, count: number, limit: number, unavailable: TopicUnavailable[]): boolean {
    if (budget.stopped) return false
    const reason = budget.signal.aborted ? 'deadline' : count >= limit ? 'result-limit'
      : budget.chargedBytes >= SEARCH_MAX_BYTES ? 'byte-limit' : budget.candidates >= SEARCH_MAX_CANDIDATES ? 'candidate-limit' : null
    if (reason) {
      this.stopDiscovery(budget, reason, unavailable, topic.id)
      return false
    }
    return true
  }
  private stopDiscovery(budget: KnowledgeReadBudget, reason: NonNullable<TopicSearchRecord['stopReason']>, unavailable: TopicUnavailable[], source?: string): void {
    budget.stopped = true; budget.stopReason = reason
    unavailable.push(issue(new AgentMuxError(`Knowledge discovery reached its ${reason}. Narrow the Topic/query or open the original file to continue; this is a partial observation.`, 'TOPIC_KNOWLEDGE_PARTIAL'), source))
  }
  private chargeRead(budget: KnowledgeReadBudget, reservation: number) {
    budget.chargedBytes += reservation
    let confirmedBytes: number | null = null, invalid = false
    return {
      confirm: (bytes: number) => {
        if (invalid) return
        if (confirmedBytes !== null || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > reservation) {
          if (confirmedBytes !== null) { budget.readBytes -= confirmedBytes; budget.chargedBytes += reservation - confirmedBytes }
          confirmedBytes = null; invalid = true
          return
        }
        confirmedBytes = bytes; budget.readBytes += bytes; budget.chargedBytes += bytes - reservation
      },
      finish: () => { if (confirmedBytes === null) budget.unconfirmedReads++ }
    }
  }
  private async knowledgeEntries(topic: ScratchTopicSnapshot, query: string | null, limit: number,
    entries: TopicKnowledgeItem[], unavailable: TopicUnavailable[], budget: KnowledgeReadBudget): Promise<void> {
    let directory: string
    try { directory = await this.knowledgeDirectory(topic) } catch (error) { if (missing(error)) return; throw error }
    const names = (await readdir(directory)).filter(name => name.endsWith('.json') && storedObjectId(name.slice(0, -5))).sort()
    for (const name of names) {
      if (!this.canContinue(topic, budget, entries.length, limit, unavailable)) return
      budget.candidates++
      const entryId = name.slice(0, -5)
      const reservation = Math.min(1024 * 1024, SEARCH_MAX_BYTES - budget.chargedBytes), charge = this.chargeRead(budget, reservation)
      try {
        const entry = await this.readKnowledge(topic, entryId, reservation, charge.confirm, budget.signal)
        if (!entry) { unavailable.push(issue(new Error('The original knowledge entry changed during discovery.'), entryId)); continue }
        if (query !== null && ![entry.title, entry.content, entry.scope ?? '', JSON.stringify(entry.sources)].join('\n').toLocaleLowerCase().includes(query)) continue
        entries.push(entry)
      } catch (error) {
        entries.push({ topicId: topic.id, entryId, readError: issue(error).message })
        unavailable.push(issue(error, entryId))
      } finally { charge.finish() }
    }
  }
  private async documentEntries(topic: ScratchTopicSnapshot, original: TopicSpatialInspection, query: string | null, limit: number,
    entries: TopicKnowledgeItem[], documents: TopicKnowledgeDocument[], unavailable: TopicUnavailable[], budget: KnowledgeReadBudget): Promise<void> {
    if (!this.canContinue(topic, budget, entries.length + documents.length, limit, unavailable)) return
    if (!this.originalFiles) throw new AgentMuxError('The original Files owner is unavailable. Saved entries and original file workfaces remain available.', 'CONTROL_UNAVAILABLE')
    const workspace = this.scope(), expectedResource = { hostId: workspace.hostId, workspaceId: workspace.id, workspacePath: workspace.path }
    const request = { zoneId: original.zoneId, path: '.', expectedResource, limit: SEARCH_MAX_CANDIDATES - budget.candidates }
    const listing = parseFileListResult(await this.originalFiles.list(request, { signal: budget.signal }), request)
    if (listing.result.status !== 'listed') throw new AgentMuxError(listing.result.status === 'unknown' ? listing.result.message : 'The original filename listing returned another mode.', listing.result.status === 'unknown' ? listing.result.code : 'CONTROL_PROTOCOL_ERROR')
    if (!listing.result.complete || listing.result.omitted !== 'none') unavailable.push(issue(new AgentMuxError(
      `Original document discovery is bounded or omits Git-ignored files (${listing.result.partialReason ?? listing.result.omitted}). Open the exact original file or narrow discovery to continue.`, 'TOPIC_KNOWLEDGE_PARTIAL'), topic.id))
    if (listing.result.omitted === 'git-ignored') unavailable.push(issue(new AgentMuxError('Git-ignored document candidates were omitted by the original Files owner.', 'TOPIC_DOCUMENTS_GIT_IGNORED'), topic.id))
    if (listing.result.partialReason) {
      unavailable.push(issue(new AgentMuxError('The original Files owner returned partial document discovery.', 'TOPIC_DOCUMENT_DISCOVERY_' + listing.result.partialReason.toUpperCase()), topic.id))
      if (listing.result.partialReason === 'limit') budget.stopReason ??= 'candidate-limit'
    }
    const paths = [...listing.result.files]
    // The original metadata owner confirms a saved Wiki; Git omission must not hide this explicit source.
    if (topic.wiki?.updatedAt != null && paths.length < request.limit && !paths.includes(SCRATCH_TOPIC_WIKI_PATH)) paths.push(SCRATCH_TOPIC_WIKI_PATH)
    for (const path of paths.sort()) {
      if (!this.canContinue(topic, budget, entries.length + documents.length, limit, unavailable)) return
      budget.candidates++
      if (!isOriginalDocument(path)) continue
      const target: FileReadParams = { zoneId: original.zoneId, path, expectedResource, maxBytes: DOCUMENT_MAX_BYTES }
      const document: TopicKnowledgeDocument = { topicId: topic.id, target, title: path.split('/').at(-1)!, snippet: null, revision: null, readScope: 'name' }
      if (query === null) { documents.push(document); continue }
      const reservation = Math.min(DOCUMENT_MAX_BYTES, SEARCH_MAX_BYTES - budget.chargedBytes), charge = this.chargeRead(budget, reservation)
      try {
        const read = parseFileReadResult(await this.originalFiles.read(target, { maxFileBytes: reservation, signal: budget.signal,
          onReadCost: cost => charge.confirm(cost.payloadBytes)
        }), target)
        if (reservation < DOCUMENT_MAX_BYTES && read.result.status === 'error' && read.result.code === 'WORKSPACE_FILE_BYTE_LIMIT') {
          unavailable.push(issue(new AgentMuxError('The remaining shared byte budget cannot cover this original document. Narrow the Topic/query or read its exact file; the unobserved tail is partial.', 'TOPIC_KNOWLEDGE_PARTIAL'), topic.id + ':' + path))
          budget.stopped = true; budget.stopReason = 'byte-limit'
          return
        }
        if (read.result.status !== 'read') throw new AgentMuxError(
          read.result.status === 'error' || read.result.status === 'unknown' ? read.result.message : `The original document is ${read.result.status}; its bytes and file workface are kept.`,
          read.result.status === 'error' || read.result.status === 'unknown' ? read.result.code : 'TOPIC_DOCUMENT_UNAVAILABLE')
        const text = read.result.document.content, position = text.toLocaleLowerCase().indexOf(query)
        if (position < 0 && !path.toLocaleLowerCase().includes(query)) continue
        documents.push({ ...document, readScope: 'full', revision: read.result.document.revision,
          snippet: text.slice(Math.max(0, position - 60), Math.max(0, position - 60) + 240) })
      } catch (error) { unavailable.push(issue(error, topic.id + ':' + path)) }
      finally { charge.finish() }
    }
  }
  private readBudget(context?: AgentMuxRpcCallContext): KnowledgeReadBudget {
    const deadline = AbortSignal.timeout(10000)
    return { chargedBytes: 0, readBytes: 0, unconfirmedReads: 0, candidates: 0, topicsVisited: 0, stopped: false, stopReason: null,
      signal: context?.signal ? AbortSignal.any([context.signal, deadline]) : deadline }
  }
  private async inTopicDirectory(topic: ScratchTopicSnapshot, observed: TopicSpatialInspection): Promise<boolean> {
    if (observed.retainedTopic || !isMoteDirectoryEntry(topic) && observed.contentKind !== 'mote' && !observed.moteSpaceId) return true
    if (observed.contentKind !== 'mote' || !observed.categorySpaceIds.length) return false
    return this.promotion!.confirmsTopicOrigin(topic, observed)
  }
  private async collectKnowledge(topicId: string | undefined, query: string | null, limit: number,
    entries: TopicKnowledgeItem[], documents: TopicKnowledgeDocument[], unavailable: TopicUnavailable[], budget: KnowledgeReadBudget,
    spaceId?: string,
    context?: AgentMuxRpcCallContext, entryResources?: TopicKnowledgeEntryResource[]): Promise<void> {
    context?.signal?.throwIfAborted()
    const discovery = topicId ? null : await this.listTopicSnapshots()
    for (const message of discovery?.issues ?? []) unavailable.push(issue(new AgentMuxError(message, 'TOPIC_SCOPE_UNCONFIRMED')))
    const exact = topicId ? await this.scratch.read(this.scope(), topicId) : null
    if (topicId && !exact) throw new AgentMuxError('The exact Topic does not exist. Choose existing exact Topic or Mote content before searching its knowledge.', 'TOPIC_NOT_FOUND')
    // Read one graph for the whole discovery, including any promoted Topics. A plain
    // Mote displayed in a directory does not acquire Project knowledge membership.
    const topics = discovery ?? [exact!]
    let inspect: ((topic: TopicSpatialIdentity) => TopicSpatialInspection) | undefined
    if (discovery?.length) {
      try { inspect = await this.spatialPort().readInspection(topics) }
      catch (cause) { unavailable.push(issue(cause)); return }
    }
    for (const topic of topics) {
      context?.signal?.throwIfAborted()
      let originalConfirmed = false
      try {
        const observed = inspect?.(topic) ?? (spaceId ? await this.spatialPort().inspect(topic) : undefined)
        // Membership is a spatial fact. Neither an entry match nor a file read is
        // needed to select a Project, and other Projects cannot exhaust its limit.
        if (spaceId && observed?.contentKind && !observed.projectSpaceIds.includes(spaceId)) continue
        // A legacy promotion may require a receipt read. Stop before that I/O, but
        // charge a visit only after confirming that this is a Topic in the directory.
        if (!this.canContinue(topic, budget, entries.length + documents.length, limit, unavailable)) break
        if (observed && !await this.inTopicDirectory(topic, observed)) continue
        if (budget.signal.aborted) break
        budget.topicsVisited++
        const original = await this.confirmKnowledgeTopic(topic, observed)
        originalConfirmed = true
        const resource = entryResources && this.knowledgeResource(topic, original)
        const directory = resource && await confirmDirectory(resource.zonePath)
        const startEntries = entries.length
        await this.knowledgeEntries(topic, query, limit - documents.length, entries, unavailable, budget)
        if (resource && directory && entries.slice(startEntries).some(entry => !('readError' in entry))) {
          await this.retainKnowledgeResource(topic, directory, resource)
          entryResources!.push({ topicId: topic.id, resource })
        }
        await this.documentEntries(topic, original, query, limit, entries, documents, unavailable, budget)
      } catch (error) {
        context?.signal?.throwIfAborted()
        if (topicId && !originalConfirmed) throw error
        unavailable.push(issue(error, topic.id))
      }
    }
    context?.signal?.throwIfAborted()
    if (budget.signal.aborted && !budget.stopped) this.stopDiscovery(budget, 'deadline', unavailable, topicId)
  }
  private async listKnowledge(params: TopicParams<'topic.knowledge.ls'>, context?: AgentMuxRpcCallContext): Promise<TopicResult<'topic.knowledge.ls'>> {
    const entries: TopicKnowledgeItem[] = [], documents: TopicKnowledgeDocument[] = [], unavailable: TopicUnavailable[] = []
    const entryResources: TopicKnowledgeEntryResource[] | undefined = params.includeEntryResources ? [] : undefined
    await this.collectKnowledge(params.topicId, null, params.limit ?? 32, entries, documents, unavailable, this.readBudget(context), undefined, context, entryResources)
    return { entries, documents, unavailable, ...(entryResources ? { entryResources } : {}) }
  }
  private async searchKnowledge(params: TopicParams<'topic.knowledge.search'>, context?: AgentMuxRpcCallContext): Promise<TopicResult<'topic.knowledge.search'>> {
    const startedAt = Date.now(), clock = performance.now(), budget = this.readBudget(context)
    const entries: TopicKnowledgeItem[] = [], documents: TopicKnowledgeDocument[] = [], unavailable: TopicUnavailable[] = [], limit = params.limit ?? 32
    let failed = false, failure: unknown
    const entryResources: TopicKnowledgeEntryResource[] | undefined = params.includeEntryResources ? [] : undefined
    try { await this.collectKnowledge(params.topicId, params.query.toLocaleLowerCase(), limit, entries, documents, unavailable, budget, params.spaceId, context, entryResources) }
    catch (error) { failed = true; failure = error; unavailable.push(issue(error, params.topicId)) }
    const cancelled = context?.signal?.aborted === true
    if (cancelled) { budget.stopReason = 'cancelled'; unavailable.push(issue(new AgentMuxError('The caller cancelled this search.', 'TOPIC_SEARCH_CANCELLED'), params.topicId)) }
    const issues: TopicSearchRecord['issues'] = []
    let omittedIssueCount = 0
    for (const { code, source } of unavailable) {
      // Keep exact source identities; a wire-unrepresentable source is an omitted
      // observation, never a truncated path or a reason to lose healthy results.
      if (issues.length >= 32 || !code.length || code.length > 120 || /[\0\r\n]/u.test(code)
        || source !== undefined && (!source.length || source.length > 4096 || /[\0\r\n]/u.test(source))) { omittedIssueCount++; continue }
      issues.push({ code, ...(source ? { source } : {}) })
    }
    const record: TopicSearchRecord = { searchId: mintObjectId(), query: params.query, topicId: params.topicId ?? null, limit,
      ...(params.spaceId ? { spaceId: params.spaceId } : {}),
      startedAt, finishedAt: Math.max(startedAt, Date.now()), durationMs: Math.max(0, Math.round(performance.now() - clock)),
      outcome: cancelled ? 'cancelled' : failed ? 'error' : unavailable.length ? 'partial' : 'complete',
      counters: { topicsVisited: budget.topicsVisited, candidates: budget.candidates, readBytes: budget.readBytes,
        chargedBytes: budget.chargedBytes, unconfirmedReads: budget.unconfirmedReads,
        entryMatches: entries.filter(entry => !('readError' in entry)).length, documentMatches: documents.length },
      stopReason: budget.stopReason, issues, omittedIssueCount }
    const observation: TopicSearchObservation = this.history ? await this.history.record(record)
      : { record, history: 'unavailable', unavailable: [searchHistoryUnavailable()] }
    if (failed) throw failure
    context?.signal?.throwIfAborted()
    return { entries, documents, unavailable, observation, ...(entryResources ? { entryResources } : {}) }
  }
  async call<M extends TopicMethod>(method: M, params: TopicParams<M>, context?: AgentMuxRpcCallContext): Promise<TopicResult<M>> {
    if (!isTopicMethod(method)) throw new AgentMuxError('Choose a registered Topic operation.', 'INVALID_CONTROL_REQUEST')
    const input = parseTopicParams(method, params), p = input as Record<string, unknown>
    if (method !== 'topic.knowledge.search') context?.signal?.throwIfAborted()
    let result: unknown
    switch (method) {
      case 'topic.category.ls': {
        const categories = await this.listCategories()
        result = { categories, unavailable: categories.filter(item => item.readError).map(item => issue(new Error(item.readError!), item.categoryId)) }; break
      }
      case 'topic.category.create': {
        const category = p.categoryId === INBOX_CATEGORY_ID
          ? await this.ensureDefaultCategoryContent(p.title as string)
          : await this.createCategoryContent(p.categoryId as string, p.title as string)
        await this.spatialPort().ensureCategory(category)
        result = { category, diskDurability: 'confirmed' }; break
      }
      case 'topic.category.rename': {
        checkCategoryTitle(p.categoryId as string, p.title as string)
        const category = await this.readCategory(p.categoryId as string), content = await boundedFile(join(category.directoryPath, 'category.md'), 65536)
        const updated = content.replace(/^#\s+.+$/mu, () => `# ${(p.title as string).trim()}`)
        await this.save(category.directoryPath, 'category.md', updated, p.expectedRevision as string)
        const renamed = await this.readCategory(category.categoryId)
        await this.spatialPort().ensureCategory(renamed, 'rename')
        result = { category: renamed, diskDurability: 'confirmed' }; break
      }
      case 'topic.ls': {
        const workspace = this.scope()
        const categories = p.categoryId ? await this.listCategories() : []
        const category = categories.find(item => item.categoryId === p.categoryId)
        if (p.categoryId && (!category || category.readError)) throw new AgentMuxError('The exact Topic Category is unavailable. Existing Topics remain available through topic ls.', 'TOPIC_CATEGORY_UNAVAILABLE')
        const moteView = p.motes as MoteDirectoryView | undefined
        const exactMoteId = moteView ? p.topicId as string | undefined : undefined
        const topics: KnowledgeTopic[] = []
        const unavailable: TopicUnavailable[] = []
        let snapshots: ScratchTopicList = []
        if (exactMoteId) {
          try {
            const snapshot = await this.scratch.read(workspace, exactMoteId)
            if (snapshot) snapshots = [snapshot]
          } catch (error) { unavailable.push(issue(error, exactMoteId)) }
        } else {
          snapshots = await this.scratch.list(workspace)
          for (const message of snapshots.issues ?? [])
            unavailable.push(issue(new AgentMuxError(message, 'TOPIC_SCOPE_UNCONFIRMED')))
        }
        if (p.topicId) snapshots = snapshots.filter(snapshot => snapshot.id === p.topicId)
        if (snapshots.length) {
          let inspect: (snapshot: TopicSpatialIdentity) => TopicSpatialInspection
          try { inspect = await this.spatialPort().readInspection(snapshots, workspace) }
          catch (error) { unavailable.push(issue(error, exactMoteId)); result = { topics, unavailable }; break }
          for (const snapshot of snapshots) {
            try {
              const spatial = inspect(snapshot)
              if (category && !spatial.categorySpaceIds.includes(category.spaceId)) continue
              if (snapshot.readError) unavailable.push(issue(new Error(snapshot.readError), snapshot.id))
              if (moteView) {
                const entry = await this.directorySnapshot(workspace, snapshot, spatial)
                const archiveIssue = moteArchiveIssue(entry)
                for (const message of [entry.motePersonalityIssue, archiveIssue])
                  if (message) unavailable.push(issue(new Error(message), entry.id))
                if (moteView === 'all' ? isMoteDirectoryEntry(entry) : isMoteNewTarget(entry))
                  topics.push({ ...this.topicFact(entry, spatial, workspace), contentKind: 'mote', archiveState: entry.moteArchive?.state ?? 'unknown' })
              } else if (p.topicId && !category || await this.inTopicDirectory(snapshot, spatial)) {
                topics.push(this.topicFact(snapshot, spatial, workspace))
              }
            } catch (error) { unavailable.push(issue(error, snapshot.id)) }
          }
        }
        result = { topics, unavailable }; break
      }
      case 'topic.inspect': {
        const topic = await this.scratch.read(this.scope(), p.topicId as string)
        result = { topic: topic ? this.topicFact(topic, await this.spatialPort().inspect(topic)) : null, unavailable: [] }; break
      }
      case 'topic.promote.inspect':
      case 'topic.promote.apply': {
        this.spatialPort()
        result = { promotion: method === 'topic.promote.apply'
          ? await this.promotion!.apply(p.topicId as string, p.operationId as string)
          : await this.promotion!.inspect(p.topicId as string, p.operationId as string | undefined) }; break
      }
      case 'topic.create': {
        let topic = await this.requireTopic(p.topicId as string, 'create')
        if (topic) {
          const original = await this.spatialPort().inspect(topic)
          if (original.contentKind === 'topic') {
            // Inspection can retain a Home for display when the directory identity is unreadable.
            if (!original.resourceConfirmed || knownTopicContentSpaceId(this.scope(), topic) !== original.contentIdentity)
              throw new AgentMuxError(`The original directory for Topic ${topic.id} could not be confirmed. Restore its address and identity, then retry with the same ID. Existing files and workfaces are kept.`, 'TOPIC_IDENTITY_UNCONFIRMED')
            result = { topic: this.topicFact(topic, original), diskDurability: 'confirmed' }; break
          }
          if (topic.kind !== 'topic' || topic.readError)
            throw new AgentMuxError('The original Topic content is unconfirmed. Repair its original metadata and retry creation with the same ID; its files and work remain available.', 'TOPIC_SCOPE_UNCONFIRMED')
        }
        const spaceId = p.spaceId as string | undefined
        await this.spatialPort().assertNewTopicId(p.topicId as string, spaceId, topic ? knownTopicContentSpaceId(this.scope(), topic) ?? undefined : undefined)
        let destination: TopicDestination
        if (spaceId !== undefined) destination = { spaceId }
        else {
          const category = p.categoryId ? await this.readCategory(p.categoryId as string) : await this.ensureDefaultCategoryContent()
          await this.spatialPort().ensureCategory(category)
          destination = category.categoryId
        }
        // A failed spatial CAS can leave durable content without its Core registration.
        // Ensure the same scaffold without replacing any already authored bytes.
        const originalPath = topic ? scratchTopicPhysicalPath(this.scope(), topic) : undefined
        topic = await this.scratch.ensure(this.scope(), p.topicId as string, p.title as string, undefined, originalPath)
        await this.confirmTopicScaffold(topic)
        const position = await this.spatialPort().ensureTopic(topic, destination)
        result = { topic: this.topicFact(topic, position), diskDurability: 'confirmed' }; break
      }
      case 'topic.move': {
        const topic = await this.requireTopic(p.topicId as string)
        if (!topic) throw new AgentMuxError('The exact Topic does not exist.', 'TOPIC_NOT_FOUND')
        const destination = p.targetSpaceId === undefined ? (await this.readCategory(p.categoryId as string)).categoryId
          : { spaceId: p.targetSpaceId as string }
        const position = await this.spatialPort().moveTopic(topic.id, destination, p.expectedRevision as number)
        result = { topic: this.topicFact(topic, position), previousCategorySpaceIds: position.previousCategorySpaceIds,
          spatialRevision: position.spatialRevision, diskDurability: 'confirmed' }; break
      }
      case 'topic.knowledge.read': {
        const { topicId, entryId, expectedResource, ordinaryTopic } = input as TopicKnowledgeRead
        const { topic, resource, directory } = await this.requireKnowledgeTopic(topicId, expectedResource, ordinaryTopic)
        const entry = topic && resource && directory ? await this.readBoundKnowledge(topic, entryId, directory, resource, ordinaryTopic)
          : topic ? await this.readKnowledge(topic, entryId) : null
        result = { entry, ...(resource ? { resource } : {}) }; break
      }
      case 'topic.knowledge.write': {
        const { expectedRevision, expectedResource, ordinaryTopic, ...authored } = input as TopicKnowledgeWrite
        const { topic, resource, directory: original } = await this.requireKnowledgeTopic(authored.topicId, expectedResource, ordinaryTopic)
        if (!topic) throw new AgentMuxError('Choose an existing exact Topic before saving knowledge.', 'TOPIC_NOT_FOUND')
        const bound = original ? await this.boundKnowledgeDirectory(original, true) : null
        if (original && !bound) throw originalKnowledgeUnavailable()
        const directory = bound?.path ?? await this.knowledgeDirectory(topic, true)
        const saved = { ...authored, updatedAt: Date.now() }, bytes = JSON.stringify(saved) + '\n'
        const fileName = saved.entryId + '.json'
        await this.save(directory, fileName, bytes, expectedRevision, original && bound && resource ? async () => {
          await this.retainKnowledgeResource(topic, original, resource, ordinaryTopic)
          await retainDirectory(bound)
        } : undefined)
        await syncDirectory(original?.path ?? scratchTopicPhysicalPath(this.scope(), topic))
        let entry: TopicKnowledge | null
        try {
          entry = resource && original ? await this.readBoundKnowledge(topic, saved.entryId, original, resource, ordinaryTopic)
            : await this.readKnowledgeFile(topic, saved.entryId, directory)
        } catch {
          throw new AgentMuxError('The original knowledge save could not be confirmed. Check the original entry before deciding.', 'TOPIC_SAVE_UNCONFIRMED')
        }
        if (!entry || entry.revision !== hash(bytes)) throw new AgentMuxError('Knowledge save could not be confirmed. Read this exact entry before deciding; do not automatically repeat the write.', 'TOPIC_SAVE_UNCONFIRMED')
        result = { entry, diskDurability: 'confirmed', ...(resource ? { resource } : {}) }; break
      }
      case 'topic.knowledge.ls': result = await this.listKnowledge(input as TopicParams<'topic.knowledge.ls'>, context); break
      case 'topic.knowledge.search': result = await this.searchKnowledge(input as TopicParams<'topic.knowledge.search'>, context); break
      case 'topic.knowledge.history': result = this.history ? await this.history.read(input as TopicParams<'topic.knowledge.history'>)
        : { records: [], hasMore: false, retention: { maxRecords: TOPIC_SEARCH_HISTORY_MAX_RECORDS,
          maxBytes: TOPIC_SEARCH_HISTORY_MAX_BYTES, prunedRecords: 0 }, unavailable: [searchHistoryUnavailable()] }; break
      case 'topic.migrate.preview': result = await this.spatialPort().migratePreview(); break
      case 'topic.migrate.apply': result = await this.spatialPort().migrateApply(p.expectedRevision as number); break
    }
    return parseTopicResult(method, result, input)
  }
}
