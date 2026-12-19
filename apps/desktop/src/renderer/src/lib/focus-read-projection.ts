import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import { FOCUS_EXCERPT_MAX, FOCUS_PAGE_DEFAULT, focusContextReferenceKey, parseFocusParams, parseFocusResult, parseFocusSource,
  type AgentMuxFocusMember, type AgentMuxFocusScope, type AgentMuxFocusSource, type FocusMethod, type FocusParams, type FocusResults } from '@agentmux/core/focus-control'
import { createAgentDirectorySelector, filterAgentDirectory } from './agent-directory'
import { focusAgentSourceRoutes } from './focus-agent-directory-sources'
import { focusAgentPinKeys, savedFocusAgentPinKeys } from './focus-agent-pins'
import type { AppState } from '../store'
import { folderSpaceFacts } from '@agentmux/core/space-folder'
import { createFocusProjectionSelector } from './focus-context'
import { createFocusContextIdentitySelector, focusContextIdentityKey } from './focus-context-identity'
import { deriveFocusProjectLanes } from './focus-project-lanes'
import { deriveFocusCollectionLanes } from './focus-collection-lanes'
import { focusGroupReadScope } from './focus-group-reference'
import { workbenchSelectionCatalog } from './desktop-focus-navigation'
import { workbenchNavigationTabs } from './workbench-navigation-catalog'
import { memberSpaceInputTarget } from './space-mount-view'

export type FocusReadLocations = { known: boolean; executionFor: Parameters<ReturnType<typeof createFocusContextIdentitySelector>>[5];
  originalGraph?: Parameters<ReturnType<typeof createFocusContextIdentitySelector>>[7] }
const unknownLocations: FocusReadLocations = { known: false, executionFor: () => null }

const hash = (value: unknown) => bytesToHex(sha256(utf8ToBytes(JSON.stringify(value))))
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0
type Cursor = { version: 1; source: AgentMuxFocusSource; request: string; membership: string; after: string }
const encode = (value: Cursor) => encodeURIComponent(JSON.stringify(value))
function cursor(value: string | undefined): Cursor | null {
  if (!value) return null
  try {
    const parsed = JSON.parse(decodeURIComponent(value)) as Cursor
    return parsed.version === 1 && typeof parsed.request === 'string' && typeof parsed.membership === 'string' && typeof parsed.after === 'string'
      ? { ...parsed, source: parseFocusSource(parsed.source) } : null
  } catch { return null }
}

type FocusReadReference = readonly [key: string, reference: { hostId: string; contextId: string }]
type FocusReadGroup = {
  scope: AgentMuxFocusScope; name: string; identityStatus: 'confirmed' | 'unconfirmed'
  references: Set<string>; topicWorkspaces: Set<string>
}
type ReadProjection = ReturnType<ReturnType<typeof createFocusProjectionSelector>>
type GroupInputs = Pick<AppState, 'config' | 'scratchTopicSnapshots' | 'spaceZoneBindings' | 'topicCategories'>

function groupFocusReadDirectory(state: GroupInputs, now: number,
  projection: ReadProjection, catalog: ReturnType<typeof workbenchSelectionCatalog>,
  identities: ReturnType<ReturnType<typeof createFocusContextIdentitySelector>>['placements'], byReference: ReadonlySet<string>) {
  const contexts = [...projection.contexts, ...projection.coordinationContexts]
  const raw = deriveFocusProjectLanes([...projection.laneContexts, ...projection.coordinationContexts], state.config, undefined, identities, now, state.scratchTopicSnapshots)
  const lanes = deriveFocusCollectionLanes(raw, catalog, { bindings: state.spaceZoneBindings, categories: state.topicCategories })
  const resources = [...state.config?.workspaces ?? [], ...contexts.flatMap(context => context.workspace ? [context.workspace] : [])]
  const groups = new Map<string, FocusReadGroup>()
  for (const lane of lanes) {
    const scope = focusGroupReadScope(lane, resources)
    if (!scope) continue
    const key = JSON.stringify(scope), prior = groups.get(key)
    const group = prior ?? { scope, name: lane.collection ? lane.name : resources.find(resource => resource.hostId === lane.hostId && resource.id === lane.projectWorkspaceId)?.name ?? lane.labels[0] ?? lane.name,
      identityStatus: lane.collection && !lane.collection.confirmed || lane.locationUnconfirmed ? 'unconfirmed' as const : 'confirmed' as const,
      references: new Set<string>(), topicWorkspaces: new Set<string>() }
    for (const ref of lane.contextRefs) group.references.add(focusContextIdentityKey(ref.hostId, ref.id))
    for (const topic of lane.collection?.topics ?? []) group.topicWorkspaces.add(topic.workspaceId)
    groups.set(key, group)
  }
  const directory = [...groups].sort(([a], [b]) => compare(a, b))
  const byScope = new Map(directory.map(([key, group]) => {
    const keys = [...group.references].sort(compare)
    const members: FocusReadReference[] = keys.map(key => {
      const [hostId, contextId] = JSON.parse(key) as [string, string]
      return [key, { hostId, contextId }]
    })
    return [key, { group, keys, members, positions: new Map(keys.map((key, index) => [key, index])),
      membership: hash([keys, keys.map(key => [key, true, byReference.has(key)])]),
      memberUnknown: keys.some(key => !byReference.has(key)) }] as const
  }))
  const directoryMembership = hash([...byScope].map(([key, scope]) => [key, scope.keys]))
  return { byScope, directory, directoryMembership, positions: new Map(directory.map(([key], index) => [key, index])) }
}

