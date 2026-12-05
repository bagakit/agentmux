import { isDeepStrictEqual } from 'node:util'
import { agentCreationIndex, agentRelationKey } from './agent-creation-index.js'
import { parseAgentCreationParent, type AgentMuxAgentParent } from './agent-child-relation.js'
import { AgentMuxError } from './errors.js'
import { rpcCount, rpcRecord, rpcString } from './rpc-data.js'
import type { AgentSessionHistoryDescriptor } from './types.js'

export type AgentMuxCreationPathQuery = {
  hostId: string
  expectedRuntimeId: string
  agentSessionId: string
  /** Stop at this exact ancestor on the same execution Runtime. */
  ancestorSessionId?: string
  /** Per-page hop budget. A new query can start at the last verified ancestor. */
  limit?: number
}
export type AgentMuxCreationPathResult = {
  query: AgentMuxCreationPathQuery
  /** Original direct edges from the highest verified ancestor down to query.agentSessionId. */
  path: readonly { childSessionId: string; parent: AgentMuxAgentParent }[]
  hops: number
  end: 'ancestor' | 'root' | 'more' | 'scope' | 'unknown'
  next: AgentMuxCreationPathQuery | null
}

const pageSize = (query: AgentMuxCreationPathQuery) => query.limit ?? 32
export function parseAgentCreationPathQuery(value: unknown): AgentMuxCreationPathQuery {
  const p = rpcRecord(value, ['hostId', 'expectedRuntimeId', 'agentSessionId', 'ancestorSessionId', 'limit'])
  const exact = (value: unknown) => {
    const id = rpcString(value, 'Exact creation path identity')
    if (id === 'self' || id !== id.trim()) throw new AgentMuxError('Use an exact creation path identity.', 'INVALID_CONTROL_REQUEST')
    return id
  }
  const query = { hostId: exact(p.hostId), expectedRuntimeId: exact(p.expectedRuntimeId), agentSessionId: exact(p.agentSessionId),
    ...(p.ancestorSessionId === undefined ? {} : { ancestorSessionId: exact(p.ancestorSessionId) }),
    ...(p.limit === undefined ? {} : { limit: rpcCount(p.limit, 32, 100) }) }
  if (query.ancestorSessionId === query.agentSessionId || query.limit === 0)
    throw new AgentMuxError('Choose a distinct ancestor and a page size from 1 to 100.', 'INVALID_CONTROL_REQUEST')
  return query
}

const invalid = (): never => { throw new AgentMuxError('The creation path does not match the original query or direct records.', 'CONTROL_PROTOCOL_ERROR') }
const parentRuntime = (parent: AgentMuxAgentParent, local: string) => parent.owner.kind === 'local' ? local : parent.owner.runtimeId

/** Never trust a forwarded path to change the selected owner, cross a second owner or invent a distance. */
export function parseAgentCreationPathResult(value: unknown, query: AgentMuxCreationPathQuery, managedSessionId?: string): AgentMuxCreationPathResult {
  const p = rpcRecord(value, ['query', 'path', 'hops', 'end', 'next'], 'CONTROL_PROTOCOL_ERROR')
  const end = p.end
  if (!isDeepStrictEqual(p.query, query) || !Array.isArray(p.path) || p.hops !== p.path.length || p.path.length > pageSize(query) ||
      end !== 'ancestor' && end !== 'root' && end !== 'more' && end !== 'scope' && end !== 'unknown') return invalid()
  if (managedSessionId !== undefined && (managedSessionId !== query.agentSessionId || p.path.length > 1 ||
      p.path.length === 1 && end !== 'scope' && end !== 'ancestor')) return invalid()
  const path = p.path.map(item => {
    const row = rpcRecord(item, ['childSessionId', 'parent'], 'CONTROL_PROTOCOL_ERROR')
    return { childSessionId: rpcString(row.childSessionId, 'Child Session'), parent: parseAgentCreationParent(row.parent) }
  })
  let id = query.agentSessionId, runtime = query.expectedRuntimeId
  const seen = new Set([id])
  for (let i = path.length - 1; i >= 0; i--) {
    const { childSessionId, parent } = path[i]!
    if (runtime !== query.expectedRuntimeId || childSessionId !== id || id === query.ancestorSessionId) return invalid()
    id = parent.agentSessionId
    runtime = parentRuntime(parent, query.expectedRuntimeId)
    if (runtime === query.expectedRuntimeId && seen.has(id)) return invalid()
    seen.add(id)
  }
  if ((end === 'ancestor') !== (runtime === query.expectedRuntimeId && id === query.ancestorSessionId) ||
      runtime !== query.expectedRuntimeId && end !== 'scope' ||
      end === 'more' && path.length !== pageSize(query) || end === 'scope' && !path.length) return invalid()
  const next = end === 'more' ? { ...query, agentSessionId: id } : null
  if (!isDeepStrictEqual(p.next, next)) return invalid()
  return { query, path, hops: path.length, end, next }
}

/** Read only exact metadata selectors. The shared index owns parent choice, conflicts, cycles and distance. */
export async function readAgentCreationPath(query: AgentMuxCreationPathQuery, selfOnly: boolean,
  read: (agentSessionId: string) => Promise<readonly AgentSessionHistoryDescriptor[]>): Promise<AgentMuxCreationPathResult> {
  const { hostId, expectedRuntimeId, agentSessionId } = query
  const options = { runtimeFor: () => expectedRuntimeId }
  const first = agentRelationKey({ hostId, agentSessionId }, expectedRuntimeId)
  const sources: AgentSessionHistoryDescriptor[] = []
  const visited = new Set<string>()
  let id = agentSessionId, last = first
  let end: AgentMuxCreationPathResult['end'] = 'unknown'
  while (!visited.has(id)) {
    visited.add(id)
    const rows = await read(id)
    if (rows.length !== 1) break
    const source = rows[0]!
    if (source.agentSessionId !== id || source.hostId !== hostId) return invalid()
    sources.push(source)
    const key = agentRelationKey(source, expectedRuntimeId)
    const one = agentCreationIndex([source], options)
    last = key
    // A retained endpoint can be verified even if its own earlier creation was never recorded.
    if (id === query.ancestorSessionId) { end = 'ancestor'; break }
    if (one.status(key) === 'unknown') break
    const direct = one.direct.get(key)
    if (!direct) { end = 'root'; break }
    if (sources.length > pageSize(query)) { end = 'more'; break }
    const parent = one.subject(direct.parent)!
    if (selfOnly || parent.runtimeId !== expectedRuntimeId) {
      last = direct.parent
      end = parent.runtimeId === expectedRuntimeId && parent.agentSessionId === query.ancestorSessionId ? 'ancestor' : 'scope'
      break
    }
    id = parent.agentSessionId
  }
  const index = agentCreationIndex(sources, options)
  const projected = index.project(new Set([first, last])).get(first)
  if (first !== last && !projected) end = 'unknown'
  const path = projected?.path().slice(1).map(child => ({
    childSessionId: index.subject(child)!.agentSessionId, parent: index.direct.get(child)!.relation
  })) ?? []
  return { query, path, hops: projected?.hops ?? 0, end,
    next: end === 'more' ? { ...query, agentSessionId: id } : null }
}
