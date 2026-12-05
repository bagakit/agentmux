import { agentCreationParent, type AgentMuxAgentParent } from './agent-child-relation.js'
import { agentCreationParentAtSource } from './spatial-agent-open-contract.js'
import type { AgentMuxSpatialGraph } from './spatial-graph.js'
import type { AgentSessionHistoryDescriptor, AgentSessionHistoryMetadata } from './types.js'

type Address = Pick<AgentSessionHistoryDescriptor, 'hostId' | 'agentSessionId'>
type History = Partial<Pick<AgentSessionHistoryMetadata, 'creation' | 'executorId' | 'workspacePath' | 'toolExecution' | 'forkedFrom'>>
export type AgentCreationSource = Pick<AgentSessionHistoryDescriptor, 'hostId' | 'agentSessionId' | 'state'> & {
  history?: History | undefined
}
export type AgentRelationSubject = { hostId?: string; runtimeId?: string; agentSessionId: string }
export type AgentCreationEdge = { child: string; parent: string; relation: AgentMuxAgentParent }
export type AgentCreationPath = {
  child: string
  parent: string
  hops: number
  /** Expand only on demand. Keys run from the visible ancestor to the child, inclusive. */
  path(): readonly string[]
}
export type AgentCreationIndex = {
  direct: ReadonlyMap<string, AgentCreationEdge>
  status(key: string): 'linked' | 'root' | 'unknown'
  subject(key: string): AgentRelationSubject | undefined
  project(visible: ReadonlySet<string>): ReadonlyMap<string, AgentCreationPath>
}

/** Keys are scoped to an authorized read. A Host alias never matches an unrelated Runtime name. */
export function agentRelationKey(subject: Address, runtimeId?: string): string {
  return JSON.stringify(runtimeId ? ['runtime', runtimeId, subject.agentSessionId] : [subject.hostId, subject.agentSessionId])
}

function originalParent(source: AgentCreationSource, history: History, runtimeId?: string, graph?: AgentMuxSpatialGraph | null) {
  const { creation, forkedFrom, executorId, workspacePath, toolExecution } = history
  const child = { agentSessionId: source.agentSessionId, ...(creation && { creation }), ...(forkedFrom && { forkedFrom }) }
  const direct = agentCreationParent(child, runtimeId)
  if (toolExecution?.bindingId && !creation?.takeover && (!direct || direct.kind === 'spawn')) {
    // An execution binding can carry its creation at the source Runtime only.
    if (!graph || !runtimeId || !executorId || !workspacePath) return undefined
    try {
      return agentCreationParentAtSource(graph, runtimeId, {
        ...child, executorId, workspacePath, ...(toolExecution && { toolExecution })
      }) ?? direct
    } catch {
      // A missing source association does not establish that this is a root.
      return undefined
    }
  }
  return direct
}

/** A local read model over authorized records. No history, prompt, or view state is copied into the index. */
export function agentCreationIndex(sources: readonly AgentCreationSource[], options: {
  runtimeFor?(hostId: string): string | undefined
  sourceGraph?: AgentMuxSpatialGraph | null
} = {}): AgentCreationIndex {
  const subjects = new Map<string, AgentRelationSubject>()
  const direct = new Map<string, AgentCreationEdge>()
  const roots = new Map<string, string>()
  const invalid = new Set<string>()
  const aliases = new Set<string>()
  function reject(key: string) {
    invalid.add(key)
    direct.delete(key)
    roots.delete(key)
  }
  for (const source of sources) {
    const { hostId, agentSessionId, history } = source
    const runtimeId = options.runtimeFor?.(hostId)
    const child = agentRelationKey(source, runtimeId)
    if (source.state === 'deleted') { reject(child); continue }
    if (invalid.has(child) || !history?.creation) continue
    const { creation } = history
    if (creation.persistence === 'unconfirmed') { reject(child); continue }
    const relation = originalParent(source, history, runtimeId, options.sourceGraph)
    if (relation === undefined) { reject(child); continue }
    const existing = subjects.get(child)
    if (existing?.hostId && existing.hostId !== hostId) aliases.add(child)
    subjects.set(child, { agentSessionId, ...(runtimeId && { runtimeId }), ...(!aliases.has(child) && { hostId }) })
    if (!relation) {
      if (direct.has(child) || (roots.has(child) && roots.get(child) !== creation.createOperationId) ||
          history.forkedFrom || creation.takeover) reject(child)
      else roots.set(child, creation.createOperationId)
      continue
    }
    const parentRuntime = relation.owner.kind === 'local' ? runtimeId : relation.owner.runtimeId
    const parent = agentRelationKey({ hostId, agentSessionId: relation.agentSessionId }, parentRuntime)
    const prior = direct.get(child)
    if (child === parent || roots.has(child) || prior && (prior.parent !== parent ||
      prior.relation.createOperationId !== relation.createOperationId || prior.relation.kind !== relation.kind ||
      prior.relation.run?.runId !== relation.run?.runId)) {
      reject(child)
      continue
    }
    direct.set(child, { child, parent, relation })
    if (!subjects.has(parent)) subjects.set(parent, { agentSessionId: relation.agentSessionId,
      ...(parentRuntime && { runtimeId: parentRuntime }), ...(relation.owner.kind === 'local' && { hostId }) })
  }

  // Resolve cycles once per catalogue. A malformed loop has no tree position.
  const settled = new Set<string>()
  for (const start of direct.keys()) {
    if (settled.has(start)) continue
    const trail = new Set<string>()
    let key = start
    while (!settled.has(key) && direct.has(key)) {
      if (trail.has(key)) {
        while (direct.has(key)) {
          const parent = direct.get(key)!.parent
          reject(key)
          key = parent
        }
        break
      }
      trail.add(key)
      key = direct.get(key)!.parent
    }
    for (const item of trail) settled.add(item)
  }
  for (const [key, edge] of direct) if (invalid.has(edge.parent)) direct.delete(key)
  for (const key of invalid) subjects.delete(key)
  return {
    direct,
    status: key => direct.has(key) ? 'linked' : roots.has(key) ? 'root' : 'unknown',
    subject: key => subjects.get(key),
    project: visible => projectPaths(direct, visible)
  }
}

/** Share hidden suffixes between branches. Space and work are linear in the visited links. */
function projectPaths(direct: ReadonlyMap<string, AgentCreationEdge>, visible: ReadonlySet<string>) {
  const result = new Map<string, AgentCreationPath>()
  const nearest = new Map<string, { parent: string; hops: number } | null>()
  for (const child of visible) {
    if (!direct.has(child)) continue
    const hidden: string[] = []
    let key = direct.get(child)!.parent
    while (!visible.has(key) && !nearest.has(key) && direct.has(key)) {
      hidden.push(key)
      key = direct.get(key)!.parent
    }
    let ancestor = visible.has(key) ? { parent: key, hops: 0 } : nearest.get(key) ?? null
    for (let i = hidden.length - 1; i >= 0; --i) {
      if (ancestor) ancestor = { parent: ancestor.parent, hops: ancestor.hops + 1 }
      nearest.set(hidden[i]!, ancestor)
    }
    if (!ancestor) continue
    const { parent } = ancestor
    result.set(child, { child, parent, hops: ancestor.hops + 1, path() {
      const keys = [child]
      for (let key = child; key !== parent;) {
        key = direct.get(key)!.parent
        keys.push(key)
      }
      return keys.reverse()
    } })
  }
  return result
}