function projectFocusReadDirectory(state: AppState, locations: FocusReadLocations,
  projection: ReadProjection, catalog: ReturnType<typeof workbenchSelectionCatalog>,
  tabs: ReturnType<typeof workbenchNavigationTabs>) {
  const contexts = [...projection.contexts, ...projection.coordinationContexts]
  const identities = createFocusContextIdentitySelector()(catalog, tabs, contexts,
    state.config, state.layouts, locations.executionFor, locations.known, locations.originalGraph).placements
  const byReference = new Set(contexts.map(context => focusContextIdentityKey(context.hostId, context.id)))
  const sessions = new Map(state.sessions.map(session => [focusContextIdentityKey(session.hostId, session.id), session]))
  // Exact-member reads share the identity index without deriving project membership.
  const { config, scratchTopicSnapshots, spaceZoneBindings, topicCategories } = state
  const inputs = { config, scratchTopicSnapshots, spaceZoneBindings, topicCategories }
  let grouped: ReturnType<typeof groupFocusReadDirectory> | undefined
  return { byReference, identities, sessions, groups(now: number) {
    return grouped ??= groupFocusReadDirectory(inputs, now, projection, catalog, identities, byReference)
  } }
}

// The selector also holds raw comparison inputs. Retire both with the snapshot.
type ReadCache = {
  select: ReturnType<typeof createFocusProjectionSelector>
  previous?: { facts: readonly unknown[]; directory: ReturnType<typeof projectFocusReadDirectory> }
}
const directories = new WeakMap<AppState['sessions'], ReadCache>()

/** Pagination retains only the index of unchanged accepted facts, never a stale page. */
function focusReadDirectory(state: AppState, locations: FocusReadLocations) {
  let cache = directories.get(state.sessions)
  if (!cache) {
    cache = { select: createFocusProjectionSelector() }
    directories.set(state.sessions, cache)
  }
  const projection = cache.select(state, true, 'metadata', true)
  const catalog = workbenchSelectionCatalog(state), tabs = workbenchNavigationTabs(state.tabs)
  const facts = [projection, catalog, tabs, state.config, state.layouts, state.scratchTopicSnapshots,
    state.spaceZoneBindings, state.topicCategories, locations.known, locations.executionFor, locations.originalGraph]
  const previous = cache.previous
  if (previous && facts.every((fact, index) => fact === previous.facts[index])) return previous.directory
  const directory = projectFocusReadDirectory(state, locations, projection, catalog, tabs)
  cache.previous = { facts, directory }
  return directory
}

