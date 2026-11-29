import type { AgentSessionHistoryDescriptor, AgentSessionHistoryMetadata } from '@agentmux/core'
import { agentCreationParent, type AgentMuxAgentParent } from '@agentmux/core/agent-derived-actions'
import { agentCreationParentAtSource, type AgentMuxSpatialGraph } from '@agentmux/core/spatial-graph'
import type { HostConfig } from '../../../shared/contracts'
import { FOCUS_BUCKETS, type FocusContext } from './focus-context'
import { focusContextIdentityKey } from './focus-context-identity'

const contextKey = (context: FocusContext) => focusContextIdentityKey(context.hostId, context.id)
const runtimeKey = (runtimeId: string, sessionId: string) => JSON.stringify([runtimeId, sessionId])

type Creation = {
  creator: string | null
  creatorContext: FocusContext | null
  creatorName: string
  kind: AgentMuxAgentParent['kind']
  parent: AgentMuxAgentParent
  originalCreator: string
  child: FocusContext
}
export type FocusAgentCreations = {
  parents: ReadonlyMap<string, Creation>
  children: ReadonlyMap<string, readonly Creation[]>
}

export type FocusCreationEdge = { from: string; to: string; creator: string; child: string }

export function focusSelectedCreations(creation: FocusAgentCreations, selected: string) {
  const parent = creation.parents.get(selected)
  const edges: FocusCreationEdge[] = [
    ...(parent?.creator ? [{ from: parent.creator, to: selected, creator: parent.creatorName, child: parent.child.name }] : []),
    ...(creation.children.get(selected) ?? []).map(({ child, creatorName }) => ({
      from: selected, to: contextKey(child), creator: creatorName, child: child.name
    }))
  ]
  const relatedKeys = new Set(edges.map(edge => edge.from === selected ? edge.to : edge.from))
  return { edges, relatedKeys }
}

function setUnique(index: Map<string, FocusContext | null>, key: string, context: FocusContext) {
  const previous = index.get(key)
  index.set(key, previous === undefined || previous === context ? context : null)
}

type CreationSource = Pick<AgentSessionHistoryDescriptor, 'hostId' | 'agentSessionId' | 'state'> & {
  history?: Pick<AgentSessionHistoryMetadata, 'creation' | 'executorId' | 'workspacePath' | 'toolExecution'> & {
    forkedFrom?: AgentSessionHistoryMetadata['forkedFrom'] | undefined
  }
}

/** A projection of the same durable metadata used by the collaboration map. */
export function focusAgentCreations(sources: readonly CreationSource[], contexts: readonly FocusContext[],
  hosts: readonly HostConfig[] = [], originalRuntimes?: ReadonlyMap<string, string>, sourceGraph?: AgentMuxSpatialGraph | null): FocusAgentCreations {
  const runtimeByHost = new Map(hosts.flatMap(host => host.kind === 'ssh' && host.runtimeId ? [[host.id, host.runtimeId] as const] : []))
  for (const [host, runtime] of originalRuntimes ?? []) runtimeByHost.set(host, runtime)
  const related = sources.flatMap(source => {
    if (source.state === 'deleted' || !source.history) return []
    const { forkedFrom, ...facts } = source.history
    const child = { ...facts, ...(forkedFrom ? { forkedFrom } : {}), agentSessionId: source.agentSessionId }
    const runtime = runtimeByHost.get(source.hostId)
    let parent = agentCreationParent(child, runtime)
    if (sourceGraph && runtime && !child.creation?.takeover && (!parent || parent.kind === 'spawn')) {
      try { parent = agentCreationParentAtSource(sourceGraph, runtime, child) ?? parent }
      catch { /* An unreadable association cannot override the child's confirmed facts. */ }
    }
    return parent ? [{ source, parent }] : []
  })
  if (!related.length) return { parents: new Map(), children: new Map() }
  const routes = new Map<string, FocusContext | null>()
  const runtimes = new Map<string, FocusContext | null>()
  for (const context of contexts) {
    if (context.kind !== 'agent') continue
    if (context.access) {
      const original = context.access.identity
      if (original.runtimeId) setUnique(runtimes, runtimeKey(original.runtimeId, original.agentSessionId), context)
    } else {
      const hostId = context.control?.hostId ?? context.hostId
      const sessionId = context.control?.agentSessionId ?? context.id
      setUnique(routes, focusContextIdentityKey(hostId, sessionId), context)
      const runtimeId = runtimeByHost.get(hostId)
      if (runtimeId) setUnique(runtimes, runtimeKey(runtimeId, sessionId), context)
    }
  }
  const exact = (hostId: string, sessionId: string) => {
    const route = routes.get(focusContextIdentityKey(hostId, sessionId))
    const runtimeId = runtimeByHost.get(hostId)
    return route === undefined && runtimeId ? runtimes.get(runtimeKey(runtimeId, sessionId)) : route
  }
  const tracked = new Map<string, Creation | null>()
  for (const { source, parent: creator } of related) {
    const child = exact(source.hostId, source.agentSessionId)
    if (!child) continue
    const parent = creator.owner.kind === 'local'
      ? exact(source.hostId, creator.agentSessionId)
      : runtimes.get(runtimeKey(creator.owner.runtimeId, creator.agentSessionId))
    const key = contextKey(child), creatorKey = parent ? contextKey(parent) : null
    if (key === creatorKey) continue
    const previous = tracked.get(key)
    const originalCreator = JSON.stringify([creator.owner.kind === 'local' ? ['host', source.hostId] : ['runtime', creator.owner.runtimeId],
      creator.agentSessionId, creator.run?.runId ?? null])
    const owner = creator.owner.kind === 'local' ? source.hostId : creator.owner.runtimeId
    const evidence = { kind: creator.kind, parent: creator, creator: creatorKey, creatorContext: parent ?? null,
      creatorName: parent?.name ?? `${creator.agentSessionId} · ${owner}`, originalCreator, child }
    tracked.set(key, previous === undefined ? evidence : previous && previous.creator === creatorKey &&
      previous.originalCreator === originalCreator ? previous : null)
  }
  const parents = new Map<string, Creation>(), children = new Map<string, Creation[]>()
  for (const [key, creation] of tracked) if (creation) {
    parents.set(key, creation)
    if (creation.creator) {
      const entries = children.get(creation.creator) ?? []
      entries.push(creation)
      children.set(creation.creator, entries)
    }
  }
  return { parents, children }
}

