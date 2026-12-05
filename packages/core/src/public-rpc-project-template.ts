import { AgentMuxError } from './errors.js'
import { rpcRecord, rpcString } from './rpc-data.js'
import { parseTopicKnowledgeResource, sameTopicKnowledgeResource, type TopicKnowledgeResource } from './public-rpc-topics.js'

type TemplateTarget = { spaceId: string; resource: TopicKnowledgeResource }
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
  parseTopicKnowledgeResource(input.resource)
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
  const result = rpcRecord(value, ['spaceId', 'resource', 'action', 'operationId', 'preview', 'items', 'issue'], code)
  const targets = ['README.md', 'refs', 'outcome']
  if (result.action !== params.action || result.spaceId !== params.spaceId ||
      !sameTopicKnowledgeResource(parseTopicKnowledgeResource(result.resource, code), params.resource) ||
      result.operationId !== (params.action === 'preview' ? undefined : params.operationId) ||
      (result.issue !== undefined && typeof result.issue !== 'string') ||
      !Array.isArray(result.items) || result.items.length !== targets.length) {
    throw new AgentMuxError('The template receipt does not match this operation and original directory.', code)
  }
  for (const [index, item] of result.items.entries()) {
    const entry = rpcRecord(item, ['path', 'kind', 'status', 'message'], code)
    if (entry.path !== targets[index] || entry.kind !== (index === 0 ? 'file' : 'directory') ||
        typeof entry.status !== 'string' || !['absent', 'exists', 'created', 'unknown', 'failed'].includes(entry.status) ||
        (entry.status === 'created' && params.action !== 'apply') ||
        (entry.message !== undefined && typeof entry.message !== 'string')) {
      throw new AgentMuxError('The template receipt contains an unexpected path or status.', code)
    }
  }
  if (result.preview !== undefined && (params.action !== 'preview' || !digest(result.preview) ||
      result.issue !== undefined || result.items.some(item => item.status !== 'absent'))) {
    throw new AgentMuxError('An applicable preview must cover all missing targets in an empty directory.', code)
  }
  return result as ProjectTemplateResult
}
