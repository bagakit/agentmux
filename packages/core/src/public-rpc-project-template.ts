import { AgentMuxError } from './errors.js'
import { isObjectId } from './object-id.js'
import { knowledgeOverviewPath, projectTopicMaterialsPath, projectTopicZoneId } from './project-topic-address.js'
import { rpcRecord, rpcString } from './rpc-data.js'
import { parseTopicKnowledgeResource, sameTopicKnowledgeResource, type TopicKnowledgeResource } from './public-rpc-topics.js'

type TemplateTarget = { spaceId: string; resource: TopicKnowledgeResource; topicId?: string }
type TemplateEntry = { path: string; kind: 'directory' | 'file'; reusable: boolean }

/** Only structural parents may already exist. A client never supplies a destination path. */
export function projectTemplateEntries(topicId?: string): TemplateEntry[] {
  const entries: TemplateEntry[] = []
  let prefix = ''
  const folder = topicId === undefined ? '.' : projectTopicMaterialsPath(topicId)
  if (folder !== '.') {
    for (const segment of folder.split('/')) {
      const path = prefix + segment
      entries.push({ path, kind: 'directory', reusable: path !== folder })
      prefix = path + '/'
    }
  }
  return entries.concat([
    { path: knowledgeOverviewPath(folder), kind: 'file', reusable: false },
    { path: prefix + 'refs', kind: 'directory', reusable: false },
    { path: prefix + 'outcome', kind: 'directory', reusable: false }
  ])
}

export type ProjectTemplateParams = TemplateTarget & (
  | { action: 'preview' }
  | { action: 'apply'; operationId: string; expectedPreview: string }
  | { action: 'inspect'; operationId: string }
)
export type ProjectTemplateResult = TemplateTarget & {
  action: ProjectTemplateParams['action']
  operationId?: string
  preview?: string
  items: Array<{
    path: string
    kind: 'directory' | 'file'
    status: 'absent' | 'exists' | 'created' | 'unknown' | 'failed'
    message?: string
  }>
  issue?: string
}

function digest(value: unknown): boolean {
  return typeof value === 'string' && /^[0-9a-f]{64}$/u.test(value)
}

export function parseProjectTemplateParams(value: unknown): ProjectTemplateParams {
  const fields = ['spaceId', 'resource', 'action']
  const input = rpcRecord(value)
  rpcString(input.spaceId, 'Project Space')
  const resource = parseTopicKnowledgeResource(input.resource)
  if (Object.hasOwn(input, 'topicId')) {
    fields.push('topicId')
    if (!isObjectId(input.topicId) || projectTopicZoneId(input.topicId) !== resource.zoneId) {
      throw new AgentMuxError('Choose the original directory Topic and its matching Zone.', 'INVALID_CONTROL_REQUEST')
    }
  }
  if (input.action === 'inspect' || input.action === 'apply') {
    fields.push('operationId')
    rpcString(input.operationId, 'Template operation')
    if (input.action === 'apply') {
      fields.push('expectedPreview')
      if (!digest(input.expectedPreview)) throw new AgentMuxError('Preview this exact directory before applying the template.', 'INVALID_CONTROL_REQUEST')
    }
  } else if (input.action !== 'preview') {
    throw new AgentMuxError('Choose preview, apply or inspect.', 'INVALID_CONTROL_REQUEST')
  }
  return rpcRecord(input, fields) as ProjectTemplateParams
}

export function parseProjectTemplateResult(value: unknown, params: ProjectTemplateParams): ProjectTemplateResult {
  const code = 'CONTROL_PROTOCOL_ERROR'
  const result = rpcRecord(value, ['spaceId', 'resource', 'topicId', 'action', 'operationId', 'preview', 'items', 'issue'], code)
  const targets = projectTemplateEntries(params.topicId)
  if (result.action !== params.action || result.spaceId !== params.spaceId || result.topicId !== params.topicId ||
      !sameTopicKnowledgeResource(parseTopicKnowledgeResource(result.resource, code), params.resource) ||
      result.operationId !== (params.action === 'preview' ? undefined : params.operationId) ||
      (result.issue !== undefined && typeof result.issue !== 'string') ||
      !Array.isArray(result.items) || result.items.length !== targets.length) {
    throw new AgentMuxError('The template receipt does not match this operation and original directory.', code)
  }
  const applicable = result.preview !== undefined
  if (applicable && (params.action !== 'preview' || !digest(result.preview) || result.issue !== undefined)) {
    throw new AgentMuxError('The preview token must come from a successful preview.', code)
  }
  let missing = false
  for (const [index, item] of result.items.entries()) {
    const entry = rpcRecord(item, ['path', 'kind', 'status', 'message'], code)
    const target = targets[index]!
    if (entry.path !== target.path || entry.kind !== target.kind ||
        typeof entry.status !== 'string' || !['absent', 'exists', 'created', 'unknown', 'failed'].includes(entry.status) ||
        (entry.status === 'created' && params.action !== 'apply') ||
        (entry.message !== undefined && typeof entry.message !== 'string')) {
      throw new AgentMuxError('The template receipt contains an unexpected path or status.', code)
    }
    // Existing directories must be a contiguous prefix above the new Topic folder.
    if (entry.status === 'absent') missing = true
    else if (applicable && (missing || !target.reusable || entry.status !== 'exists')) {
      throw new AgentMuxError('The preview must confirm all new template paths are absent.', code)
    }
  }
  return result as ProjectTemplateResult
}
