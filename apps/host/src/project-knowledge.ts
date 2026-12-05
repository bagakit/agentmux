import { AgentMuxError, parseFileListResult, parseFileReadResult, parseProjectKnowledgeResult, projectSourceKey,
  type AgentMuxRpcCallContext, type AgentMuxSpatialStateStore, type FileReadResource, type ProjectKnowledgeChange,
  type ProjectKnowledgeListing, type ProjectKnowledgeQuery, type ProjectKnowledgeSource } from '@agentmux/core'
import type { AgentMuxSpatialGraph } from '@agentmux/core/spatial-graph'
import type { FileReadOwner } from './file-read-owner.js'
import { zoneFileResource } from './file-resource-model.js'
import { DOCUMENT_MAX_BYTES, SEARCH_MAX_BYTES, SEARCH_MAX_CANDIDATES } from './knowledge-budget.js'

const key = (spaceId: string) => 'owned:project-knowledge:' + spaceId
// A Topic changes the workface, not the source. Retain the original Zone for reads and removal.
function coverageKey({resource, path, kind}: ProjectKnowledgeSource) {
  const { hostId, workspaceId, workspacePath, zonePath } = resource
  return JSON.stringify([hostId, workspaceId, workspacePath, zonePath, path, kind])
}
function mismatch(): never {
  throw new AgentMuxError('The project or its original Zone changed. Keep the original reference and inspect the project before retrying.', 'PROJECT_KNOWLEDGE_RESOURCE_CHANGED')
}
function sources(graph: Readonly<AgentMuxSpatialGraph> | undefined, spaceId: string) {
  if (!graph?.spaces.some(space => space.spaceId === spaceId && space.kind === 'folder')) mismatch()
  const saved = graph.resources[key(spaceId)]
  if (saved === undefined) return { spaceId, revision: 0, sources: [] }
  if (!saved || Array.isArray(saved) || typeof saved !== 'object') mismatch()
  const input = { spaceId }
  const result = parseProjectKnowledgeResult({ ...saved, documents: [], unavailable: [] }, input)
  return { spaceId, revision: result.revision, sources: result.sources }
}
function mapped(graph: Readonly<AgentMuxSpatialGraph>, spaceId: string, source: ProjectKnowledgeSource) {
  const { zoneId, hostId, workspaceId, workspacePath, zonePath } = source.resource
  const zone = graph.zones.find(z => z.zoneId === zoneId)
  if (!zone || !graph.bindings.some(b => b.zoneId === zoneId && b.spaceId === spaceId) ||
      zone.kind !== 'directory' && zone.kind !== 'worktree') mismatch()
  const result = zoneFileResource({ id: workspaceId, hostId, path: workspacePath }, zone, source.path)
  if (result.directoryPath !== zonePath) mismatch()
  return result.path
}

function request(spaceId: string, { resource, path }: ProjectKnowledgeSource) {
  const { hostId, workspaceId, workspacePath, zoneId } = resource
  return { spaceId, zoneId, path, expectedResource: { hostId, workspaceId, workspacePath } }
}
function check(r: FileReadResource | null, source: ProjectKnowledgeSource, path: string) {
  if (!r || r.path !== path || r.zoneId !== source.resource.zoneId || r.zonePath !== source.resource.zonePath ||
      r.workspaceId !== source.resource.workspaceId || r.workspacePath !== source.resource.workspacePath || r.hostId !== source.resource.hostId) mismatch()
}

/** One small source list per Space. No file bodies, index or UI selection in the spatial graph. */
export async function changeProjectSource(input: ProjectKnowledgeChange, files: FileReadOwner,
  spatial: AgentMuxSpatialStateStore, context?: AgentMuxRpcCallContext) {
  const { spaceId, source, action, expectedRevision } = input
  const current = await spatial.read()
  if (!current) mismatch()
  const old = sources(current.graph,spaceId)
  if (old.revision !== expectedRevision) mismatch()
  if (action === 'add') {
    const original = mapped(current.graph, spaceId, source)
    const key = coverageKey(source)
    if (old.sources.some(item => item.resource.zoneId !== source.resource.zoneId && coverageKey(item) === key))
      throw new AgentMuxError('This source is already included in project knowledge. Its original Zone is kept.', 'PROJECT_KNOWLEDGE_SOURCE_INCLUDED')
    const target = request(spaceId, source)
    const result = await files.stat(target)
    const observation = result.result
    const expectedKind = source.kind === 'markdown' ? 'file' : 'directory'
    if (observation.status !== 'observed' || observation.observation.entry.kind !== expectedKind)
      throw new AgentMuxError('message' in observation ? observation.message : 'Select an existing directory or Markdown file.', 'PROJECT_KNOWLEDGE_SOURCE_UNCONFIRMED')
    check(result.resource, source, original)
  }
  const remaining = old.sources.filter(item => projectSourceKey(item) !== projectSourceKey(source))
  const next = { spaceId, revision: expectedRevision + 1, sources: action === 'remove' ? remaining :
    remaining.length === old.sources.length ? [...remaining, source] : old.sources }
  const { diskDurability } = await spatial.commitOwnedResource({ key: key(spaceId), value: next, assertCurrent: async graph => {
    context?.signal?.throwIfAborted()
    await context?.assertCurrent?.()
    if (sources(graph,spaceId).revision !== expectedRevision) mismatch()
    if (action === 'add') mapped(graph, spaceId, source)
  } })
  return { ...next, diskDurability }
}

