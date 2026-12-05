import { AgentMuxError } from './errors.js'
import { rpcRecord } from './rpc-data.js'
import { parseProjectSource } from './public-rpc-project-knowledge.js'
import { parseTopicKnowledgeResource, type TopicKnowledgeResource } from './public-rpc-topics.js'

export type ProjectSectionLink = { kind: 'section'; target: TopicKnowledgeResource; path: string; heading: string }
export type ProjectLink = { kind: 'workface'; target: TopicKnowledgeResource } | ProjectSectionLink
export type ProjectLinksQuery = { spaceId: string; topicZoneId: string }
export type ProjectLinkChange = ProjectLinksQuery & { action: 'add' | 'remove'; expectedRevision: number; link: ProjectLink }
export type ProjectLinks = ProjectLinksQuery & { revision: number; links: ProjectLink[] }
export type ProjectLinkReceipt = ProjectLinks & { diskDurability: 'confirmed' }

function invalid(code: string): never {
  throw new AgentMuxError('Check the original project, Topic Zone, target and link revision.', code)
}
function label(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 16384 && value === value.trim() && !/[\0\r\n]/u.test(value)
}
function link(value: unknown, topicZoneId: string, code: string) {
  const p = rpcRecord(value, ['kind', 'target', 'path', 'heading'], code)
  const target = parseTopicKnowledgeResource(p.target, code)
  if (p.kind === 'workface') {
    if (target.zoneId === topicZoneId || Object.hasOwn(p,'path') || Object.hasOwn(p,'heading')) invalid(code)
  } else {
    if (p.kind !== 'section' || !label(p.heading)) invalid(code)
    parseProjectSource({ kind: 'markdown', resource: target, path: p.path }, code)
  }
  return p as ProjectLink
}
export function projectLinkKey(value: ProjectLink): string {
  const { hostId, workspaceId, workspacePath, zoneId, zonePath } = value.target
  return JSON.stringify([value.kind, hostId, workspaceId, workspacePath, zoneId, zonePath,
    ...(value.kind === 'section' ? [value.path, value.heading] : [])])
}
export function parseProjectLinkParams(value: unknown, mutation: boolean): ProjectLinksQuery | ProjectLinkChange {
  const code = 'INVALID_CONTROL_REQUEST'
  const fields = ['spaceId', 'topicZoneId']
  const p = rpcRecord(value, mutation ? [...fields, 'action', 'link', 'expectedRevision'] : fields, code)
  if (!label(p.spaceId) || !label(p.topicZoneId)) invalid(code)
  if (mutation) {
    if (p.action !== 'add' && p.action !== 'remove' || !Number.isSafeInteger(p.expectedRevision) ||
      (p.expectedRevision as number) < 0 || p.expectedRevision === Number.MAX_SAFE_INTEGER) invalid(code)
    link(p.link, p.topicZoneId, code)
  }
  return p as ProjectLinksQuery | ProjectLinkChange
}
export function parseProjectLinks(value: unknown, input: ProjectLinksQuery | ProjectLinkChange): ProjectLinks | ProjectLinkReceipt {
  const code = 'CONTROL_PROTOCOL_ERROR'
  const fields = ['spaceId', 'topicZoneId', 'revision', 'links']
  const p = rpcRecord(value, 'action' in input ? [...fields, 'diskDurability'] : fields, code)
  if (p.spaceId !== input.spaceId || p.topicZoneId !== input.topicZoneId || !Number.isSafeInteger(p.revision) ||
      (p.revision as number) < 0 || !Array.isArray(p.links)) invalid(code)
  const keys = new Set(p.links.map(item => projectLinkKey(link(item, input.topicZoneId, code))))
  if (keys.size !== p.links.length) invalid(code)
  if ('action' in input && (p.revision !== input.expectedRevision + 1 || p.diskDurability !== 'confirmed' ||
      keys.has(projectLinkKey(input.link)) !== (input.action === 'add'))) invalid(code)
  return p as ProjectLinks | ProjectLinkReceipt
}
