import { agentCreationIndex, agentRelationKey, type AgentCreationPath, type AgentCreationSource, type AgentMuxAgentParent } from '@agentmux/core/agent-derived-actions'
import type { AgentMuxSpatialGraph } from '@agentmux/core/spatial-graph'
import type { HostConfig } from '../../../shared/contracts'
import { COLLABORATION_LABELS, collaborationPathTitle } from './collaboration-relation-presentation'
import { FOCUS_BUCKETS, type FocusContext } from './focus-context'
import { focusContextIdentityKey } from './focus-context-identity'

const contextKey = (context: FocusContext) => focusContextIdentityKey(context.hostId, context.id)

type RecordedCreation = { createdAt: number; childRunId?: string }
type Creation = Partial<RecordedCreation> & {
  creator: string | null
  creatorContext: FocusContext | null
  incoming: FocusCreationPort
  kind: AgentMuxAgentParent['kind']
  parent: AgentMuxAgentParent
  child: FocusContext
}

type ParentKind = AgentMuxAgentParent['kind']
const originLabel = {
  spawn: 'Created by', fork: 'Forked from', takeover: 'Took over from',
  custom: 'Derived from', experience: 'Derived from'
} satisfies Record<ParentKind, string>
type DirectKind = 'creation' | 'derivation'
const directKind = (source: ParentKind): DirectKind => source === 'spawn' ? 'creation' : 'derivation'
type CreationStep = { from: string; to: string; kind: DirectKind; source: ParentKind }

export type FocusCreationPath = {
  kind: DirectKind | 'path'
  hops: number
  labels(): string
  steps(): readonly CreationStep[]
}
export function focusCreationStepLabel({ kind, source }: CreationStep, chinese = false) {
  if (chinese) return kind === 'creation' ? '创建' : `派生（${source}）`
  return kind === 'creation' ? COLLABORATION_LABELS.creation : `${COLLABORATION_LABELS.derivation} (${source})`
}

export function focusPathDetail(path: FocusCreationPath, chinese = false) {
  return path.steps().map(step => `${step.from} → ${step.to} · ${focusCreationStepLabel(step, chinese)}`).join('\n')
}

export type FocusCreationPort = { kind: FocusCreationPath['kind']; title: string }
type Connection = { child: FocusContext; creator: FocusContext; path: FocusCreationPath }
type Projection = { parents: Map<string, Connection>; children: Map<string, Connection[]> }
export type FocusAgentCreations = {
  parents: ReadonlyMap<string, Creation>
  created: ReadonlyMap<string, RecordedCreation | null>
  children: ReadonlyMap<string, readonly AgentMuxAgentParent[]>
  project(visible?: ReadonlySet<string>): Projection
  index: ReturnType<typeof agentCreationIndex>
  originalKey(subject: { hostId: string; agentSessionId: string }): string
  contextIdentity(context: FocusContext): string | undefined
  endpoint(key: string): FocusContext | null | undefined
  ambiguous: ReadonlySet<string>
  describe(edge: AgentCreationPath): FocusCreationPath
}

export type FocusCreationEdge = { from: string; to: string; creator: string; child: string } & (
  | { kind: DirectKind; via?: never; origin?: { at: number; parentRunId: string; childRunId?: string } }
  | { kind: 'path'; via: FocusCreationPath }
)

function creationOrigin(parent: AgentMuxAgentParent, recorded: Partial<RecordedCreation> | null | undefined) {
  const parentRunId = parent.run?.runId
  if (!parentRunId || recorded?.createdAt === undefined) return
  return { at: recorded.createdAt, parentRunId, ...(recorded.childRunId && { childRunId: recorded.childRunId }) }
}

function directCreation(creation: FocusAgentCreations, child: FocusContext, creator: FocusContext) {
  const from = contextKey(creator), to = contextKey(child)
  const direct = creation.parents.get(to)!
  const origin = direct.creator === from && creationOrigin(direct.parent, direct)
  return { from, to, creator: creator.name, child: child.name, kind: directKind(direct.kind), ...(origin && { origin }) }
}

type TimelineCard = Pick<FocusContext, 'hostId' | 'id' | 'name'> & { current?: FocusContext | undefined }

/** Retained rows can outlive their Focus cards. Join unique visible endpoints to dated direct operations only. */
export function focusTimelineCreations(creation: FocusAgentCreations, visible: ReadonlyMap<string, TimelineCard>) {
  const edges: FocusCreationEdge[] = []
  if (!creation.index.direct.size || visible.size < 2) return edges
  const tracks = new Map<string, string | null>()
  for (const [key, { hostId, id, current }] of visible) {
    if (key !== focusContextIdentityKey(hostId, id)) continue
    const subject = current ? creation.contextIdentity(current) : creation.originalKey({ hostId, agentSessionId: id })
    if (!subject || creation.ambiguous.has(subject)) continue
    if (current && (current.kind !== 'agent' || contextKey(current) !== key || creation.endpoint(subject) !== current)) continue
    tracks.set(subject, tracks.has(subject) ? null : key)
  }
  for (const [subject, to] of tracks) {
    const edge = creation.index.direct.get(subject)
    const from = edge && tracks.get(edge.parent)
    if (!edge || !from || !to) continue
    const origin = creationOrigin(edge.relation, creation.created.get(subject))
    if (origin) edges.push({ from, to, creator: visible.get(from)!.name, child: visible.get(to)!.name,
      kind: directKind(edge.relation.kind), origin })
  }
  return edges
}