/** No body reads on navigation. Explicit search shares the existing knowledge scan budget across all roots. */
export async function projectKnowledge(input: ProjectKnowledgeQuery, files: FileReadOwner,
  spatial: AgentMuxSpatialStateStore, context?: AgentMuxRpcCallContext): Promise<ProjectKnowledgeListing> {
  const { spaceId } = input
  const current = await spatial.read()
  if (!current) mismatch()
  const listing: ProjectKnowledgeListing = { ...sources(current.graph, spaceId), documents: [], unavailable: [] }
  if (input.query === undefined) return listing
  const query = input.query.trim().toLocaleLowerCase()
  const signal = context?.signal
  let remaining = SEARCH_MAX_CANDIDATES, bytes = SEARCH_MAX_BYTES
  const seen = new Set<string>()
  for (const [sourceIndex, source] of listing.sources.entries()) {
    signal?.throwIfAborted()
    if (remaining <= 0) { listing.unavailable.push('File discovery limit reached. Narrow the source.'); break }
    try {
      const original = mapped(current.graph, spaceId, source)
      let paths = [source.path]
      if (source.kind === 'directory') {
        const directory = coverageKey(source)
        if (seen.has(directory)) continue
        const target = { ...request(spaceId, source), limit: remaining }
        const result = parseFileListResult(await files.list(target, signal ? { signal } : {}), target)
        if (result.result.status !== 'listed') throw new Error(result.result.status === 'unknown' ? result.result.message : 'Directory listing unavailable.')
        check(result.resource, source, original)
        seen.add(directory)
        if (!result.result.complete || result.result.omitted !== 'none')
          listing.unavailable.push(source.path + ': ' + (result.result.partialReason ?? result.result.omitted))
        paths = result.result.files.map(file => source.path === '.' ? file : source.path + '/' + file)
      }
      remaining -= Math.max(1, paths.length)
      for (const path of paths) {
        signal?.throwIfAborted()
        if (!/\.(md|markdown)$/iu.test(path)) continue
        const child: ProjectKnowledgeSource = { resource: source.resource, path, kind: 'markdown' }
        const identity = coverageKey(child)
        if (seen.has(identity)) continue
        seen.add(identity)
        if (!query || path.toLocaleLowerCase().includes(query)) {
          if (source.kind === 'markdown') {
            const observed = await files.stat(request(spaceId, source))
            if (observed.result.status !== 'observed' || observed.result.observation.entry.kind !== 'file') {
              listing.unavailable.push(path + ': ' + ('message' in observed.result ? observed.result.message : 'Markdown source is unavailable.'))
              continue
            }
            check(observed.resource, source, original)
          }
          listing.documents.push({ sourceIndex, path, snippet: null })
          continue
        }
        if (!bytes) { listing.unavailable.push('Content scan limit reached. Narrow the source.'); return listing }
        const maxBytes = Math.min(bytes,DOCUMENT_MAX_BYTES)
        bytes -= maxBytes
        const target = { ...request(spaceId, child), maxBytes }
        const result = parseFileReadResult(await files.read(target, { ...(signal ? { signal } : {}), maxFileBytes: maxBytes,
          onReadCost: cost => { bytes += Math.max(0, maxBytes - cost.payloadBytes) } }), target)
        if (result.result.status !== 'read') {
          listing.unavailable.push(path + ': ' + ('message' in result.result ? result.result.message : result.result.status))
          continue
        }
        const workspacePath = source.kind === 'markdown' ? original
          : (original === '.' ? '' : original + '/') + (source.path === '.' ? path : path.slice(source.path.length + 1))
        check(result.resource, child, workspacePath)
        const body = result.result.document.content
        const offset = body.toLocaleLowerCase().indexOf(query)
        if (offset >= 0) listing.documents.push({ sourceIndex, path, snippet: body.slice(Math.max(0,offset-40),offset+120) })
      }
    } catch (cause) {
      signal?.throwIfAborted()
      listing.unavailable.push(source.path + ': ' + (cause instanceof Error ? cause.message : String(cause)))
    }
  }
  return listing
}
