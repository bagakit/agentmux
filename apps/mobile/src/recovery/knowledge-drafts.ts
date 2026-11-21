import { parseTopicKnowledgeResource, parseTopicParams, sameTopicKnowledgeResource, type TopicKnowledge,
  type TopicKnowledgeResource, type TopicKnowledgeSource, type TopicKnowledgeWrite } from '@agentmux/core/control'
import { isWorkfaceOrigin } from './workface-origin'

/** Device text and original requests; Knowledge facts remain with the Host. */
export type MobileKnowledgeDraftScope = { origin: string; runtimeId: string; deviceHostId: string | null }
export type KnowledgeTopicLocation = { hostId: string; zoneId: string }
export type MobileKnowledgeAttempt = {
  attemptId: string; ownerInstanceId: string; input: TopicKnowledgeWrite; phase: 'sending' | 'unknown'; issue: string | null
}
export type MobileKnowledgeDraft = {
  topicId: string; entryId: string; scope: MobileKnowledgeDraftScope
  title: string; content: string; form: TopicKnowledge['form']; certainty: TopicKnowledge['certainty']
  sources: TopicKnowledgeSource[]; authoringScope: string; expectedRevision: string | null
  attempts: MobileKnowledgeAttempt[]; blockedAttemptId: string | null
  topicLocation?: KnowledgeTopicLocation
  expectedResource?: TopicKnowledgeResource
  baselinePending?: true
  sourceTitle?: string
}
export type MobileKnowledgeDraftCommit = {
  recordId: string | null; applied: boolean; draft: MobileKnowledgeDraft | null; conflict: MobileKnowledgeDraft | null
}
export class MobileKnowledgeDraftInvalidError extends Error {}
const MAX_ENTRIES = 256
function invalid(): never { throw new MobileKnowledgeDraftInvalidError('知识草稿记录无法读取，记录内容和本页正文保持不变。') }
function object(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) invalid()
  return value as Record<string, unknown>
}
const id = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 256
const text = (value: unknown): value is string => typeof value === 'string' && new TextEncoder().encode(value).byteLength <= 65536
export function parseMobileKnowledgeDraftScope(value: unknown): MobileKnowledgeDraftScope {
  const v = object(value, ['origin', 'runtimeId', 'deviceHostId'])
  if (!isWorkfaceOrigin(v.origin) || !id(v.runtimeId) || !(v.deviceHostId === null || id(v.deviceHostId))) invalid()
  return structuredClone(value) as MobileKnowledgeDraftScope
}
export function sameMobileKnowledgeDraftScope(a: MobileKnowledgeDraftScope, b: MobileKnowledgeDraftScope): boolean {
  return a.origin === b.origin && a.runtimeId === b.runtimeId && a.deviceHostId === b.deviceHostId
}
export function mobileKnowledgeDraftKey(topicId: string, entryId: string, scope: MobileKnowledgeDraftScope, resource?: TopicKnowledgeResource): string {
  const base = [scope.origin, scope.runtimeId, scope.deviceHostId, topicId, entryId]
  return JSON.stringify(resource ? [...base, [resource.hostId, resource.workspaceId, resource.workspacePath, resource.zoneId, resource.zonePath]] : base)
}
export const knowledgeDraftIdentity = (draft: MobileKnowledgeDraft) =>
  mobileKnowledgeDraftKey(draft.topicId, draft.entryId, draft.scope, draft.expectedResource)