type Bucket = FocusContext['bucket']
type GroupedContexts = Record<Bucket, FocusContext[]>

export const focusCreationIndentLimit = 4
export type FocusCreationRow = {
  /** Visible ancestor columns whose next sibling still follows this row. */
  guides: readonly number[]
  depth: number
  childCount: number
  references: readonly { context: FocusContext; label: string | undefined }[]
  expanded: boolean
}
export type FocusCreationTree = {
  rows: ReadonlyMap<string, FocusCreationRow>
  groups: GroupedContexts
  revealAncestors: ReadonlySet<string>
}

/** Keep the pre-existing scan order for roots and siblings. Each accepted child has one tree home. */
export function focusCreationTree(groups: GroupedContexts, creation: FocusAgentCreations, visible: ReadonlySet<string>,
  collapsed: ReadonlySet<string>, section?: ReadonlyMap<string, { id: string; name: string }>, revealKey?: string): FocusCreationTree {
  const ordered = FOCUS_BUCKETS.flatMap(bucket => groups[bucket].map(context => ({ context, bucket })))
  const local = new Map(ordered.map(({ context }) => [contextKey(context), context.bucket]))
  const needsReference = (parent: string, child: string) => !local.has(child) || !local.has(parent) ||
    section?.get(parent)?.id !== section?.get(child)?.id || local.get(child) === 'attention'
  const parents = new Map<string, string>()
  for (const { context } of ordered) {
    const child = contextKey(context), parent = creation.parents.get(child)?.creator
    if (parent && !needsReference(parent, child)) parents.set(child, parent)
  }
  const checked = new Set<string>()
  for (const { context } of ordered) {
    const path = new Set<string>()
    let key: string | undefined = contextKey(context)
    while (key !== undefined && !checked.has(key)) {
      if (path.has(key)) {
        let cycle = key
        do {
          const next = parents.get(cycle)!
          parents.delete(cycle)
          cycle = next
        } while (cycle !== key)
        break
      }
      path.add(key)
      key = parents.get(key)
    }
    for (const item of path) checked.add(item)
  }
  const revealAncestors = new Set<string>()
  for (let key = revealKey && parents.get(revealKey); key; key = parents.get(key)) revealAncestors.add(key)
  const children = new Map<string, FocusContext[]>()
  for (const { context } of ordered) {
    const parent = parents.get(contextKey(context))
    if (parent) {
      const entries = children.get(parent) ?? []
      entries.push(context)
      children.set(parent, entries)
    }
  }
  const displayed: GroupedContexts = { attention: [], working: [], results: [], idle: [] }
  const rows = new Map<string, FocusCreationRow>()
  const noGuides: readonly number[] = []
  for (const { context, bucket } of ordered) {
    if (parents.has(contextKey(context))) continue
    const stack = [{ context, depth: 0, guides: noGuides }]
    while (stack.length) {
      const { context, depth, guides } = stack.pop()!
      const key = contextKey(context)
      const descendants = children.get(key) ?? []
      const references = (creation.children.get(key) ?? []).flatMap(({ child }) => {
        const childKey = contextKey(child)
        return needsReference(key, childKey) && visible.has(childKey)
          ? [{ context: child, label: local.has(childKey) ? section?.get(childKey)?.name : child.workspaceName }] : []
      })
      const expanded = !collapsed.has(key) || revealAncestors.has(key)
      rows.set(key, { depth, guides, childCount: descendants.length + references.length, references: expanded ? references : [], expanded })
      displayed[bucket].push(context)
      if (expanded && descendants.length) {
        const through = depth < focusCreationIndentLimit && descendants.length > 1 ? [...guides, depth] : guides
        for (let index = descendants.length - 1; index >= 0; index--) {
          stack.push({ context: descendants[index]!, depth: depth + 1, guides: index === descendants.length - 1 ? guides : through })
        }
      }
    }
  }
  return { rows, groups: displayed, revealAncestors }
}
