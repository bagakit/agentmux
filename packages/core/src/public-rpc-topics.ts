import { parseProjectLinkParams, parseProjectLinks, type ProjectLinksQuery, type ProjectLinkChange, type ProjectLinks, type ProjectLinkReceipt } from './public-rpc-project-links.js'
export * from './public-rpc-project-links.js'
export * from './project-markdown-sections.js'
import { parseProjectKnowledgeParams, parseProjectKnowledgeResult, type ProjectKnowledgeQuery, type ProjectKnowledgeChange, type ProjectKnowledgeListing, type ProjectKnowledgeReceipt } from './public-rpc-project-knowledge.js'
import { parseProjectTemplateParams, parseProjectTemplateResult, type ProjectTemplateParams, type ProjectTemplateResult } from './public-rpc-project-template.js'
export * from './public-rpc-project-knowledge.js'
export * from './public-rpc-project-template.js'
import { isObjectId } from './object-id.js'
import { AgentMuxError } from './errors.js'
import { rpcRecord } from './rpc-data.js'
import { spaceIdentityString } from './space-reference.js'
import type { AgentMuxRpcCallContext } from './public-rpc-service.js'
import { parseFileReadParams, type FileReadParams, type FileReadResource } from './public-rpc-files.js'
import {
  isProjectTopic,
  projectTopicZoneId,
  type ArchiveProjectTopic,
  type DeleteProjectTopic,
  type ProjectTopicMutationReceipt,
  type RenameProjectTopic,
  type TransferProjectTopic
} from './project-topic.js'

/** Host content identities; category membership and conversations remain Core spatial facts. */
export type TopicCategory = {
  categoryId: string; hostId: string; spaceId: string; directoryPath: string;
  title: string; revision: string | null; readError?: string
}
export type KnowledgeTopic = {
  topicId: string; hostId: string; zoneId: string; directoryPath: string;
  workspaceId?: string; contentIdentity?: string;
  title: string; summary: string; categorySpaceIds: string[]; chatIds: string[];
  /** Membership can include references. Only the owner may manage a Topic. */
  ownerSpaceId?: string | null; projectSpaceIds?: string[];
  spatialRevision: number; contentKind?: 'topic' | 'mote'; readError?: string
  archiveState?: 'active' | 'archived' | 'unknown'
}
/** One original promotion; partial receipts retain its explicit continuation identity. */
export type TopicPromotionReceipt = {
  operationId: string; topicId: string; state: 'complete' | 'partial';
  stage: 'personality' | 'directory' | 'spatial' | 'complete';
  topic: KnowledgeTopic | null; moteSpaceId: string | null;
  unavailable: TopicUnavailable[]; diskDurability: 'confirmed' | 'unconfirmed'
}
export type TopicUnavailable = { code: string; message: string; recovery: string; source?: string }
export type TopicMigrationPreview = {
  spatialRevision: number;
  topics: Array<{ topicId: string; sourceSpaceId: string; zoneId: string; categorySpaceId: string }>;
  category: TopicCategory; required: boolean; unavailable: TopicUnavailable[]
}
export type TopicMigrationReceipt = {
  spatialRevision: number; backupPath: string | null; migratedTopicIds: string[]; diskDurability: 'confirmed'
}
export type TopicKnowledgeSource =
  | { kind: 'topic'; topicId: string; chatId?: string; threadId?: string }
  | { kind: 'file'; hostId: string; path: string; projectId?: string; revision?: string }
  | { kind: 'note'; noteId: string; blockId?: string }
  | { kind: 'notebook'; notebookId: string }
  | { kind: 'survey'; zoneId: string; tabId?: string; regionId?: string }
  | { kind: 'space'; zoneId: string; tabId?: string; regionId?: string }
  | { kind: 'url'; url: string }
export type TopicKnowledge = {
  topicId: string; entryId: string; title: string; content: string;
  form: 'reference' | 'derived'; certainty: 'fact' | 'inference' | 'proposal' | 'decision';
  sources: TopicKnowledgeSource[]; scope?: string; revision: string; updatedAt: number
}
export type TopicKnowledgeItem = TopicKnowledge | { topicId: string; entryId: string; readError: string }
/** An original document locator, never a generated or classified knowledge entry. */
export type TopicKnowledgeDocument = {
  topicId: string; target: FileReadParams; title: string;
  snippet: string | null; revision: string | null; readScope: 'name' | 'full'
}
/** The original resource observed when opening a knowledge draft. */
export type TopicKnowledgeResource = Pick<FileReadResource, 'hostId' | 'workspaceId' | 'workspacePath' | 'zoneId' | 'zonePath'>
export type TopicKnowledgeEntryResource = { topicId: string; resource: TopicKnowledgeResource }
export type TopicKnowledgeListing = {
  entries: TopicKnowledgeItem[]; documents: TopicKnowledgeDocument[]; unavailable: TopicUnavailable[]
  entryResources?: TopicKnowledgeEntryResource[]
}
/** A consumer bound to an ordinary Topic must not follow a promotion into a Mote. */
type KnowledgeTarget = { expectedResource?: TopicKnowledgeResource; ordinaryTopic?: true }
export type TopicKnowledgeRead = KnowledgeTarget & { topicId: string; entryId: string }
export type TopicKnowledgeWrite = Omit<TopicKnowledge, 'revision' | 'updatedAt'> & KnowledgeTarget & { expectedRevision: string | null }