/** An opaque reference to one saved draft, not inferred Runtime health. */
export function parseMobileKnowledgeDraftKey(value: unknown): { topicId: string; entryId: string; scope: MobileKnowledgeDraftScope; expectedResource?: TopicKnowledgeResource } {
  if (typeof value !== 'string' || value.length > 128 * 1024) invalid()
  try {
    const parts: unknown = JSON.parse(value)
    if (!Array.isArray(parts) || (parts.length !== 5 && parts.length !== 6)) invalid()
    const scope = parseMobileKnowledgeDraftScope({ origin: parts[0], runtimeId: parts[1], deviceHostId: parts[2] })
    const target = parseTopicParams('topic.knowledge.read', { topicId: parts[3], entryId: parts[4] })
    let expectedResource: TopicKnowledgeResource | undefined
    if (parts.length === 6) {
      if (!Array.isArray(parts[5]) || parts[5].length !== 5) invalid()
      const [hostId, workspaceId, workspacePath, zoneId, zonePath] = parts[5]
      expectedResource = parseTopicKnowledgeResource({ hostId, workspaceId, workspacePath, zoneId, zonePath })
    }
    if (mobileKnowledgeDraftKey(target.topicId, target.entryId, scope, expectedResource) !== value) invalid()
    return { topicId: target.topicId, entryId: target.entryId, scope, ...(expectedResource ? { expectedResource } : {}) }
  } catch { invalid() }
}
function parseInput(value: unknown): TopicKnowledgeWrite {
  try { return structuredClone(parseTopicParams('topic.knowledge.write', value)) } catch { invalid() }
}
function freeze(value: unknown): void {
  if (value && typeof value === 'object') { for (const child of Object.values(value)) freeze(child); Object.freeze(value) }
}
export function freezeMobileKnowledgeInput(value: unknown): TopicKnowledgeWrite {
  const input = parseInput(value)
  freeze(input)
  return input
}
/** Preserve unfinished authoring too; only the explicit Save needs a valid title/reference form. */
export function parseMobileKnowledgeDraft(value: unknown): MobileKnowledgeDraft {
  const keys = ['topicId', 'entryId', 'scope', 'title', 'content', 'form', 'certainty', 'sources',
    'authoringScope', 'expectedRevision', 'attempts', 'blockedAttemptId']
  if (value && typeof value === 'object' && Object.hasOwn(value, 'topicLocation')) keys.push('topicLocation')
  if (value && typeof value === 'object' && Object.hasOwn(value, 'expectedResource')) keys.push('expectedResource')
  if (value && typeof value === 'object' && Object.hasOwn(value, 'baselinePending')) keys.push('baselinePending')
  if (value && typeof value === 'object' && Object.hasOwn(value, 'sourceTitle')) keys.push('sourceTitle')
  const v = object(value, keys)
  if (keys.includes('sourceTitle') && (typeof v.sourceTitle !== 'string' || !v.sourceTitle.trim() || v.sourceTitle.length > 120 || !keys.includes('expectedResource'))) invalid()
  if (keys.includes('baselinePending') && v.baselinePending !== true) invalid()
  parseMobileKnowledgeDraftScope(v.scope)
  if (keys.includes('topicLocation')) {
    const location = object(v.topicLocation, ['hostId', 'zoneId'])
    if (!id(location.hostId) || !id(location.zoneId)) invalid()
  }
  const expectedResource = keys.includes('expectedResource') ? parseTopicKnowledgeResource(v.expectedResource) : undefined
  if (typeof v.title !== 'string' || v.title.length > 120 || typeof v.authoringScope !== 'string' || v.authoringScope.length > 4096
    || !['derived', 'reference'].includes(String(v.form))) invalid()
  // The public parser owns sources, certainty, body, IDs and revision. A blank
  // title or reference without a source is a retainable draft, not a sent input.
  parseInput({ topicId: v.topicId, entryId: v.entryId, title: v.title.trim() || '未命名草稿', content: v.content,
    form: 'derived', certainty: v.certainty, sources: v.sources, expectedRevision: v.expectedRevision,
    ...(v.authoringScope ? { scope: v.authoringScope } : {}) })
  if (!Array.isArray(v.attempts) || v.attempts.length > MAX_ENTRIES) invalid()
  const ids = new Set<string>()
  for (const value of v.attempts) {
    const a = object(value, ['attemptId', 'ownerInstanceId', 'input', 'phase', 'issue']), input = parseInput(a.input)
    if (!id(a.attemptId) || ids.has(a.attemptId) || !id(a.ownerInstanceId)
      || input.topicId !== v.topicId || input.entryId !== v.entryId
      || input.expectedResource && (!expectedResource || !sameTopicKnowledgeResource(input.expectedResource, expectedResource))
      || !['sending', 'unknown'].includes(String(a.phase)) || !(a.issue === null || text(a.issue))) invalid()
    ids.add(a.attemptId)
  }
  if (!(v.blockedAttemptId === null || id(v.blockedAttemptId) && ids.has(v.blockedAttemptId))) invalid()
  return structuredClone(value) as MobileKnowledgeDraft
}
export function parseMobileKnowledgeDrafts(value: unknown): MobileKnowledgeDraft[] {
  if (!Array.isArray(value) || value.length > MAX_ENTRIES) invalid()
  const values = value.map(parseMobileKnowledgeDraft), keys = new Set<string>()
  for (const draft of values) {
    const key = knowledgeDraftIdentity(draft)
    if (keys.has(key)) invalid()
    keys.add(key)
  }
  return values
}
export function parseMobileKnowledgeDraftConflicts(value: unknown): MobileKnowledgeDraft[] {
  if (!Array.isArray(value) || value.length > MAX_ENTRIES) invalid()
  const values = value.map(parseMobileKnowledgeDraft), keys = new Set<string>()
  for (const draft of values) { const key = JSON.stringify(draft); if (keys.has(key)) invalid(); keys.add(key) }
  return values
}
