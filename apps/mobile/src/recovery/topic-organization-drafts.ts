import { parseTopicParams, type KnowledgeTopic, type TopicCategory } from '@agentmux/core/control'
import { parseMobileKnowledgeDraftScope, type MobileKnowledgeDraftScope } from './knowledge-drafts'

export type OrganizationCategory = Pick<TopicCategory, 'categoryId' | 'hostId' | 'spaceId' | 'title' | 'revision'>
export type OrganizationTopic = Pick<KnowledgeTopic, 'topicId' | 'hostId' | 'zoneId' | 'title' | 'spatialRevision' | 'categorySpaceIds'>
export type OrganizationAction = { kind: 'category-create' } | { kind: 'topic-create'; category: OrganizationCategory }
  | { kind: 'category-rename'; category: OrganizationCategory }
  | { kind: 'topic-move'; topic: OrganizationTopic }

/** The device holds draft data. A recovered record has no RPC port until its original source is verified. */
export type MobileTopicOrganizationDraft = {
  scope: MobileKnowledgeDraftScope; action: OrganizationAction; newId: string; title: string
  destination: OrganizationCategory | null; revision: string | null; spatialRevision: number
  pending: { attemptId: string; ownerInstanceId?: string } | null
}

export const organizationDraftScopeKey = ({ origin, runtimeId, deviceHostId }: MobileKnowledgeDraftScope) => JSON.stringify([origin, runtimeId, deviceHostId])
export function organizationCategory(category: OrganizationCategory): OrganizationCategory {
  const { categoryId, hostId, spaceId, title, revision } = category
  return { categoryId, hostId, spaceId, title, revision }
}
export function organizationTopic(topic: OrganizationTopic): OrganizationTopic {
  const { topicId, hostId, zoneId, title, spatialRevision, categorySpaceIds } = topic
  return { topicId, hostId, zoneId, title, spatialRevision, categorySpaceIds: [...categorySpaceIds] }
}
export function sameOrganizationCategory(a: OrganizationCategory, b: OrganizationCategory): boolean {
  return a.categoryId === b.categoryId && a.hostId === b.hostId && a.spaceId === b.spaceId
}
export function sameOrganizationTopic(a: OrganizationTopic, b: OrganizationTopic): boolean {
  return a.topicId === b.topicId && a.hostId === b.hostId && a.zoneId === b.zoneId
}

const invalid = () => new Error('Topic 管理草稿记录无法读取，原记录与本页输入保留。')
const id = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 4096 && !/[\0\r\n]/u.test(value)
const revision = (value: unknown) => value === null || typeof value === 'string' && /^sha256:[0-9a-f]{64}$/u.test(value)
function fields(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) throw invalid()
  return value as Record<string, unknown>
}
function parseCategory(value: unknown) {
  const category = fields(value, ['categoryId', 'hostId', 'spaceId', 'title', 'revision'])
  parseTopicParams('topic.ls', { categoryId: category.categoryId })
  if (!id(category.hostId) || !id(category.spaceId) || !id(category.title) || !revision(category.revision)) throw invalid()
}
function parseAction(value: unknown) {
  const kind = (value as Partial<OrganizationAction> | null)?.kind
  if (kind === 'category-create') fields(value, ['kind'])
  else if (kind === 'category-rename' || kind === 'topic-create') parseCategory(fields(value, ['kind', 'category']).category)
  else if (kind === 'topic-move') {
    const topic = fields(fields(value, ['kind', 'topic']).topic, ['topicId', 'hostId', 'zoneId', 'title', 'spatialRevision', 'categorySpaceIds'])
    parseTopicParams('topic.inspect', { topicId: topic.topicId })
    if (!id(topic.hostId) || !id(topic.zoneId) || !id(topic.title) || !count(topic.spatialRevision)
      || !Array.isArray(topic.categorySpaceIds) || !topic.categorySpaceIds.every(id)) throw invalid()
  } else throw invalid()
}
const count = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0

export function parseTopicOrganizationDraft(value: unknown): MobileTopicOrganizationDraft {
  const draft = fields(value, ['scope', 'action', 'newId', 'title', 'destination', 'revision', 'spatialRevision', 'pending'])
  parseMobileKnowledgeDraftScope(draft.scope)
  parseAction(draft.action)
  parseTopicParams('topic.category.create', { categoryId: draft.newId, title: '管理草稿' })
  if (typeof draft.title !== 'string' || draft.title.length > 120 || !revision(draft.revision) || !count(draft.spatialRevision)) throw invalid()
  const action = draft.action as OrganizationAction
  if (draft.destination !== null) {
    parseCategory(draft.destination)
    if (action.kind !== 'topic-move' || (draft.destination as OrganizationCategory).hostId !== action.topic.hostId) throw invalid()
  }
  if (draft.pending !== null) {
    const keys = ['attemptId']
    if (typeof draft.pending === 'object' && Object.hasOwn(draft.pending, 'ownerInstanceId')) keys.push('ownerInstanceId')
    const pending = fields(draft.pending, keys)
    if (!id(pending.attemptId) || keys.length > 1 && !id(pending.ownerInstanceId) || (action.kind === 'topic-move' ? !draft.destination : !draft.title.trim())) throw invalid()
  }
  return structuredClone(value) as MobileTopicOrganizationDraft
}

export function parseTopicOrganizationDrafts(value: unknown): void {
  if (!Array.isArray(value)) throw invalid()
  const scopes = new Set<string>()
  for (const raw of value) {
    const key = organizationDraftScopeKey(parseTopicOrganizationDraft(raw).scope)
    if (scopes.has(key)) throw invalid()
    scopes.add(key)
  }
}