export function focusSelectedCreations(creation: FocusAgentCreations, selected: string, visible?: ReadonlySet<string>) {
  const { parents, children } = creation.project(visible)
  const parent = parents.get(selected)
  const incomingPaths = new Map<string, FocusCreationPort>()
  const edges: FocusCreationEdge[] = [...(parent ? [parent] : []), ...(children.get(selected) ?? [])].map(({ child, creator, path }) => {
    const edge = { from: contextKey(creator), to: contextKey(child), creator: creator.name, child: child.name }
    if (path.kind !== 'path') return directCreation(creation, child, creator)
    // The path ends on the same port. Keep the direct source available even
    // when the nearest visible ancestor is several steps away.
    const original = creation.parents.get(edge.to)!.incoming
    incomingPaths.set(edge.to, { kind: 'path', title: `${collaborationPathTitle(path.hops)} · ${original.title}` })
    return { ...edge, kind: 'path', via: path }
  })
  const relatedKeys = new Set(edges.map(edge => edge.from === selected ? edge.to : edge.from))
  return { edges, relatedKeys, incomingPaths }
}

/** A projection of the same durable metadata used by the collaboration map. */
export function focusCreationDirectory(sources: readonly (AgentCreationSource & { history?: { createdAt?: number } | undefined })[],
  hosts: readonly HostConfig[] = [], originalRuntimes?: ReadonlyMap<string, string>, sourceGraph?: AgentMuxSpatialGraph | null) {
  const runtimeByHost = new Map(hosts.flatMap(host => host.kind === 'ssh' && host.runtimeId ? [[host.id, host.runtimeId] as const] : []))
  const runtimeFor = (host: string) => originalRuntimes?.get(host) ?? runtimeByHost.get(host)
  const index = agentCreationIndex(sources, { runtimeFor, sourceGraph: sourceGraph ?? null })
  const endpoints = new Set<string>()
  for (const edge of index.direct.values()) { endpoints.add(edge.child); endpoints.add(edge.parent) }

  const originalKey = (subject: { hostId: string; agentSessionId: string }) => agentRelationKey(subject, runtimeFor(subject.hostId))
  // Keep the child's recorded creation instant only for a unique, accepted
  // operation. A current Session or the first visible work cannot date an edge.
  const created = new Map<string, RecordedCreation | null>()
  if (index.direct.size) for (const source of sources) {
    if (!source.history?.creation) continue
    const key = originalKey(source), edge = index.direct.get(key)
    if (!edge) continue
    const { creation, createdAt } = source.history
    created.set(key, !created.has(key) && creation.createOperationId === edge.relation.createOperationId &&
      createdAt !== undefined && Number.isFinite(createdAt) ? { createdAt, ...(creation.createdRun && { childRunId: creation.createdRun.runId }) } : null)
  }
  return { index, endpoints, originalKey, created }
}