/** One bounded read of already loaded owners. No card, Reader, request, subscription or navigation mounts here. */
export function readFocusGroups<M extends Exclude<FocusMethod, 'focus.agents'>>(state: AppState, input: { method: M; params: FocusParams[M] }, source: AgentMuxFocusSource,
  locations: FocusReadLocations = unknownLocations): FocusResults[M] {
  const params = parseFocusParams(input.method, input.params)
  source = parseFocusSource(source)
  const now = Date.now()
  const read = input.method === 'focus.read' ? params as FocusParams['focus.read'] : null
  const scope = read?.scope
  const exactSelection = scope?.kind === 'selection'
  const index = focusReadDirectory(state, locations)
  const { byReference, identities, sessions } = index
  const grouped = exactSelection ? undefined : index.groups(now)
  const sourceStatuses: Array<{ source: string; status: 'observed' | 'unconfirmed' | 'unavailable' }> = [
    { source: 'loaded-sessions', status: state.loading ? 'unconfirmed' : 'observed' },
    { source: 'original-spatial-document', status: locations.known ? 'observed' : 'unconfirmed' }
  ]
  // Member Reader observations are owned by their visible source consumer, not this Store.
  // Never borrow local SID facts for those references or cause a fresh read to improve coverage.
  const issues: Array<{ code: string; message: string }> = []
  const pageSize = params.limit ?? FOCUS_PAGE_DEFAULT
  const mountedObservations = exactSelection ? [] : Object.entries(state.mountedSpaceObservations)
  for (const [key, observation] of mountedObservations) {
    let relevant = !read
    if (scope && scope.kind !== 'selection') {
      try {
        const target = memberSpaceInputTarget(state.mountedSpaceInputs, key)
        relevant = Boolean(target && (scope.kind === 'collection'
          ? target.hostId === scope.hostId && scope.categorySpaceIds.includes(target.reference.spaceId)
          : state.config?.workspaces.some(resource => resource.hostId === target.hostId && resource.id === target.workspaceId &&
            resource.hostId === scope.hostId && folderSpaceFacts(resource).space.spaceId === scope.projectSpaceId)))
      } catch { /* An unreadable unrelated source does not remove this exact scope's loaded facts. */ }
    }
    if (relevant) sourceStatuses.push({ source: 'mounted-space:' + key, status: observation.error ? 'unavailable' : 'unconfirmed' })
  }
  const originalScope = read ? grouped?.byScope.get(JSON.stringify(read.scope)) : undefined
  const group = originalScope?.group
  const topicSources = read ? group?.topicWorkspaces ?? [] : Object.keys(state.scratchTopicSnapshots)
  for (const workspaceId of topicSources) {
    const snapshot = state.scratchTopicSnapshots[workspaceId], confirmed = Boolean(snapshot && snapshot.topics !== null && !snapshot.error && !snapshot.discoveryError && !snapshot.reading)
    sourceStatuses.push({ source: 'topic-directory:' + workspaceId, status: confirmed ? 'observed' : 'unconfirmed' })
    if (!confirmed) issues.push({ code: 'FOCUS_METADATA_UNCONFIRMED', message: 'The original Topic directory metadata update is unconfirmed. Cached members and their original references remain readable.' })
  }
  const selection = read?.selection
  const explicitSelection = selection?.kind === 'members'
  const selected: readonly FocusReadReference[] = explicitSelection ? selection.references.map(reference => [focusContextReferenceKey(reference), reference])
    : originalScope?.members ?? []
  const inScope = (key: string) => exactSelection || Boolean(group?.references.has(key))
  const all = read ? selected : grouped!.directory
  const membership = !read ? grouped!.directoryMembership : explicitSelection
    ? hash([originalScope?.keys ?? [], selected.map(([key]) => [key, inScope(key), byReference.has(key)])])
    : originalScope?.membership ?? hash([[], []])
  const request = hash(read ? { scope: read.scope, selection: read.selection } : { method: input.method })
  const prior = cursor(params.cursor)
  const after = prior ? !read ? grouped!.positions.get(prior.after) ?? -1 : explicitSelection
    ? selected.findIndex(([key]) => key === prior.after) : originalScope?.positions.get(prior.after) ?? -1 : -1
  const changed = Boolean(params.cursor && (!prior || JSON.stringify(prior.source) !== JSON.stringify(source) || prior.request !== request || prior.membership !== membership || after < 0))
  if (changed) issues.push({ code: 'FOCUS_CONTINUATION_CHANGED', message: 'The original Focus source or membership changed. Read the first page again; these pages are not a complete snapshot.' })
  if (read && !exactSelection && !group) issues.push({ code: 'FOCUS_GROUP_UNCONFIRMED', message: 'The original Focus group is not currently confirmed. Its exact references are retained; no other group was substituted.' })
  else if (group?.identityStatus === 'unconfirmed') issues.push({ code: 'FOCUS_GROUP_UNCONFIRMED', message: 'This is the original unconfirmed Focus group bucket, not a confirmed Category identity.' })
  const offset = changed ? 0 : after + 1
  const slice = changed ? [] : all.slice(offset, offset + pageSize)
  const memberChanged = explicitSelection && !exactSelection && selected.some(([key]) => !inScope(key) && byReference.has(key))
  const memberUnknown = explicitSelection ? selected.some(([key]) => !byReference.has(key)) : originalScope?.memberUnknown ?? false
  const pinKeys = read ? savedFocusAgentPinKeys(state.pinnedItems) : undefined
  const runtimeByHost = pinKeys?.size ? focusAgentSourceRoutes(state).runtimeByHost : undefined
  // Activity and its excerpt can age even as membership stays fixed. Run the
  // same live projection only for the returned members.
  const pageSessions = read ? slice.flatMap(([key]) => {
    const session = sessions.get(key)
    return session ? [session] : []
  }) : []
  const page = pageSessions.length ? createFocusProjectionSelector()({ ...state, sessions: pageSessions }, true, 'metadata', true) : null
  const pageContexts = new Map([...page?.contexts ?? [], ...page?.coordinationContexts ?? []].map(context => [focusContextIdentityKey(context.hostId, context.id), context]))
  const items = read ? slice.map(([key, value]): AgentMuxFocusMember => {
    const reference = value as { hostId: string; contextId: string }, context = pageContexts.get(key)
    const observed = Boolean(context && inScope(key)), availability = observed ? 'observed' : context ? 'changed' : 'unconfirmed'
    const identity = context ? identities.get(key) : undefined
    const keys = context ? focusAgentPinKeys(context, runtimeByHost) : []
    const pinned = keys.some(key => pinKeys?.has(key))
    return { reference, availability, name: context?.name ?? null, kind: context?.kind ?? null,
      ...(pinned || observed && keys.length && !state.loading ? { pinned } : {}),
      state: context ? { process: context.processState, semantic: context.activitySemantic ?? null, label: context.stateLabel, unobserved: context.runUnobserved ?? false } : null,
      agent: context?.control ? { hostId: context.control.hostId, agentSessionId: context.control.agentSessionId, run: { runId: context.control.run.runId } } : null,
      excerpt: context ? { text: context.detail.slice(0, FOCUS_EXCERPT_MAX), truncated: context.detail.length > FOCUS_EXCERPT_MAX } : null,
      locations: { status: identity?.locations.status ?? 'unconfirmed', occurrences: identity?.locations.occurrences.flatMap(occurrence => occurrence.display.hostId ? [{
        hostId: occurrence.display.hostId, workspaceId: occurrence.display.workspaceId, groupId: occurrence.display.groupId,
        tabId: occurrence.display.tabId, regionId: occurrence.display.regionId
      }] : []) ?? [] } }
  }) : slice.map(([, value]) => { const item = value as FocusReadGroup; return { scope: item.scope, name: item.name, identityStatus: item.identityStatus, memberCount: item.references.size } })
  const nextCursor = !changed && offset + slice.length < all.length && slice.length ? encode({ version: 1, source, request, membership, after: slice.at(-1)![0] }) : null
  const unconfirmed = memberUnknown || Boolean(read && !exactSelection && (!group || group.identityStatus === 'unconfirmed')) || sourceStatuses.some(item => item.status !== 'observed')
  const result = { schemaVersion: 1, source, readAt: now, status: changed || memberChanged ? 'changed' : unconfirmed ? 'unconfirmed' : 'observed', items, nextCursor,
    coverage: { complete: !changed && !unconfirmed && !memberChanged && nextCursor === null, total: read ? exactSelection ? selected.length : group?.references.size ?? 0 : all.length,
      selected: all.length, returned: items.length, sourceStatuses }, issues, ...(read ? { scope: read.scope, selection: read.selection } : {}) }
  return parseFocusResult(input.method, result, params)
}

