import { AgentMuxError } from './errors.js'
import { rpcRecord } from './rpc-data.js'
import type { TopicKnowledgeResource } from './public-rpc-topics.js'
import { parseFileReadResource } from './public-rpc-files.js'

/** path is relative to the pinned Zone root. This reference never carries file contents. */
export type ProjectKnowledgeSource = { resource: TopicKnowledgeResource; path: string; kind: 'directory' | 'markdown' }
export type ProjectKnowledgeQuery = { spaceId: string; query?: string; cursor?: string }
export type ProjectKnowledgeChange = { spaceId: string; source: ProjectKnowledgeSource; action: 'add' | 'remove'; expectedRevision: number }
export type ProjectKnowledgeDocument = { sourceIndex: number; path: string; snippet: string | null }
export type ProjectKnowledgeSources = { spaceId: string; sources: ProjectKnowledgeSource[]; revision: number }
export type ProjectKnowledgeListing = ProjectKnowledgeSources & { documents: ProjectKnowledgeDocument[]; unavailable: string[]; nextCursor?: string | null }
export type ProjectKnowledgeReceipt = ProjectKnowledgeSources & { diskDurability: 'confirmed' }
export const PROJECT_KNOWLEDGE_MAX_SOURCES = 256
export const PROJECT_KNOWLEDGE_MAX_DOCUMENTS = 512
export const PROJECT_KNOWLEDGE_MAX_SNIPPET_BYTES = 1024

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
  const p = rpcRecord(value, change ? ['spaceId','source','action','expectedRevision'] : ['spaceId','query','cursor'], code)
  if (typeof p.spaceId !== 'string' || !p.spaceId || p.spaceId.includes('\0')) invalid(code)
  if (change) {
    parseProjectSource(p.source, code)
    if (p.action !== 'add' && p.action !== 'remove' || !Number.isSafeInteger(p.expectedRevision) || (p.expectedRevision as number) < 0) invalid(code)
  } else if (p.query !== undefined && (typeof p.query !== 'string' || p.query.length > 4096) ||
      p.cursor !== undefined && (typeof p.cursor !== 'string' || !p.cursor || p.cursor.length > 8192)) invalid(code)
  return p as ProjectKnowledgeQuery | ProjectKnowledgeChange
}
export function parseProjectKnowledgeResult(value: unknown, params: ProjectKnowledgeQuery | ProjectKnowledgeChange) {
  const code = 'CONTROL_PROTOCOL_ERROR', change = 'action' in params
  const p = rpcRecord(value, ['spaceId','revision','sources',...(change ? ['diskDurability'] : ['documents','unavailable','nextCursor'])], code)
  if (p.spaceId !== params.spaceId || !Number.isSafeInteger(p.revision) || (p.revision as number) < 0 ||
      !Array.isArray(p.sources) || p.sources.length > PROJECT_KNOWLEDGE_MAX_SOURCES) invalid(code)
  const sources = p.sources.map(item => parseProjectSource(item,code))
  const keys = new Set(sources.map(projectSourceKey))
  if (keys.size !== sources.length) invalid(code)
  if (change) {
    if (p.diskDurability !== 'confirmed' || p.revision !== params.expectedRevision + 1 ||
      keys.has(projectSourceKey(params.source)) !== (params.action === 'add')) invalid(code)
    return p as ProjectKnowledgeReceipt
  }
  if (!Array.isArray(p.unavailable) || p.unavailable.some(item => typeof item !== 'string' || !item) ||
      !Array.isArray(p.documents) || p.documents.length > PROJECT_KNOWLEDGE_MAX_DOCUMENTS) invalid(code)
  if (p.nextCursor !== undefined && p.nextCursor !== null &&
      (typeof p.nextCursor !== 'string' || !p.nextCursor || p.nextCursor.length > 8192)) invalid(code)
  const documents = new Set<string>()
  for (const item of p.documents) {
    const d = rpcRecord(item,['sourceIndex','path','snippet'],code)
    path(d.path,code)
    if (!Number.isSafeInteger(d.sourceIndex) || (d.sourceIndex as number) < 0) invalid(code)
    const s = sources[d.sourceIndex as number], documentKey = `${d.sourceIndex}\0${d.path}`
    if (documents.has(documentKey) || !s || !/\.(md|markdown)$/iu.test(d.path) ||
      (s.kind === 'markdown' ? d.path !== s.path : s.path !== '.' && !d.path.startsWith(s.path + '/')) ||
      d.snippet !== null && (typeof d.snippet !== 'string' ||
        new TextEncoder().encode(d.snippet).byteLength > PROJECT_KNOWLEDGE_MAX_SNIPPET_BYTES)) invalid(code)
    documents.add(documentKey)
  }
  return p as ProjectKnowledgeListing
}