/** Bind current cards only after resolving the durable graph, including ambiguous aliases. */
export function focusAgentCreations({ index, endpoints, originalKey, created }: ReturnType<typeof focusCreationDirectory>,
  contexts: readonly FocusContext[]): FocusAgentCreations {
  const direct = new Map<string, FocusContext | null>(), aliases = new Map<string, FocusContext | null>()
  function identity(context: FocusContext) {
    if (context.access) {
      const original = context.access.identity
      return original.runtimeId ? agentRelationKey({ hostId: context.hostId, agentSessionId: original.agentSessionId }, original.runtimeId) : undefined
    }
    const hostId = context.control?.hostId ?? context.hostId
    return originalKey({ hostId, agentSessionId: context.control?.agentSessionId ?? context.id })
  }

  // Prefer the actual recorded Host over a display alias. Keep ambiguity as a
  // boundary in the projected graph, never as a hidden intermediate vertex.
  if (endpoints.size) for (const context of contexts) {
    if (context.kind !== 'agent') continue
    const key = identity(context)
    if (!key || !endpoints.has(key)) continue
    const owner = !context.access && index.subject(key)?.hostId === (context.control?.hostId ?? context.hostId) ? direct : aliases
    const prior = owner.get(key)
    owner.set(key, prior === undefined || prior === context ? context : null)
  }
  const endpoint = (key: string) => direct.has(key) ? direct.get(key) : aliases.get(key)
  const label = (key: string) => {
    const subject = index.subject(key)!
    return endpoint(key)?.name ?? [subject.agentSessionId, subject.hostId ?? subject.runtimeId].filter(Boolean).join(' · ')
  }

  const ambiguous = new Set<string>()
  for (const key of endpoints) if (endpoint(key) === null) ambiguous.add(key)
  function describe(edge: AgentCreationPath): FocusCreationPath {
    const kind = edge.hops > 1 ? 'path' : directKind(index.direct.get(edge.child)!.relation.kind)
    let details: CreationStep[] | undefined, names: string | undefined
    function steps() {
      if (details) return details
      const keys = edge.path()
      details = []
      let from = label(keys[0]!)
      for (let i = 1; i < keys.length; i++) {
        const child = keys[i]!
        const source = index.direct.get(child)!.relation.kind, to = label(child)
        details.push({ from, to, source, kind: directKind(source) })
        from = to
      }
      return details
    }
    function labels() {
      if (names !== undefined) return names
      const parts = steps()
      names = [parts[0]!.from, ...parts.map(part => part.to)].join(' → ')
      return names
    }
    return { kind, hops: edge.hops, labels, steps }
  }

  const parents = new Map<string, Creation>(), children = new Map<string, AgentMuxAgentParent[]>()
  for (const edge of index.direct.values()) {
    const child = endpoint(edge.child), creatorContext = endpoint(edge.parent) ?? null
    const creator = creatorContext && contextKey(creatorContext)
    if (child === null || child && contextKey(child) === creator) continue
    if (child) {
      const kind = directKind(edge.relation.kind)
      const incoming = { kind, title: `${originLabel[edge.relation.kind]} ${label(edge.parent)}` }
      parents.set(contextKey(child), { creator, creatorContext, incoming, child, kind: edge.relation.kind, parent: edge.relation,
        ...created.get(edge.child) })
    }
    if (creator) {
      const entries = children.get(creator) ?? []
      entries.push(edge.relation)
      children.set(creator, entries)
    }
  }

  // One filtered collection is shared by every lane. Mounting, scrolling and
  // collapsing a branch do not change which Agents are in that collection.
  let last: { visible: ReadonlySet<string> | undefined; result: Projection } | undefined
  function project(visible?: ReadonlySet<string>) {
    if (last && last.visible === visible) return last.result
    const keys = new Set<string>()
    for (const key of endpoints) {
      const context = endpoint(key)
      if (context === null || context && (!visible || visible.has(contextKey(context)))) keys.add(key)
    }
    const result: Projection = { parents: new Map(), children: new Map() }
    for (const edge of index.project(keys).values()) {
      const child = endpoint(edge.child), creator = endpoint(edge.parent)
      if (!child || !creator) continue
      const connection = { child, creator, path: describe(edge) }
      result.parents.set(contextKey(child), connection)
      const key = contextKey(creator), list = result.children.get(key) ?? []
      list.push(connection)
      result.children.set(key, list)
    }
    last = { visible, result }
    return result
  }
  return { parents, created, children, project, index, originalKey, contextIdentity: identity, endpoint, ambiguous, describe }
}

type Bucket = FocusContext['bucket']
type GroupedContexts = Record<Bucket, FocusContext[]>

export const focusCreationIndentLimit = 4
export type FocusCreationRow = {
  /** Visible ancestor columns whose next sibling still follows this row. */
  guides: readonly number[]
  depth: number
  childCount: number
  path?: FocusCreationPath | undefined
  references: readonly { context: FocusContext; label: string | undefined; path: FocusCreationPath }[]
  expanded: boolean
}
export type FocusCreationTree = {
  rows: ReadonlyMap<string, FocusCreationRow>
  groups: GroupedContexts
  revealAncestors: ReadonlySet<string>
}

/** Keep the pre-existing scan order for roots and siblings. Each accepted child has one tree home. */
export function focusCreationTree(groups: GroupedContexts, creation: FocusAgentCreations, visible: ReadonlySet<string>,
  collapsed: ReadonlySet<string>, section?: ReadonlyMap<string, { id: string; name: string }>, revealKey?: string,
  place?: (key: string, bucket: Bucket) => Bucket): FocusCreationTree {
  const projected = creation.project(visible)
  const ordered = FOCUS_BUCKETS.flatMap(bucket => groups[bucket].map(context => ({ context, bucket })))
  const local = new Map(ordered.map(({ context }) => [contextKey(context), context.bucket]))
  const needsReference = (parent: string, child: string) => !local.has(child) || !local.has(parent) ||
    section?.get(parent)?.id !== section?.get(child)?.id || local.get(child) === 'attention'
  const parents = new Map<string, string>()
  for (const { context } of ordered) {
    const child = contextKey(context), creator = projected.parents.get(child)?.creator, parent = creator && contextKey(creator)
    if (parent && !needsReference(parent, child)) parents.set(child, parent)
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
      const references = (projected.children.get(key) ?? []).flatMap(({ child, path }) => {
        const childKey = contextKey(child)
        return needsReference(key, childKey) && visible.has(childKey)
          ? [{ context: child, path, label: local.has(childKey) ? section?.get(childKey)?.name : child.workspaceName }] : []
      })
      const expanded = !collapsed.has(key) || revealAncestors.has(key)
      // An empty branch would wake every unrelated root card on a single update.
      const childCount = descendants.length + references.length
      if (depth || childCount) rows.set(key, { depth, guides, path: depth ? projected.parents.get(key)?.path : undefined,
        childCount, references: expanded ? references : [], expanded })
      displayed[place?.(key, bucket) ?? bucket].push(context)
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
