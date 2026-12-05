import { AgentMuxError } from './errors.js'
import { rpcRecord } from './rpc-data.js'
import type { TopicKnowledgeResource } from './public-rpc-topics.js'
import { parseFileReadResource } from './public-rpc-files.js'

/** path is relative to the pinned Zone root. This reference never carries file contents. */
export type ProjectKnowledgeSource = { resource: TopicKnowledgeResource; path: string; kind: 'directory' | 'markdown' }
export type ProjectKnowledgeQuery = { spaceId: string; query?: string }
export type ProjectKnowledgeChange = { spaceId: string; source: ProjectKnowledgeSource; action: 'add' | 'remove'; expectedRevision: number }
export type ProjectKnowledgeDocument = { sourceIndex: number; path: string; snippet: string | null }
export type ProjectKnowledgeSources = { spaceId: string; sources: ProjectKnowledgeSource[]; revision: number }
export type ProjectKnowledgeListing = ProjectKnowledgeSources & { documents: ProjectKnowledgeDocument[]; unavailable: string[] }
export type ProjectKnowledgeReceipt = ProjectKnowledgeSources & { diskDurability: 'confirmed' }

function invalid(code: string): never {
  throw new AgentMuxError('Check the exact project, original Zone, relative Markdown source and source revision.', code)
}
function path(value: unknown, code: string): asserts value is string {
  if (typeof value !== 'string' || !value || value.length > 16384 || /[\0\r\n]/u.test(value) ||
    value !== '.' && value.split('/').some(p => !p || p === '.' || p === '..')) invalid(code)
}
export function parseProjectSource(value: unknown, code: string): ProjectKnowledgeSource {
  const p = rpcRecord(value, ['resource','path','kind'], code)
  path(p.path, code)
  if (p.kind !== 'directory' && (p.kind !== 'markdown' || !/\.(md|markdown)$/iu.test(p.path))) invalid(code)
  const resource = rpcRecord(p.resource, ['hostId','workspaceId','workspacePath','zoneId','zonePath'], code)
  parseFileReadResource({ ...resource, path: p.path }, code)
  return p as ProjectKnowledgeSource
}
export function projectSourceKey({ resource: r, path, kind }: ProjectKnowledgeSource): string {
  return JSON.stringify([r.hostId,r.workspaceId,r.workspacePath,r.zoneId,r.zonePath,path,kind])
}
export function parseProjectKnowledgeParams(value: unknown, change: boolean) {
  const code = 'INVALID_CONTROL_REQUEST'
  const p = rpcRecord(value, change ? ['spaceId','source','action','expectedRevision'] : ['spaceId','query'], code)
  if (typeof p.spaceId !== 'string' || !p.spaceId || p.spaceId.includes('\0')) invalid(code)
  if (change) {
    parseProjectSource(p.source, code)
    if (p.action !== 'add' && p.action !== 'remove' || !Number.isSafeInteger(p.expectedRevision) || (p.expectedRevision as number) < 0) invalid(code)
  } else if (p.query !== undefined && (typeof p.query !== 'string' || p.query.length > 4096)) invalid(code)
  return p as ProjectKnowledgeQuery | ProjectKnowledgeChange
}
export function parseProjectKnowledgeResult(value: unknown, params: ProjectKnowledgeQuery | ProjectKnowledgeChange) {
  const code = 'CONTROL_PROTOCOL_ERROR', change = 'action' in params
  const p = rpcRecord(value, ['spaceId','revision','sources',...(change ? ['diskDurability'] : ['documents','unavailable'])], code)
  if (p.spaceId !== params.spaceId || !Number.isSafeInteger(p.revision) || (p.revision as number) < 0 || !Array.isArray(p.sources)) invalid(code)
  const sources = p.sources.map(item => parseProjectSource(item,code))
  const keys = new Set(sources.map(projectSourceKey))
  if (keys.size !== sources.length) invalid(code)
  if (change) {
    if (p.diskDurability !== 'confirmed' || p.revision !== params.expectedRevision + 1 ||
      keys.has(projectSourceKey(params.source)) !== (params.action === 'add')) invalid(code)
    return p as ProjectKnowledgeReceipt
  }
  if (!Array.isArray(p.unavailable) || p.unavailable.some(item => typeof item !== 'string' || !item) || !Array.isArray(p.documents)) invalid(code)
  for (const item of p.documents) {
    const d = rpcRecord(item,['sourceIndex','path','snippet'],code)
    path(d.path,code)
    const s = sources[d.sourceIndex as number]
    if (!Number.isSafeInteger(d.sourceIndex) || !s || !/\.(md|markdown)$/iu.test(d.path) ||
      (s.kind === 'markdown' ? d.path !== s.path : s.path !== '.' && !d.path.startsWith(s.path + '/')) ||
      d.snippet !== null && typeof d.snippet !== 'string') invalid(code)
  }
  return p as ProjectKnowledgeListing
}