let selectDirectory: ReturnType<typeof createAgentDirectorySelector> | undefined

export function readFocusAgents(state: AppState, input: FocusParams['focus.agents'], source: AgentMuxFocusSource): FocusResults['focus.agents'] {
  const params = parseFocusParams('focus.agents', input), origin = parseFocusSource(source)
  selectDirectory ??= createAgentDirectorySelector()
  const agents = selectDirectory(state), ordered = filterAgentDirectory(agents, params.query ?? '')
  const key = (item: typeof agents[number]) => JSON.stringify([item.hostId, item.agentSessionId])
  const keys = ordered.map(key), membership = hash(keys)
  const request = hash({ method: 'focus.agents', query: params.query ?? '', ...(params.includeCompletion ? { includeCompletion: true } : {}) }), prior = cursor(params.cursor)
  const changed = Boolean(params.cursor && (!prior || JSON.stringify(prior.source) !== JSON.stringify(origin) ||
    prior.request !== request || prior.membership !== membership || !keys.includes(prior.after)))
  const offset = prior && !changed ? keys.indexOf(prior.after) + 1 : 0
  const slice = changed ? [] : ordered.slice(offset, offset + (params.limit ?? FOCUS_PAGE_DEFAULT))
  const nextCursor = slice.length && offset + slice.length < keys.length
    ? encode({ version: 1, source: origin, request, membership, after: key(slice[slice.length - 1]!) }) : null
  const items = slice.map(({ origin: _origin, providerId: _provider, project: _project, mote: _mote, searchText: _search, lastCompletedAt, ...agent }) =>
    params.includeCompletion ? { ...agent, lastCompletedAt } : agent)
  const status = state.loading ? 'unconfirmed' : 'observed'
  return parseFocusResult('focus.agents', { schemaVersion: 1, source: origin, readAt: Date.now(), status: changed ? 'changed' : status,
    items, nextCursor, coverage: { complete: !changed && !state.loading && nextCursor === null, total: agents.length, selected: keys.length, returned: items.length,
      sourceStatuses: [{ source: 'loaded-sessions', status }, { source: 'loaded-focus-sources', status }] },
    issues: changed ? [{ code: 'FOCUS_CONTINUATION_CHANGED', message: 'The Focus source, query or ranked Agent list changed. Read the first page again.' }] : []
  }, params)
}