export function sameTopicKnowledgeResource(left: TopicKnowledgeResource, right: TopicKnowledgeResource): boolean {
  return left.hostId === right.hostId && left.workspaceId === right.workspaceId && left.workspacePath === right.workspacePath &&
    left.zoneId === right.zoneId && left.zonePath === right.zonePath
}
/** An executed query observation; no source body, snippet or inferred knowledge. */
export type TopicSearchRecord = {
  searchId: string; query: string; spaceId?: string; topicId: string | null; limit: number;
  startedAt: number; finishedAt: number; durationMs: number;
  outcome: 'complete' | 'partial' | 'cancelled' | 'error';
  counters: { topicsVisited: number; candidates: number; readBytes: number; chargedBytes: number;
    unconfirmedReads: number; entryMatches: number; documentMatches: number };
  stopReason: 'result-limit' | 'candidate-limit' | 'byte-limit' | 'deadline' | 'cancelled' | null;
  issues: Array<{ code: string; source?: string }>; omittedIssueCount: number
}
export type TopicSearchObservation = { record: TopicSearchRecord; history: 'saved' | 'unavailable'; unavailable: TopicUnavailable[] }
export type TopicSearchHistory = { records: TopicSearchRecord[]; hasMore: boolean;
  retention: { maxRecords: number; maxBytes: number; prunedRecords: number }; unavailable: TopicUnavailable[] }
