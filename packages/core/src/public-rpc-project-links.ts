import { AgentMuxError } from './errors.js'
import { rpcRecord } from './rpc-data.js'
import { parseProjectSource } from './public-rpc-project-knowledge.js'
import { parseTopicKnowledgeResource, type TopicKnowledgeResource } from './public-rpc-topics.js'

export type ProjectLinkShare = 'files' | 'workface' | 'session'
export type ProjectSessionTarget = {
  hostId: string
  agentSessionId: string
  runId: string
  zoneId: string
  tabId: string
  regionId: string
  displayWorkspaceId: string
  groupId: string
}
export type ProjectSectionLink = {
  kind: 'section'
  target: TopicKnowledgeResource
  targetSpaceId?: string
  path: string
  heading: string
  share?: 'files'
}
export type ProjectWorkfaceLink = {
  kind: 'workface'
  target: TopicKnowledgeResource
  targetSpaceId?: string
  share?: 'files' | 'workface'
}
export type ProjectSessionLink = {
  kind: 'session'
  target: ProjectSessionTarget
  targetSpaceId?: string
  share: 'session'
}
export type ProjectLink = ProjectWorkfaceLink | ProjectSectionLink | ProjectSessionLink
export type ProjectLinksQuery = { spaceId: string; topicZoneId: string }
export type ProjectLinkChange = ProjectLinksQuery & { action: 'add' | 'remove'; expectedRevision: number; link: ProjectLink }
export type ProjectLinksLegacyOrigin = { sourceSpaceId: string; sourceRevision: number }
export type ProjectLinks = ProjectLinksQuery & { revision: number; links: ProjectLink[]; legacyOrigin?: ProjectLinksLegacyOrigin }
export type ProjectLinkReceipt = ProjectLinks & { diskDurability: 'confirmed' }

export function projectLinksResourceKey(topicZoneId: string): string {
  return 'owned:project-links:' + JSON.stringify([topicZoneId])
}

export function legacyProjectLinksResourceKey({ spaceId, topicZoneId }: ProjectLinksQuery): string {
  return 'owned:project-links:' + JSON.stringify([spaceId, topicZoneId])
}

export function projectLinksResourceEquivalent(left: unknown, right: unknown): boolean {
  if (!left || typeof left !== 'object' || Array.isArray(left) ||
      !right || typeof right !== 'object' || Array.isArray(right)) return left === right
  const { spaceId: _leftSpace, legacyOrigin: _leftOrigin, ...leftPayload } = left as Record<string, unknown>
  const { spaceId: _rightSpace, legacyOrigin: _rightOrigin, ...rightPayload } = right as Record<string, unknown>
  return JSON.stringify(leftPayload) === JSON.stringify(rightPayload)
}

function invalid(code: string): never {
  throw new AgentMuxError('Check the original project, Topic Zone, target and link revision.', code)
}
function label(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 16384 && value === value.trim() && !/[\0\r\n]/u.test(value)
}
function link(value: unknown, topicZoneId: string, code: string) {
  const p = rpcRecord(value, ['kind', 'target', 'targetSpaceId', 'share', 'path', 'heading'], code)
  if (p.targetSpaceId !== undefined && !label(p.targetSpaceId)) invalid(code)
  if (p.kind === 'workface') {
    const target = parseTopicKnowledgeResource(p.target, code)
    if (target.zoneId === topicZoneId || Object.hasOwn(p, 'path') || Object.hasOwn(p, 'heading') ||
        p.share !== undefined && p.share !== 'files' && p.share !== 'workface') invalid(code)
  } else if (p.kind === 'section') {
    const target = parseTopicKnowledgeResource(p.target, code)
    if (p.kind !== 'section' || !label(p.heading)) invalid(code)
    if (p.share !== undefined && p.share !== 'files') invalid(code)
    parseProjectSource({ kind: 'markdown', resource: target, path: p.path }, code)
  } else if (p.kind === 'session') {
    const target = rpcRecord(p.target, ['hostId', 'agentSessionId', 'runId', 'zoneId', 'tabId', 'regionId', 'displayWorkspaceId', 'groupId'], code)
    for (const key of ['hostId', 'agentSessionId', 'runId', 'zoneId', 'tabId', 'regionId']) if (!label(target[key])) invalid(code)
    for (const key of ['displayWorkspaceId', 'groupId']) if (!label(target[key])) invalid(code)
    if (p.share !== 'session' || Object.hasOwn(p, 'path') || Object.hasOwn(p, 'heading')) invalid(code)
  } else invalid(code)
  return p as ProjectLink
}
export function projectLinkKey(value: ProjectLink): string {
  return projectLinkKeyForSpace(value)
}
export function projectLinkKeyForSpace(value: ProjectLink, sourceSpaceId?: string): string {
  const share = value.share ?? (value.kind === 'section' ? 'files' : 'workface')
  const targetSpaceId = value.targetSpaceId ?? sourceSpaceId ?? null
  if (value.kind === 'session') {
    const { hostId, agentSessionId, runId, zoneId, tabId, regionId, displayWorkspaceId, groupId } = value.target
    return JSON.stringify([value.kind, share, targetSpaceId, hostId, agentSessionId, runId, zoneId, tabId, regionId, displayWorkspaceId, groupId])
  }
  const { hostId, workspaceId, workspacePath, zoneId, zonePath } = value.target
  return JSON.stringify([value.kind, share, targetSpaceId, hostId, workspaceId, workspacePath, zoneId, zonePath,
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
  const fields = ['spaceId', 'topicZoneId', 'revision', 'links', 'legacyOrigin']
  const p = rpcRecord(value, 'action' in input ? [...fields, 'diskDurability'] : fields, code)
  if (p.spaceId !== input.spaceId || p.topicZoneId !== input.topicZoneId || !Number.isSafeInteger(p.revision) ||
      (p.revision as number) < 0 || !Array.isArray(p.links)) invalid(code)
  if (p.legacyOrigin !== undefined) {
    const origin = rpcRecord(p.legacyOrigin, ['sourceSpaceId', 'sourceRevision'], code)
    if (!label(origin.sourceSpaceId) || !Number.isSafeInteger(origin.sourceRevision) || (origin.sourceRevision as number) < 0)
      invalid(code)
  }
  const keys = new Set(p.links.map(item => projectLinkKeyForSpace(link(item, input.topicZoneId, code), input.spaceId)))
  if (keys.size !== p.links.length) invalid(code)
  if ('action' in input && (p.revision !== input.expectedRevision + 1 || p.diskDurability !== 'confirmed' ||
      keys.has(projectLinkKeyForSpace(input.link, input.spaceId)) !== (input.action === 'add'))) invalid(code)
  return p as ProjectLinks | ProjectLinkReceipt
}