export type TopicParameterMap = {
  'space.project-topic.rename': RenameProjectTopic
  'space.project-topic.archive': ArchiveProjectTopic
  'space.project-topic.transfer': TransferProjectTopic
  'space.project-topic.delete': DeleteProjectTopic
  'topic.project.links': ProjectLinksQuery
  'topic.project.link': ProjectLinkChange
  'topic.knowledge.project': ProjectKnowledgeQuery
  'topic.knowledge.source': ProjectKnowledgeChange
  'topic.knowledge.template': ProjectTemplateParams
  'topic.category.ls': Record<string, never>
  'topic.category.create': { categoryId: string; title: string }
  'topic.category.rename': { categoryId: string; title: string; expectedRevision: string }
  'topic.ls': { categoryId?: string; topicId?: string; motes?: 'all' | 'new-targets' }
  'topic.inspect': { topicId: string }
  'topic.create': { topicId: string; title: string } & (
    { spaceId: string; categoryId?: never } | { categoryId?: string; spaceId?: never }
  )
  'topic.promote.apply': { topicId: string; operationId: string }
  'topic.promote.inspect': { topicId: string; operationId?: string }
  'topic.move': { topicId: string; expectedRevision: number } & (
    { targetSpaceId: string; categoryId?: never } | { categoryId: string; targetSpaceId?: never }
  )
  'topic.migrate.preview': Record<string, never>
  'topic.migrate.apply': { expectedRevision: number }
  'topic.knowledge.ls': { topicId: string; limit?: number; includeEntryResources?: true }
  'topic.knowledge.search': { topicId?: string; query: string; limit?: number; includeEntryResources?: true } & (
    { spaceId?: string; categorySpaceId?: never } | { categorySpaceId: string; spaceId?: never }
  )
  'topic.knowledge.history': { spaceId?: string; topicId?: string; query?: string; searchId?: string; limit?: number }
  'topic.knowledge.read': TopicKnowledgeRead
  'topic.knowledge.write': TopicKnowledgeWrite
}
export type TopicResultMap = {
  'space.project-topic.rename': ProjectTopicMutationReceipt
  'space.project-topic.archive': ProjectTopicMutationReceipt
  'space.project-topic.transfer': ProjectTopicMutationReceipt
  'space.project-topic.delete': ProjectTopicMutationReceipt
  'topic.project.links': ProjectLinks
  'topic.project.link': ProjectLinkReceipt
  'topic.knowledge.project': ProjectKnowledgeListing
  'topic.knowledge.source': ProjectKnowledgeReceipt
  'topic.knowledge.template': ProjectTemplateResult
  'topic.category.ls': { categories: TopicCategory[]; unavailable: TopicUnavailable[] }
  'topic.category.create': { category: TopicCategory; diskDurability: 'confirmed' }
  'topic.category.rename': { category: TopicCategory; diskDurability: 'confirmed' }
  'topic.ls': { topics: KnowledgeTopic[]; unavailable: TopicUnavailable[] }
  'topic.inspect': { topic: KnowledgeTopic | null; unavailable: TopicUnavailable[] }
  'topic.create': { topic: KnowledgeTopic; diskDurability: 'confirmed' }
  'topic.promote.apply': { promotion: TopicPromotionReceipt }
  'topic.promote.inspect': { promotion: TopicPromotionReceipt | null }
  'topic.move': { topic: KnowledgeTopic; previousCategorySpaceIds: string[]; spatialRevision: number; diskDurability: 'confirmed' }
  'topic.migrate.preview': TopicMigrationPreview
  'topic.migrate.apply': TopicMigrationReceipt
  'topic.knowledge.ls': TopicKnowledgeListing
  'topic.knowledge.search': TopicKnowledgeListing & { observation: TopicSearchObservation }
  'topic.knowledge.history': TopicSearchHistory
  'topic.knowledge.read': { entry: TopicKnowledge | null; resource?: TopicKnowledgeResource }
  'topic.knowledge.write': { entry: TopicKnowledge; diskDurability: 'confirmed'; resource?: TopicKnowledgeResource }
}
export type TopicMethod = keyof TopicParameterMap
export type TopicParams<M extends TopicMethod> = TopicParameterMap[M]
export type TopicResult<M extends TopicMethod> = TopicResultMap[M]
export interface AgentMuxRpcTopicsOwner {
  call<M extends TopicMethod>(method: M, params: TopicParams<M>, context?: AgentMuxRpcCallContext): Promise<TopicResult<M>>
}
export const AGENTMUX_RPC_TOPIC_METHODS = {
  'space.project-topic.rename': 'long',
  'space.project-topic.archive': 'long',
  'space.project-topic.transfer': 'long',
  'space.project-topic.delete': 'long',
  'topic.project.links': 'short',
  'topic.project.link': 'long',
  'topic.knowledge.project': 'long',
  'topic.knowledge.source': 'long',
  'topic.knowledge.template': 'long',
  'topic.category.ls': 'short', 'topic.category.create': 'long', 'topic.category.rename': 'long',
  'topic.ls': 'long', 'topic.inspect': 'short', 'topic.create': 'long', 'topic.move': 'long',
  'topic.promote.apply': 'long', 'topic.promote.inspect': 'short',
  'topic.migrate.preview': 'long', 'topic.migrate.apply': 'long',
  'topic.knowledge.ls': 'long', 'topic.knowledge.search': 'long', 'topic.knowledge.history': 'short', 'topic.knowledge.read': 'short', 'topic.knowledge.write': 'long'
} as const satisfies Record<TopicMethod, 'short' | 'long'>
export function isTopicMethod(value: unknown): value is TopicMethod {
  return typeof value === 'string' && Object.hasOwn(AGENTMUX_RPC_TOPIC_METHODS, value)
}
function invalid(message: string, code = 'INVALID_CONTROL_REQUEST'): never { throw new AgentMuxError(message, code) }
function string(value: unknown, code: string, max = 4096): asserts value is string {
  if (typeof value !== 'string' || !value.length || value.length > max || /[\0\r\n]/u.test(value)) invalid('Topic identity or text is invalid.', code)
}
function categoryId(value: unknown, code: string): void {
  if (!isObjectId(value) && (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(value))) invalid('An exact stored Topic object ID is required.', code)
}
function topicId(value: unknown, code: string): void {
  if (!isObjectId(value) && (typeof value !== 'string' || !/^(launcher|session|view):[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u.test(value))) invalid('An exact Topic identity is required.', code)
}
function count(value: unknown, code: string): void {
  if (!Number.isSafeInteger(value) || (value as number) < 0) invalid('Topic spatial revision is invalid.', code)
}
function title(value: unknown, code: string): void {
  string(value, code, 120)
  if (!value.trim()) invalid('Topic title cannot be empty.', code)
}
function revision(value: unknown, code: string, nullable = false): void {
  if (nullable && value === null) return
  if (typeof value !== 'string' || !/^sha256:[0-9a-f]{64}$/u.test(value)) invalid('An exact content revision is required.', code)
}
function stringArray(value: unknown, code: string): asserts value is string[] {
  if (!Array.isArray(value) || value.length > 10000) invalid('Topic identifiers must be a bounded array.', code)
  value.forEach(item => string(item, code))
  if (new Set(value).size !== value.length) invalid('Topic identifiers cannot repeat.', code)
}
export function parseTopicCategory(value: unknown): TopicCategory {
  const code = 'CONTROL_PROTOCOL_ERROR', p = rpcRecord(value, ['categoryId','hostId','spaceId','directoryPath','title','revision','readError'], code)
  categoryId(p.categoryId, code); string(p.hostId, code); string(p.spaceId, code); string(p.directoryPath, code); title(p.title, code); revision(p.revision, code, true)
  if (p.readError !== undefined) string(p.readError, code)
  return p as TopicCategory
}
function parseTopic(value: unknown): KnowledgeTopic {
  const code = 'CONTROL_PROTOCOL_ERROR', p = rpcRecord(value, ['topicId','hostId','zoneId','directoryPath','title','summary','categorySpaceIds','ownerSpaceId','projectSpaceIds','chatIds','spatialRevision','contentKind','workspaceId','contentIdentity','readError','archiveState'], code)
  topicId(p.topicId, code); string(p.hostId, code); string(p.zoneId, code); string(p.directoryPath, code); string(p.title, code)
  if (typeof p.summary !== 'string') invalid('Topic summary is invalid.', code)
  if (p.projectSpaceIds !== undefined) {
    if (!Array.isArray(p.projectSpaceIds) || p.projectSpaceIds.length > 10000)
      invalid('Topic project membership must be a bounded array.', code)
    for (const spaceId of p.projectSpaceIds) spaceIdentityString(spaceId, 'Topic Project', code)
  }
  if (p.ownerSpaceId !== undefined && p.ownerSpaceId !== null) {
    const owner = spaceIdentityString(p.ownerSpaceId, 'Topic owner', code)
    if (p.projectSpaceIds !== undefined && !p.projectSpaceIds.includes(owner)) invalid('Topic owner is outside its projects.', code)
  }
  stringArray(p.categorySpaceIds, code); stringArray(p.chatIds, code); count(p.spatialRevision, code)
  if (p.readError !== undefined) string(p.readError, code)
  if (p.workspaceId !== undefined) string(p.workspaceId, code)
  if (p.contentIdentity !== undefined) string(p.contentIdentity, code)
  if (p.contentKind !== undefined && p.contentKind !== 'topic' && p.contentKind !== 'mote') invalid('The original content kind is invalid.', code)
  if (p.archiveState !== undefined && (p.contentKind !== 'mote' || typeof p.archiveState !== 'string' || !['active', 'archived', 'unknown'].includes(p.archiveState))) invalid('The original Mote archive state is invalid.', code)
  return p as KnowledgeTopic
}
function unavailable(value: unknown): void {
  const code = 'CONTROL_PROTOCOL_ERROR'
  if (!Array.isArray(value)) invalid('Topic unavailable facts must be an array.', code)
  for (const item of value) {
    const p = rpcRecord(item, ['code','message','recovery','source'], code)
    for (const key of ['code','message','recovery']) string(p[key], code)
    if (p.source !== undefined) string(p.source, code)
  }
}
export function parseTopicSearchRecord(value: unknown): TopicSearchRecord {
  const code = 'CONTROL_PROTOCOL_ERROR'
  const p = rpcRecord(value, ['searchId','query','spaceId','topicId','limit','startedAt','finishedAt','durationMs','outcome','counters','stopReason','issues','omittedIssueCount'], code)
  categoryId(p.searchId, code); string(p.query, code)
  if (p.spaceId !== undefined) spaceIdentityString(p.spaceId, 'Knowledge Project', code)
  if (!(p.query as string).trim()) invalid('A recorded query must be nonempty.', code)
  if (p.topicId !== null) topicId(p.topicId, code)
  if (!Number.isSafeInteger(p.limit) || (p.limit as number) < 1 || (p.limit as number) > 100) invalid('Recorded search limit is invalid.', code)
  for (const key of ['startedAt','finishedAt','durationMs','omittedIssueCount']) count(p[key], code)
  if ((p.finishedAt as number) < (p.startedAt as number)) invalid('Search timestamps are reversed.', code)
  if (typeof p.outcome !== 'string' || !['complete','partial','cancelled','error'].includes(p.outcome)) invalid('Search outcome is unconfirmed.', code)
  if (p.stopReason !== null && (typeof p.stopReason !== 'string' || !['result-limit','candidate-limit','byte-limit','deadline','cancelled'].includes(p.stopReason))) invalid('Search stop reason is invalid.', code)
  const c = rpcRecord(p.counters, ['topicsVisited','candidates','readBytes','chargedBytes','unconfirmedReads','entryMatches','documentMatches'], code)
  for (const key of ['topicsVisited','candidates','readBytes','chargedBytes','unconfirmedReads','entryMatches','documentMatches']) count(c[key], code)
  if ((c.readBytes as number) > (c.chargedBytes as number) || (c.unconfirmedReads as number) > (c.candidates as number)
    || (c.entryMatches as number) + (c.documentMatches as number) > (p.limit as number)
    || (c.entryMatches as number) + (c.documentMatches as number) > (c.candidates as number)
    || (c.chargedBytes as number) > 0 && c.candidates === 0
    || (c.candidates as number) > 0 && c.topicsVisited === 0
    || c.unconfirmedReads === 0 && c.chargedBytes !== c.readBytes
    || p.topicId !== null && (c.topicsVisited as number) > 1) invalid('Search counters contradict their scope.', code)
  if (!Array.isArray(p.issues) || p.issues.length > 32) invalid('Search issues must be bounded.', code)
  for (const value of p.issues) {
    const item = rpcRecord(value, ['code','source'], code); string(item.code, code, 120)
    if (item.source !== undefined) string(item.source, code)
  }
  const hasIssues = p.issues.length > 0 || (p.omittedIssueCount as number) > 0
  if (p.outcome === 'complete' && (hasIssues || p.stopReason !== null)
    || p.outcome === 'partial' && !hasIssues
    || (p.outcome === 'error' || p.outcome === 'cancelled') && !hasIssues
    || p.outcome === 'cancelled' && p.stopReason !== 'cancelled'
    || p.stopReason === 'cancelled' && p.outcome !== 'cancelled') invalid('Search outcome contradicts its completion facts.', code)
  return p as TopicSearchRecord
}
function searchObservation(value: unknown, input: Record<string, unknown>, entries: TopicKnowledgeItem[], documents: unknown[], issues: unknown[]): void {
  const code = 'CONTROL_PROTOCOL_ERROR', p = rpcRecord(value, ['record','history','unavailable'], code)
  const record = parseTopicSearchRecord(p.record)
  if (record.spaceId !== (input.spaceId ?? input.categorySpaceId)
    || record.query !== input.query || record.topicId !== (input.topicId ?? null) || record.limit !== (input.limit ?? 32)
    || record.counters.entryMatches !== entries.filter(entry => !('readError' in entry)).length
    || record.counters.documentMatches !== documents.length || record.outcome !== (issues.length ? 'partial' : 'complete'))
    invalid('Search observation belongs to another query or result.', code)
  unavailable(p.unavailable)
  if (p.history !== 'saved' && p.history !== 'unavailable' || p.history === 'saved' && (p.unavailable as unknown[]).length
    || p.history === 'unavailable' && !(p.unavailable as unknown[]).length) invalid('Search persistence is unconfirmed.', code)
}
const knowledgeFields = ['topicId','entryId','title','content','form','certainty','sources','scope'] as const
function knowledgePayload(p: Record<string, unknown>, code: string): void {
  topicId(p.topicId, code); categoryId(p.entryId, code); title(p.title, code)
  if (typeof p.content !== 'string' || p.content.includes('\0') || new TextEncoder().encode(p.content).byteLength > 128 * 1024)
    invalid('Knowledge content must be bounded UTF-8 text.', code)
  if (p.form !== 'reference' && p.form !== 'derived' || !['fact','inference','proposal','decision'].includes(String(p.certainty))) invalid('Knowledge form or certainty is invalid.', code)
  if (!Array.isArray(p.sources) || p.sources.length > 16 || p.form === 'reference' && p.sources.length === 0) invalid('Knowledge references require bounded original sources.', code)
  for (const value of p.sources as unknown[]) {
    const source = rpcRecord(value, undefined, code)
    const fields = source.kind === 'topic' ? ['kind','topicId','chatId','threadId'] : source.kind === 'file' ? ['kind','hostId','path','projectId','revision']
      : source.kind === 'note' ? ['kind','noteId','blockId'] : source.kind === 'notebook' ? ['kind','notebookId']
      : source.kind === 'survey' || source.kind === 'space' ? ['kind','zoneId','tabId','regionId'] : source.kind === 'url' ? ['kind','url'] : null
    if (!fields) invalid('Choose an original typed knowledge source.', code)
    rpcRecord(source, fields, code)
    const required = source.kind === 'topic' ? ['topicId'] : source.kind === 'file' ? ['hostId','path'] : source.kind === 'note' ? ['noteId'] : source.kind === 'notebook' ? ['notebookId'] : source.kind === 'survey' || source.kind === 'space' ? ['zoneId'] : ['url']
    for (const key of required) string(source[key], code)
    for (const key of fields) if (key !== 'kind' && source[key] !== undefined) string(source[key], code)
    if (source.kind === 'topic') topicId(source.topicId, code)
    if (source.kind === 'url') { try { new URL(source.url as string) } catch { invalid('The original source URL is invalid.', code) } }
  }
  if (p.scope !== undefined && (typeof p.scope !== 'string' || !p.scope.length || p.scope.length > 4096 || /[\0\r\n]/u.test(p.scope))) {
    invalid('Applies to must be text of at most 4096 characters.', code)
  }
}
export function parseTopicKnowledge(value: unknown): TopicKnowledge {
  const code = 'CONTROL_PROTOCOL_ERROR', p = rpcRecord(value, [...knowledgeFields,'revision','updatedAt'], code)
  knowledgePayload(p, code); revision(p.revision, code); count(p.updatedAt, code)
  return p as TopicKnowledge
}
function knowledgeItem(value: unknown): TopicKnowledgeItem {
  const p = rpcRecord(value, undefined, 'CONTROL_PROTOCOL_ERROR')
  if (Object.hasOwn(p, 'readError')) {
    rpcRecord(p, ['topicId','entryId','readError'], 'CONTROL_PROTOCOL_ERROR')
    topicId(p.topicId, 'CONTROL_PROTOCOL_ERROR'); categoryId(p.entryId, 'CONTROL_PROTOCOL_ERROR'); string(p.readError, 'CONTROL_PROTOCOL_ERROR')
    return p as { topicId: string; entryId: string; readError: string }
  }
  return parseTopicKnowledge(p)
}
export function parseTopicKnowledgeResource(value: unknown, code = 'INVALID_CONTROL_REQUEST'): TopicKnowledgeResource {
  const resource = rpcRecord(value, ['hostId', 'workspaceId', 'workspacePath', 'zoneId', 'zonePath'], code)
  for (const key of ['hostId', 'workspaceId', 'zoneId']) string(resource[key], code)
  for (const key of ['workspacePath', 'zonePath']) string(resource[key], code, 16384)
  return resource as TopicKnowledgeResource
}
const PARAM_FIELDS: Record<TopicMethod, readonly string[]> = {
  'space.project-topic.rename': ['spaceId','topicId','title','expectedRevision'],
  'space.project-topic.archive': ['spaceId','topicId','archived','confirmation','expectedRevision'],
  'space.project-topic.transfer': ['spaceId','topicId','targetSpaceId','confirmation','expectedRevision'],
  'space.project-topic.delete': ['spaceId','topicId','confirmation','expectedRevision'],
  'topic.project.links': [],
  'topic.project.link': [],
  'topic.knowledge.project': [],
  'topic.knowledge.source': [],
  'topic.knowledge.template': [],
  'topic.category.ls': [], 'topic.category.create': ['categoryId','title'],
  'topic.category.rename': ['categoryId','title','expectedRevision'], 'topic.ls': ['categoryId','topicId','motes'],
  'topic.inspect': ['topicId'], 'topic.create': ['topicId','title','categoryId','spaceId'],
  'topic.promote.apply': ['topicId','operationId'], 'topic.promote.inspect': ['topicId','operationId'],
  'topic.move': ['topicId','categoryId','targetSpaceId','expectedRevision'], 'topic.migrate.preview': [], 'topic.migrate.apply': ['expectedRevision'],
  'topic.knowledge.ls': ['topicId','limit','includeEntryResources'], 'topic.knowledge.search': ['topicId','query','limit','includeEntryResources','spaceId','categorySpaceId'],
  'topic.knowledge.history': ['spaceId','topicId','query','searchId','limit'],
  'topic.knowledge.read': ['topicId','entryId','expectedResource','ordinaryTopic'], 'topic.knowledge.write': [...knowledgeFields,'expectedRevision','expectedResource','ordinaryTopic']
}
export function parseTopicParams<M extends TopicMethod>(method: M, value: unknown): TopicParams<M> {
  if (method === 'space.project-topic.rename' || method === 'space.project-topic.archive' ||
      method === 'space.project-topic.transfer' || method === 'space.project-topic.delete') {
    const p = rpcRecord(value, PARAM_FIELDS[method]), code = 'INVALID_CONTROL_REQUEST'
    string(p.spaceId, code); if (!isObjectId(p.topicId)) invalid('An exact project Topic identity is required.', code)
    count(p.expectedRevision, code)
    if (method === 'space.project-topic.rename') title(p.title, code)
    if (method === 'space.project-topic.archive') {
      if (typeof p.archived !== 'boolean' || p.confirmation !== 'archive') invalid('Archiving a Project Topic requires explicit confirmation.', code)
    }
    if (method === 'space.project-topic.transfer') {
      string(p.targetSpaceId, code)
      if (p.confirmation !== 'transfer') invalid('Transferring a Project Topic requires explicit confirmation.', code)
    }
    if (method === 'space.project-topic.delete' && p.confirmation !== 'delete')
      invalid('Deleting a Project Topic requires explicit confirmation.', code)
    return p as TopicParams<M>
  }
  if (method === 'topic.project.links' || method === 'topic.project.link') return parseProjectLinkParams(value, method === 'topic.project.link') as TopicParams<M>
  if (method === 'topic.knowledge.template') return parseProjectTemplateParams(value) as TopicParams<M>
  if (method === 'topic.knowledge.project' || method === 'topic.knowledge.source')
    return parseProjectKnowledgeParams(value, method === 'topic.knowledge.source') as TopicParams<M>
  const p = rpcRecord(value, PARAM_FIELDS[method]), code = 'INVALID_CONTROL_REQUEST'
  if (method !== 'topic.ls' && method !== 'topic.knowledge.search' && method !== 'topic.knowledge.history' && PARAM_FIELDS[method].includes('topicId')) topicId(p.topicId, code)
  if ((method === 'topic.ls' || method === 'topic.knowledge.search' || method === 'topic.knowledge.history') && p.topicId !== undefined) topicId(p.topicId, code)
  if (method === 'topic.knowledge.search' || method === 'topic.knowledge.history') {
    if (p.spaceId !== undefined && p.categorySpaceId !== undefined) invalid('Choose one knowledge Project.', code)
    if (p.spaceId !== undefined || p.categorySpaceId !== undefined)
      spaceIdentityString(p.spaceId === undefined ? p.categorySpaceId : p.spaceId, 'Knowledge Project', code)
  }
  if (method === 'topic.ls' && p.motes !== undefined && p.motes !== 'all' && p.motes !== 'new-targets') invalid('Choose all or new-targets for the Mote directory.', code)
  if (p.categoryId !== undefined || method === 'topic.category.create' || method === 'topic.category.rename') categoryId(p.categoryId, code)
  if (method === 'topic.create' || method === 'topic.move') {
    const target = method === 'topic.create' ? p.spaceId : p.targetSpaceId
    if (target !== undefined) {
      spaceIdentityString(target, 'Topic Project', code)
      if (p.categoryId !== undefined) invalid('Specify one Project or one legacy category.', code)
    } else if (method === 'topic.move' && p.categoryId === undefined) invalid('Moving a Topic requires a destination Project.', code)
  }
  if (PARAM_FIELDS[method].includes('title')) title(p.title, code)
  if (method === 'topic.category.rename') revision(p.expectedRevision, code)
  if (method === 'topic.move' || method === 'topic.migrate.apply') count(p.expectedRevision, code)
  if (method === 'topic.knowledge.write') { knowledgePayload(p, code); revision(p.expectedRevision, code, true) }
  if (method === 'topic.knowledge.read') categoryId(p.entryId, code)
  if (p.ordinaryTopic !== undefined && (p.ordinaryTopic !== true || method === 'topic.knowledge.write' && !p.expectedResource))
    invalid('An ordinary Topic write requires its original resource from the exact read.', code)
  if (p.includeEntryResources !== undefined && p.includeEntryResources !== true) invalid('Entry resource discovery must be explicitly requested.', code)
  if ((method === 'topic.knowledge.read' || method === 'topic.knowledge.write') && p.expectedResource !== undefined) parseTopicKnowledgeResource(p.expectedResource, code)
  if (method === 'topic.knowledge.search') { string(p.query, code, 4096); if (!(p.query as string).trim()) invalid('Choose a nonempty knowledge query.', code) }
  if (method === 'topic.knowledge.history') {
    if (p.query !== undefined) { string(p.query, code); if (!(p.query as string).trim()) invalid('Choose a nonempty query filter.', code) }
    if (p.searchId !== undefined) categoryId(p.searchId, code)
  }
  if (method === 'topic.promote.apply' || method === 'topic.promote.inspect' && p.operationId !== undefined) categoryId(p.operationId, code)
  if (p.limit !== undefined && (!Number.isSafeInteger(p.limit) || (p.limit as number) < 1 || (p.limit as number) > 100)) invalid('Knowledge limit must be between 1 and 100.', code)
  if (method === 'topic.knowledge.search' && p.categorySpaceId !== undefined) {
    const { categorySpaceId, ...query } = p
    return { ...query, spaceId: categorySpaceId } as TopicParams<M>
  }
  return p as TopicParams<M>
}
export function parseTopicResult<M extends TopicMethod>(method: M, value: unknown, params: TopicParams<M>): TopicResult<M> {
  const code = 'CONTROL_PROTOCOL_ERROR', input = params as Record<string, unknown>
  if (method === 'space.project-topic.rename' || method === 'space.project-topic.archive' ||
      method === 'space.project-topic.transfer' || method === 'space.project-topic.delete') {
    const p = rpcRecord(value, ['topicId','zoneId','title','spaceId','state','previousSpaceId','revision','diskDurability'], code)
    const transfer = method === 'space.project-topic.transfer'
    const stateMatches = method === 'space.project-topic.delete' ? p.state === 'deleted'
      : method === 'space.project-topic.archive' ? p.state === (input.archived ? 'archived' : 'active')
      : p.state === 'active' || p.state === 'archived'
    const topic = { topicId: p.topicId, title: p.title }
    if (!isProjectTopic(topic) || topic.topicId !== input.topicId || p.zoneId !== projectTopicZoneId(topic.topicId) ||
        method === 'space.project-topic.rename' && topic.title !== input.title || !stateMatches ||
        p.spaceId !== (transfer ? input.targetSpaceId : input.spaceId) || transfer && p.spaceId === input.spaceId ||
        p.previousSpaceId !== (transfer ? input.spaceId : undefined) ||
        !Number.isSafeInteger(p.revision) || p.revision !== (input.expectedRevision as number) + 1 || p.diskDurability !== 'confirmed')
      invalid('The lifecycle receipt does not confirm this Project Topic change. Inspect the original Space before retrying.', code)
    return p as TopicResult<M>
  }
  if (method === 'topic.project.links' || method === 'topic.project.link') return parseProjectLinks(value, params as ProjectLinksQuery | ProjectLinkChange) as TopicResult<M>
  if (method === 'topic.knowledge.template') return parseProjectTemplateResult(value, params as ProjectTemplateParams) as TopicResult<M>
  if (method === 'topic.knowledge.project' || method === 'topic.knowledge.source')
    return parseProjectKnowledgeResult(value, params as ProjectKnowledgeQuery | ProjectKnowledgeChange) as TopicResult<M>
  const fields = method === 'topic.category.ls' ? ['categories','unavailable']
    : method === 'topic.category.create' || method === 'topic.category.rename' ? ['category','diskDurability']
    : method === 'topic.ls' ? ['topics','unavailable'] : method === 'topic.inspect' ? ['topic','unavailable']
    : method === 'topic.promote.apply' || method === 'topic.promote.inspect' ? ['promotion']
    : method === 'topic.create' ? ['topic','diskDurability']
    : method === 'topic.move' ? ['topic','previousCategorySpaceIds','spatialRevision','diskDurability']
    : method === 'topic.migrate.preview' ? ['spatialRevision','topics','category','required','unavailable']
    : method === 'topic.knowledge.ls' ? ['entries','documents','unavailable','entryResources']
    : method === 'topic.knowledge.search' ? ['entries','documents','unavailable','observation','entryResources']
    : method === 'topic.knowledge.history' ? ['records','hasMore','retention','unavailable']
    : method === 'topic.knowledge.read' ? ['entry','resource'] : method === 'topic.knowledge.write' ? ['entry','diskDurability','resource']
    : ['spatialRevision','backupPath','migratedTopicIds','diskDurability']
  const p = rpcRecord(value, fields, code)
  if (p.diskDurability !== undefined && p.diskDurability !== 'confirmed') invalid('Topic save is not confirmed.', code)
  if (fields.includes('diskDurability') && p.diskDurability !== 'confirmed') invalid('Topic save receipt is missing.', code)
  if (fields.includes('unavailable')) unavailable(p.unavailable)
  if (method === 'topic.category.ls') {
    if (!Array.isArray(p.categories)) invalid('Topic categories must be an array.', code)
    p.categories.forEach(parseTopicCategory)
  } else if (method === 'topic.category.create' || method === 'topic.category.rename') {
    if (parseTopicCategory(p.category).categoryId !== input.categoryId) invalid('Another Topic Category was returned.', code)
  } else if (method === 'topic.promote.apply' || method === 'topic.promote.inspect') {
    if (p.promotion === null && method === 'topic.promote.inspect') return p as TopicResult<M>
    const receipt = rpcRecord(p.promotion, ['operationId','topicId','state','stage','topic','moteSpaceId','unavailable','diskDurability'], code)
    categoryId(receipt.operationId, code); topicId(receipt.topicId, code); unavailable(receipt.unavailable)
    if (receipt.topicId !== input.topicId || input.operationId !== undefined && receipt.operationId !== input.operationId) invalid('Another promotion operation was returned.', code)
    if (receipt.state !== 'complete' && receipt.state !== 'partial' || !['personality','directory','spatial','complete'].includes(String(receipt.stage))) invalid('The promotion state is unconfirmed.', code)
    if (receipt.diskDurability !== 'confirmed' && receipt.diskDurability !== 'unconfirmed') invalid('Promotion persistence is unconfirmed.', code)
    if (receipt.topic !== null && parseTopic(receipt.topic).topicId !== input.topicId) invalid('Another promoted Topic was returned.', code)
    if (receipt.moteSpaceId !== null) string(receipt.moteSpaceId, code)
    if (receipt.state === 'complete' && (receipt.stage !== 'complete' || receipt.diskDurability !== 'confirmed' || receipt.topic === null || !receipt.moteSpaceId || (receipt.unavailable as unknown[]).length)) invalid('Promotion completion lacks confirmed original facts.', code)
  } else if (method === 'topic.ls') {
    if (!Array.isArray(p.topics)) invalid('Topics must be an array.', code)
    p.topics.forEach(item => {
      const topic = parseTopic(item)
      if (input.topicId !== undefined && topic.topicId !== input.topicId) invalid('Another Topic was returned.', code)
      if (input.motes && (topic.contentKind !== 'mote' || !topic.archiveState || input.motes === 'new-targets' && topic.archiveState === 'archived'))
        invalid('Another Mote directory view was returned.', code)
    })
  } else if (method === 'topic.inspect' || method === 'topic.create' || method === 'topic.move') {
    if (p.topic !== null || method !== 'topic.inspect') {
      const topic = parseTopic(p.topic)
      if (topic.topicId !== input.topicId) invalid('Another Topic was returned.', code)
      if (method === 'topic.move' && input.targetSpaceId !== undefined && topic.ownerSpaceId !== input.targetSpaceId)
        invalid('The Topic did not move to the requested Project.', code)
    }
    if (method === 'topic.move') { stringArray(p.previousCategorySpaceIds, code); count(p.spatialRevision, code) }
  } else if (method === 'topic.migrate.preview') {
    count(p.spatialRevision, code); parseTopicCategory(p.category)
    if (typeof p.required !== 'boolean' || !Array.isArray(p.topics)) invalid('Topic migration preview is invalid.', code)
    for (const item of p.topics) {
      const t = rpcRecord(item, ['topicId','sourceSpaceId','zoneId','categorySpaceId'], code)
      topicId(t.topicId, code); for (const key of ['sourceSpaceId','zoneId','categorySpaceId']) string(t[key], code)
    }
  } else if (method === 'topic.knowledge.history') {
    if (!Array.isArray(p.records) || p.records.length > (input.limit as number ?? 32) || typeof p.hasMore !== 'boolean') invalid('Search history is invalid or exceeds its scope.', code)
    const ids = new Set<string>()
    for (const value of p.records) {
      const record = parseTopicSearchRecord(value)
      if (ids.has(record.searchId) || input.spaceId !== undefined && record.spaceId !== input.spaceId
        || input.topicId !== undefined && record.topicId !== input.topicId
        || input.query !== undefined && record.query !== input.query || input.searchId !== undefined && record.searchId !== input.searchId)
        invalid('Search history contains a different requested scope or duplicate observation.', code)
      ids.add(record.searchId)
    }
    const retention = rpcRecord(p.retention, ['maxRecords','maxBytes','prunedRecords'], code)
    for (const key of ['maxRecords','maxBytes','prunedRecords']) count(retention[key], code)
    if (!(retention.maxRecords as number) || !(retention.maxBytes as number) || p.records.length > (retention.maxRecords as number)) invalid('History retention is invalid.', code)
  } else if (method === 'topic.knowledge.ls' || method === 'topic.knowledge.search') {
    if (!Array.isArray(p.entries) || !Array.isArray(p.documents) || p.entries.length + p.documents.length > (input.limit as number ?? 32)) invalid('Knowledge list is invalid or exceeds its requested scope.', code)
    for (const value of p.entries) { const entry = knowledgeItem(value); if (input.topicId !== undefined && entry.topicId !== input.topicId) invalid('Another Topic knowledge scope was returned.', code) }
    const locations = new Set<string>()
    for (const value of p.documents) {
      const d = rpcRecord(value, ['topicId','target','title','snippet','revision','readScope'], code)
      topicId(d.topicId, code); string(d.title, code)
      if (input.topicId !== undefined && d.topicId !== input.topicId) invalid('Another Topic document scope was returned.', code)
      let target: FileReadParams
      try { target = parseFileReadParams(d.target) } catch { invalid('The original document File locator is invalid.', code) }
      if (target.maxBytes === undefined) invalid('Original document readers require their byte cap.', code)
      if (target.path.split('/').some(part => !part || part === '.')) invalid('Choose the canonical original document path.', code)
      const key = target.zoneId + '\0' + target.path
      if (locations.has(key)) invalid('Original document locators cannot repeat.', code)
      locations.add(key)
      if (d.readScope === 'name') {
        if (method !== 'topic.knowledge.ls' || d.snippet !== null || d.revision !== null) invalid('A name-only observation cannot claim a body or revision.', code)
      } else if (d.readScope === 'full') {
        if (typeof d.snippet !== 'string' || d.snippet.length > 1024 || method !== 'topic.knowledge.search') invalid('A document match requires bounded original text.', code)
        revision(d.revision, code)
      } else invalid('The original document read scope is invalid.', code)
    }
    if (input.includeEntryResources === true) {
      if (!Array.isArray(p.entryResources) || p.entryResources.length > 100) invalid('The knowledge result is missing its entry resource observation.', code)
      const readableTopics = new Set(p.entries.map(knowledgeItem).filter(entry => !('readError' in entry)).map(entry => entry.topicId))
      const boundTopics = new Set<string>()
      for (const input of p.entryResources) {
        const binding = rpcRecord(input, ['topicId','resource'], code)
        topicId(binding.topicId, code)
        const id = binding.topicId as string
        if (boundTopics.has(id) || !readableTopics.has(id)) invalid('The knowledge resource does not belong to one returned Topic.', code)
        parseTopicKnowledgeResource(binding.resource, code)
        boundTopics.add(id)
      }
    } else if (p.entryResources !== undefined) invalid('Entry resource discovery was not requested.', code)
    if (method === 'topic.knowledge.search') searchObservation(p.observation, input, p.entries.map(knowledgeItem), p.documents, p.unavailable as unknown[])
  } else if (method === 'topic.knowledge.read' || method === 'topic.knowledge.write') {
    const resource = p.resource === undefined ? undefined : parseTopicKnowledgeResource(p.resource, code)
    if (input.ordinaryTopic && p.entry !== null && !resource) invalid('The ordinary Topic resource is unconfirmed.', code)
    if (input.expectedResource !== undefined &&
        (!resource || !sameTopicKnowledgeResource(resource, parseTopicKnowledgeResource(input.expectedResource, code))))
      invalid('The knowledge receipt does not confirm the original Topic resource.', code)
    if (p.entry !== null || method === 'topic.knowledge.write') { const entry = parseTopicKnowledge(p.entry); if (entry.topicId !== input.topicId || entry.entryId !== input.entryId) invalid('Another knowledge entry was returned.', code) }
  } else {
    count(p.spatialRevision, code); if (p.backupPath !== null) string(p.backupPath, code)
    stringArray(p.migratedTopicIds, code); p.migratedTopicIds.forEach(item => topicId(item, code))
  }
  return p as TopicResult<M>
}
