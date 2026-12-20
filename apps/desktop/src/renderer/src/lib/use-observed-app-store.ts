import { readGoalDiscussionBinding, visitChangedGoalDiscussionSessions } from '@agentmux/host/goal-discussion-bindings'
import { groupIds } from '@agentmux/layout'
import { useCallback, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { useAppStore, currentCoreSpatialGraph } from '../store'
import { configValuesEqual } from '../../../shared/config-edit'
import { composerDraftEditOwner } from './composer-draft-edits'
import { changedDemandIds } from './goal-current-work'
import { directReceiptEdit } from './notification-read-identity'
import { rendererPerformance } from './renderer-performance'
import { agentSessionPresentationIndex, onlyAgentDisplayChanged, sessionPresentationById, sessionPresentationReplacementOwner, sessionPresentationReplacementPosition, sessionPresentationSettings, sameSessionViewModeSource, uniqueSessionPresentation } from './session-presentation'
import { workbenchNavigationTabs } from './workbench-navigation-catalog'
import type { WorkbenchNavigationTab } from './workbench-tabs'
import { desktopAgentPresentationFromSpatial } from './desktop-agent-presentation'
import { sessionNameMetadataKey } from './session-name-metadata'
import { changedTimelineIds } from './session-timeline-patch'
import { referencedTabZoneId } from './space-agent-control'
import { scratchTopicsForWorkspace } from './scratch-topic-snapshots'

type MeasuredConsumerKind = 'composer' | 'sessionPane'
type ConsumerKind = MeasuredConsumerKind | 'reactions' | 'workbenchTab' | 'workbenchModes' | 'avatar' | 'agentOperation' |
  'spaceMember' | 'sourceMember' | 'noticeReceipts' | 'terminal' | 'lifecycle' | 'timeTrack' | 'speaker' | 'timelineObservation' | 'takeover'
type State = ReturnType<typeof useAppStore.getState>
// This is the read protocol for the retained Pane/Composer, not a second Store.
// A new fact read must join its notification owner here; actions are imperative.
const sharedFacts = {
  composer: ['config', 'scratchTopicSnapshots', 'providerCatalogsByHost'],
  sessionPane: ['config', 'workbenchSaveWarning', 'scratchTopicSnapshots', 'providerCatalogsByHost',
    'localHome', 'spaceZoneBindings', 'spatialRequests', 'topicCategories', 'projectGroups'],
  reactions: ['config'],
  avatar: [],
  spaceMember: ['config'],
  sourceMember: ['tabs', 'mountedSpaceInputs', 'mountedSpaceObservations'],
  workbenchModes: ['config', 'scratchTopicSnapshots'],
  workbenchTab: ['layouts', 'config', 'scratchTopicSnapshots'],
  agentOperation: ['agentOperations'],
  lifecycle: ['notificationEvents', 'loading'],
  timeTrack: [],
  speaker: ['config', 'scratchTopicSnapshots', 'spaceObjectIcons'],
  timelineObservation: ['runtimeEndpointWarnings', 'observeTimeline'],
  takeover: [],
  terminal: [],
  noticeReceipts: []
} as const satisfies Record<ConsumerKind, readonly (keyof State)[]>
const navigationFacts = ['retainedSpatialFocus', 'workbenchNavigationInputPolicy', 'mainSurface', 'activeWorkspaceId', 'workbenchSpaceSelection'] as const
const paneSessionFacts = [
  'agentNames', 'pendingAgentLaunches', 'viewModes', 'timelines', 'questionReplies', 'questionReplyDrafts'
] as const satisfies readonly (keyof State)[]
const sessionFacts = [
  ...paneSessionFacts, 'agentComposerDrafts', 'agentComposerHistoryNavigation', 'agentSteerInFlight', 'agentSteerInFlightPhase', 'agentSteerQueues'
] as const satisfies readonly (keyof State)[]
const sessionFactsByKind = {
  composer: sessionFacts, sessionPane: paneSessionFacts,
  reactions: ['agentSteerQueues'],
  avatar: [],
  spaceMember: [],
  sourceMember: [],
  workbenchModes: ['viewModes'],
  workbenchTab: ['agentNames', 'pendingAgentLaunches', 'timelines'],
  agentOperation: [],
  lifecycle: [],
  timeTrack: ['agentNames', 'timelines'],
  speaker: ['agentNames', 'timelines'],
  timelineObservation: ['timelines'],
  takeover: [],
  terminal: [],
  noticeReceipts: []
} as const satisfies Record<ConsumerKind, readonly (typeof sessionFacts[number])[]>
type ConsumerFacts<K extends ConsumerKind> = Pick<State,
  typeof sharedFacts[K][number] | typeof sessionFactsByKind[K][number] | 'sessions' | 'recoveryCandidates' |
  (K extends 'sessionPane' ? 'tabs' | 'layouts' | 'demands' | 'sessionNameMetadata' | 'conversationRevealIntent' | 'regionDerivedActionRequest' |
    'runtimeEndpointWarnings' | typeof navigationFacts[number] :
    K extends 'composer' ? 'lastActiveFileByWorkspace' :
    K extends 'workbenchTab' ? 'tabs' | 'sessionNameMetadata' :
    K extends 'terminal' ? 'runtimeEndpointWarnings' | 'regionCaretFocus' :
    K extends 'noticeReceipts' ? 'noticeReadReceipts' : never)>
export type RetainedConsumerScope = {
  readonly sessionIds: readonly string[]
  readonly takeoverSource?: string | undefined
  readonly navigation: boolean
  readonly activeFile?: { readonly workspaceId: string; readonly visible: boolean }
  readonly terminalAssociation?: true
  readonly pane?: { readonly tabId: string | undefined; readonly regionId: string | undefined }
  readonly terminal?: { readonly hostId: string; readonly regionId: string | undefined }
  readonly timeline?: boolean
  readonly liveSessionDisplay?: boolean
  readonly displayNames?: boolean
  readonly receiptScopes?: readonly { scope: string; key?: string }[]
}
export const localNativeWarningScope: RetainedConsumerScope = { sessionIds: [], navigation: false }

type EndpointWarnings = NonNullable<State['runtimeEndpointWarnings']>
const noWarnings: EndpointWarnings = []
const connectionWarningsByHost = new WeakMap<EndpointWarnings, Map<string, EndpointWarnings>>()

// Replacing an endpoint moves it to the end of the Store array. Positions are
// meaningful only within one Host, in the order consumed by its service window.
function connectionWarnings(warnings: EndpointWarnings = noWarnings) {
  let grouped = connectionWarningsByHost.get(warnings)
  if (!grouped) {
    grouped = new Map<string, EndpointWarnings>()
    for (const warning of warnings) {
      if (warning.observationOrigin === undefined) continue
      const host = grouped.get(warning.hostId)
      if (host) host.push(warning)
      else grouped.set(warning.hostId, [warning])
    }
    connectionWarningsByHost.set(warnings, grouped)
  }
  return grouped
}

export function terminalConnectionWarnings(warnings: State['runtimeEndpointWarnings'], hostId: string): Readonly<EndpointWarnings> {
  return connectionWarnings(warnings).get(hostId) ?? noWarnings
}

export function hasLocalNativeWarning(state: Pick<State, 'runtimeEndpointWarnings'>): boolean {
  return terminalConnectionWarnings(state.runtimeEndpointWarnings, 'local').some(
    warning => warning.observationOrigin?.boundary === 'core-ctxmux')
}
type Listener = () => void
// Leaf readers that depend on a single immutable field share the same Store
// admission. Session, timeline and draft updates use the scoped routes below.
type WorkfaceField = 'config' | 'agentComposerHistory' | 'agentOperations' | 'continuityControlIntents' | 'demands' |
  'mailboxNotificationIntents' | 'mailboxNotificationFeedback' | 'mailboxNotificationHistory' |
  'workbenchSpaceSelection' | 'spaceObjectIcons' | 'layouts' | 'documents' | 'dirtyDocuments' | 'mountedSpaceInputs' | 'tabs'
const fieldReaders = new Map<WorkfaceField, Set<Listener>>()
const directoryReaders = new Map<string, Set<Listener>>()
const composerCaretReaders = new Map<string | undefined, Set<Listener>>()
const listenersByScope = new Map<RetainedConsumerScope, { kind: ConsumerKind; listeners: Set<Listener>; goalKey?: string | undefined; zoneId?: string | undefined }>()
// One group per shared reader. Only primary visible Panes consume navigation.
const sharedReaders = new Map<ConsumerKind | 'navigation', Set<RetainedConsumerScope>>()
const scopesBySession = new Map<string, Set<RetainedConsumerScope>>()
const takeoverReaders = new Map<string, Set<RetainedConsumerScope>>()
const goalReaders = new Map<string, Set<RetainedConsumerScope>>()
const panesByRegion = new Map<string, Set<RetainedConsumerScope>>()
const panesByTab = new Map<string, Set<RetainedConsumerScope>>()
const panesByZone = new Map<string, Set<RetainedConsumerScope>>()
const activeFileReaders = new Map<string, Set<RetainedConsumerScope>>()
const terminalsByHost = new Map<string, Set<RetainedConsumerScope>>()
const terminalsByRegion = new Map<string, Set<RetainedConsumerScope>>()
// The inbox owner reads the whole scope (undefined). Other readers only need their original keys.
const listenersByReceipt = new Map<string, Map<string | undefined, Set<Listener>>>()
let unsubscribe: (() => void) | undefined
type CurrentGraph = ReturnType<typeof currentCoreSpatialGraph>
let observedGoalGraph: CurrentGraph = null
// Only ordinary readers track Session facts and in-place timeline revisions.
// Terminal associations share the identity index, but never own a watermark.
const sessionFactReaders = new Map<string, { count: number; revision: number | undefined }>()
const nameAliasesByGraph = new WeakMap<NonNullable<CurrentGraph>, Map<string, Set<string>>>()

function changedConfiguration(before: State['config'], after: State['config']): Partial<Record<ConsumerKind, boolean>> | undefined {
  if (before === after) return undefined
  const prior = sessionPresentationSettings({ config: before })
  const next = sessionPresentationSettings({ config: after })
  if (prior && next) {
    if (configValuesEqual(prior.workspaces, next.workspaces)) next.workspaces = prior.workspaces
    if (configValuesEqual(prior.hosts, next.hosts)) next.hosts = prior.hosts
    if (configValuesEqual(prior.executors, next.executors)) next.executors = prior.executors
    if (configValuesEqual(prior.completion, next.completion)) next.completion = prior.completion
  }
  const workspace = prior?.workspaces !== next?.workspaces
  const executor = prior?.executors !== next?.executors
  return {
    sessionPane: workspace || executor || prior?.hosts !== next?.hosts ||
      before?.appearance.terminalTheme !== after?.appearance.terminalTheme ||
      before?.appearance.terminalFontSize !== after?.appearance.terminalFontSize,
    composer: workspace || executor || prior?.completion !== next?.completion,
    reactions: prior?.completion.composerShortcuts !== next?.completion.composerShortcuts,
    spaceMember: prior?.hosts !== next?.hosts,
    workbenchModes: workspace,
    workbenchTab: true,
    speaker: true
  }
}

function namePresentationAliases(graph: NonNullable<CurrentGraph>): Map<string, Set<string>> {
  const held = nameAliasesByGraph.get(graph)
  if (held) return held
  const aliases = new Map<string, Set<string>>()
  for (const region of graph.regions) {
    const original = desktopAgentPresentationFromSpatial(graph, region)
    if (!original || original.sessionId === original.agentSessionId) continue
    const key = sessionNameMetadataKey(original.hostId, original.agentSessionId)
    const ids = aliases.get(key)
    if (ids) ids.add(original.sessionId)
    else aliases.set(key, new Set([original.sessionId]))
  }
  nameAliasesByGraph.set(graph, aliases)
  return aliases
}

function topicDirectoriesChanged(previous: State['scratchTopicSnapshots'], current: State['scratchTopicSnapshots']): boolean {
  if (previous === current) return false
  for (const key of Object.keys(current)) {
    const next = current[key], prior = previous[key]
    if (next?.topics && (next.topics !== prior?.topics || next.scope !== prior.scope)) return true
  }
  return Object.keys(previous).some(key => previous[key]?.topics && !current[key]?.topics)
}

function changedKeys<T>(before: Record<string, T>, after: Record<string, T>, visit: (key: string) => void) {
  for (const key of Object.keys(after)) if (before[key] !== after[key]) visit(key)
  for (const key of Object.keys(before)) if (!Object.hasOwn(after, key)) visit(key)
}

function routePaneZone(scope: RetainedConsumerScope, state?: State) {
  const entry = listenersByScope.get(scope)!
  const tab = scope.pane?.tabId && state?.tabs[scope.pane.tabId]
  const workspace = tab && tab.topicId && !tab.space ? state?.config?.workspaces.find(item => item.id === tab.workspaceId) : undefined
  const zoneId = tab && state ? referencedTabZoneId(state, tab,
    workspace ? scratchTopicsForWorkspace(state.scratchTopicSnapshots, workspace) ?? [] : []) ?? undefined : undefined
  if (entry.zoneId === zoneId) return
  if (entry.zoneId !== undefined) removeScope(panesByZone, entry.zoneId, scope)
  entry.zoneId = zoneId
  if (zoneId !== undefined) indexScope(panesByZone, zoneId, scope)
}

// A file reference follows group membership, not tab order, size, focus or MRU.
function changedLayoutTabs(before: State['layouts'], after: State['layouts'], visit: (id: string) => void) {
  const members = (layout?: State['layouts'][string]) => {
    const active = new Set(layout && groupIds(layout.root))
    return new Map(layout?.groups.filter(group => active.has(group.id)).map(group => [group.id, group.tabOrder]))
  }
  changedKeys(before, after, workspace => {
    const prior = members(before[workspace]), next = members(after[workspace])
    for (const group of new Set([...prior.keys(), ...next.keys()])) {
      const left = prior.get(group), right = next.get(group)
      if (left === right) continue
      const dropped = new Set(left)
      for (const id of right ?? []) if (!dropped.delete(id)) visit(id)
      for (const id of dropped) visit(id)
    }
  })
}

// Multiple Tabs can make the same declaration. A projection does not supply
// a local resource, but its address still participates in zoneContext.
function zoneClaim(tab: WorkbenchNavigationTab) {
  return JSON.stringify([tab.space!.zoneId, tab.workspaceId, tab.space!.spaceId, Boolean(tab.source)])
}

function notify(current: State, previous: State): void {
  const changed = new Set<RetainedConsumerScope>()
  if (current.lastActiveFileByWorkspace !== previous.lastActiveFileByWorkspace) {
    // Compare only displayed resource Workspaces, including removed paths.
    for (const [id, scopes] of activeFileReaders) {
      if (current.lastActiveFileByWorkspace[id] !== previous.lastActiveFileByWorkspace[id])
        for (const scope of scopes) changed.add(scope)
    }
  }
  if (current.runtimeEndpointWarnings !== previous.runtimeEndpointWarnings) {
    if (listenersByScope.has(localNativeWarningScope) && hasLocalNativeWarning(current) !== hasLocalNativeWarning(previous)) changed.add(localNativeWarningScope)
    if (terminalsByHost.size) {
      const before = connectionWarnings(previous.runtimeEndpointWarnings), after = connectionWarnings(current.runtimeEndpointWarnings)
      for (const hostId of new Set([...before.keys(), ...after.keys()])) {
        const prior = before.get(hostId), next = after.get(hostId)
        if (prior && next && prior.length === next.length && prior.every((warning, i) => warning === next[i])) continue
        for (const scope of terminalsByHost.get(hostId) ?? []) changed.add(scope)
      }
    }
  }
  if (current.regionCaretFocus !== previous.regionCaretFocus) {
    for (const request of [previous.regionCaretFocus, current.regionCaretFocus]) {
      if (request) for (const scope of terminalsByRegion.get(request.regionId) ?? []) changed.add(scope)
    }
  }
  const priorCaret = previous.regionCaretFocus, nextCaret = current.regionCaretFocus
  if (nextCaret !== priorCaret || current.workbenchNavigationInputPolicy !== previous.workbenchNavigationInputPolicy) {
    // Clear a replaced Region's pending observer and notify the current destination once.
    if (priorCaret && priorCaret.regionId !== nextCaret?.regionId)
      for (const reader of composerCaretReaders.get(priorCaret.regionId) ?? []) reader()
    if (nextCaret) {
      for (const reader of composerCaretReaders.get(nextCaret.regionId) ?? []) reader()
      for (const reader of composerCaretReaders.get(undefined) ?? []) reader()
    }
  }
  const beforeReads = previous.noticeReadReceipts, afterReads = current.noticeReadReceipts
  const changedReaders = beforeReads !== afterReads && listenersByReceipt.size ? new Set<Listener>() : undefined
  if (changedReaders) {
    const edit = directReceiptEdit(beforeReads, afterReads)
    const addReaders = (scope: string) => {
      const inbox = listenersByReceipt.get(scope)
      if (!inbox) return
      for (const reader of inbox.get(undefined) ?? []) changedReaders.add(reader)
      if (inbox.size === 1 && inbox.has(undefined)) return
      const addKey = (key: string) => {
        for (const reader of inbox.get(key) ?? []) changedReaders.add(reader)
      }
      if (edit) addKey(edit.key)
      else changedKeys(beforeReads[scope] ?? {}, afterReads[scope] ?? {}, addKey)
    }
    if (edit) addReaders(edit.scope)
    else changedKeys(beforeReads, afterReads, addReaders)
  }
  const addSession = (id: string, fact?: typeof sessionFacts[number] | 'sessionNameMetadata'): void => {
    if (!sessionFactReaders.has(id)) return
    for (const scope of scopesBySession.get(id) ?? []) {
      const kind = listenersByScope.get(scope)!.kind
      if (kind === 'terminal') continue
      if (fact === 'timelines' && scope.timeline === false) continue
      if ((fact === 'agentNames' || fact === 'sessionNameMetadata') && scope.displayNames === false) continue
      if (fact === 'sessionNameMetadata') {
        if (kind === 'sessionPane' || kind === 'workbenchTab') changed.add(scope)
      } else if (!fact || (sessionFactsByKind[kind] as readonly string[]).includes(fact)) changed.add(scope)
    }
  }
  // Replacing or clearing an intent also invalidates its previous recipient.
  if (previous.conversationRevealIntent !== current.conversationRevealIntent) {
    for (const intent of [previous.conversationRevealIntent, current.conversationRevealIntent]) {
      if (!intent) continue
      for (const scope of scopesBySession.get(intent.presentationSessionId) ?? []) {
        if (scope.pane?.regionId === intent.reference.regionId) changed.add(scope)
      }
    }
  }
  if (previous.regionDerivedActionRequest !== current.regionDerivedActionRequest) {
    // The mounted Region must be able to reject a stale Session or Run itself.
    for (const request of [previous.regionDerivedActionRequest, current.regionDerivedActionRequest]) {
      if (!request) continue
      for (const scope of panesByRegion.get(request.regionId) ?? []) {
        if (scope.pane?.tabId === request.tabId) changed.add(scope)
      }
    }
  }
  const graph = listenersByScope.size ? currentCoreSpatialGraph() : null, beforeGraph = observedGoalGraph
  observedGoalGraph = graph
  // A receiving Agent changes feedback on its source card. Route the invalidation
  // by canonical Session, leaving Runtime and placement checks to the projection.
  if (takeoverReaders.size && (current.sessions !== previous.sessions || graph?.regions !== beforeGraph?.regions)) {
    const slot = sessionPresentationReplacementPosition(previous.sessions, current.sessions)
    if (slot === undefined || graph?.regions !== beforeGraph?.regions) {
      for (const readers of takeoverReaders.values()) for (const reader of readers) changed.add(reader)
    } else {
      for (const row of [previous.sessions[slot], current.sessions[slot]]) {
        const id = row?.kind === 'agent' && row.creation?.takeover?.source.agentSessionId
        if (id) for (const reader of takeoverReaders.get(id) ?? []) changed.add(reader)
      }
    }
  }
  if (graph && panesByRegion.size && previous.demands !== current.demands) {
    const addDiscussion = (id: string) => {
      // Missing and explicitly unassigned (null) produce different file contexts.
      if (previous.demands[id]?.projectId === current.demands[id]?.projectId) return
      let binding
      try { binding = readGoalDiscussionBinding(graph, id) } catch { return } // The recipient index also excludes malformed bindings.
      if (binding?.recipient.kind !== 'agent') return
      const { tabId, regionId, recipient } = binding
      for (const scope of panesByRegion.get(regionId) ?? []) {
        if (scope.pane?.tabId !== tabId) continue
        const session = sessionPresentationById(current.sessions).get(scope.sessionIds[0]!)
        if (session?.kind === 'agent' && session.control.hostId === recipient.hostId &&
          session.control.agentSessionId === recipient.agentSessionId) changed.add(scope)
      }
    }
    const ids = changedDemandIds(previous.demands, current.demands)
    if (ids) ids.forEach(addDiscussion)
    else changedKeys(previous.demands, current.demands, addDiscussion)
  }
  // Shared capabilities/configuration remain live when hidden. Only visible primary
  // Pane autofocus reads navigation facts; Composer and hidden Pane do not.
  const navigationChanged = navigationFacts.some(key => current[key] !== previous[key])
  const beforeTabs = current.tabs !== previous.tabs ? workbenchNavigationTabs(previous.tabs) : undefined
  const afterTabs = beforeTabs && workbenchNavigationTabs(current.tabs)
  const tabsChanged = beforeTabs !== afterTabs
  if (panesByTab.size && current.layouts !== previous.layouts) {
    changedLayoutTabs(previous.layouts, current.layouts, id => {
      for (const scope of panesByTab.get(id) ?? []) changed.add(scope)
    })
  }
  if (panesByTab.size && beforeTabs && afterTabs && tabsChanged) {
    const removed = new Map<string, string>(), added = new Map<string, string>()
    changedKeys(beforeTabs, afterTabs, id => {
      for (const scope of panesByTab.get(id) ?? []) { routePaneZone(scope, current); changed.add(scope) }
      // Another Tab can introduce or remove a conflict for the same resource.
      const prior = beforeTabs[id], next = afterTabs[id]
      if (prior?.space && panesByZone.has(prior.space.zoneId)) removed.set(zoneClaim(prior), prior.space.zoneId)
      if (next?.space && panesByZone.has(next.space.zoneId)) added.set(zoneClaim(next), next.space.zoneId)
    })
    // Exclude claims that moved, or still occur on an unchanged Tab. Look
    // for survivors once per structural publication, never once per reader.
    for (const key of removed.keys()) if (added.delete(key)) removed.delete(key)
    const affected = new Set([...removed.values(), ...added.values()])
    if (affected.size) for (const id in afterTabs) {
      const tab = afterTabs[id]!
      if (tab !== beforeTabs[id] || !tab.space || !affected.has(tab.space.zoneId)) continue
      const key = zoneClaim(tab)
      removed.delete(key)
      added.delete(key)
      if (!removed.size && !added.size) break
    }
    for (const zoneId of new Set([...removed.values(), ...added.values()]))
      for (const scope of panesByZone.get(zoneId) ?? []) changed.add(scope)
  }
  const configuration = changedConfiguration(previous.config, current.config)
  // These readers consume the published directory, never its in-flight indicator.
  const directoryChanged = topicDirectoriesChanged(previous.scratchTopicSnapshots, current.scratchTopicSnapshots)
  for (const [group, readers] of sharedReaders) {
    const kind = group === 'navigation' ? 'sessionPane' : group
    const sharedChanged = sharedFacts[kind].some(key => key === 'scratchTopicSnapshots' ? directoryChanged :
      key === 'config' ? configuration?.[kind] : current[key] !== previous[key])
    const membershipChanged = (kind === 'spaceMember' || kind === 'sourceMember') && graph !== beforeGraph
    if (!sharedChanged && !membershipChanged && !(tabsChanged && kind === 'workbenchTab') &&
      !(navigationChanged && group === 'navigation')) continue
    for (const scope of readers) changed.add(scope)
  }
  if (configuration?.sessionPane || directoryChanged || current.spaceZoneBindings !== previous.spaceZoneBindings ||
      current.topicCategories !== previous.topicCategories) {
    for (const scope of changed) if (scope.pane?.tabId) routePaneZone(scope, current)
  }
  if (current.sessions !== previous.sessions) {
    const owner = sessionPresentationReplacementOwner(previous.sessions, current.sessions)
    const ids = owner === undefined ? scopesBySession.keys() : [owner]
    let before: ReturnType<typeof sessionPresentationById> | undefined
    let after: ReturnType<typeof sessionPresentationById> | undefined
    for (const id of ids) {
      const scopes = scopesBySession.get(id)
      if (!scopes) continue
      const previousSession = (before ??= sessionPresentationById(previous.sessions)).get(id)
      const nextSession = (after ??= sessionPresentationById(current.sessions)).get(id)
      // The last row can stay in place while a second occurrence appears or disappears.
      if (previousSession === nextSession &&
        uniqueSessionPresentation(previous.sessions, id) === uniqueSessionPresentation(current.sessions, id)) continue
      const prior = previousSession?.kind === 'agent' ? previousSession.control : undefined
      const next = nextSession?.kind === 'agent' ? nextSession.control : undefined
      const identityChanged = prior?.hostId !== next?.hostId || prior?.agentSessionId !== next?.agentSessionId
      let onlyDisplay: boolean | undefined
      for (const scope of scopes) {
        const kind = listenersByScope.get(scope)!.kind
        if (identityChanged && goalPresentationId(kind, scope) === id) routeGoalReader(scope, nextSession)
        if (kind === 'terminal') {
          if (identityChanged) changed.add(scope)
          continue
        }
        if (kind === 'workbenchModes') {
          if (!sameSessionViewModeSource(previousSession, nextSession)) changed.add(scope)
          continue
        }
        // Compare the row once, only if a hidden presentation can skip the update.
        if (scope.liveSessionDisplay !== false || !(onlyDisplay ??= onlyAgentDisplayChanged(previousSession, nextSession))) changed.add(scope)
      }
    }
  }
  // A publication can replace both the Agent and its Goal. Route after the identity change.
  if (goalReaders.size && graph?.resources !== beforeGraph?.resources) {
    visitChangedGoalDiscussionSessions(beforeGraph, graph, (hostId, agentSessionId) => {
      for (const scope of goalReaders.get(JSON.stringify([hostId, agentSessionId])) ?? []) changed.add(scope)
    })
  }
  for (const key of sessionFacts) {
    if (!sessionFactReaders.size || current[key] === previous[key]) continue
    const before = previous[key], after = current[key]
    const draftOwner = key === 'agentComposerDrafts' ? composerDraftEditOwner(previous[key], current[key]) : undefined
    const timelineIds = key === 'timelines' ? changedTimelineIds(previous.timelines, current.timelines) : undefined
    const ids = timelineIds ?? (draftOwner === undefined ? sessionFactReaders.keys() : [draftOwner])
    for (const id of ids) {
      const readers = sessionFactReaders.get(id)
      if (!readers) continue
      if (key === 'timelines') {
        const revision = current.timelines[id]?.revision
        if (previous.timelines[id] !== current.timelines[id] || readers.revision !== revision) addSession(id, key)
        readers.revision = revision
      } else if (before?.[id] !== after?.[id]) addSession(id, key)
    }
  }
  if (sessionFactReaders.size && current.sessionNameMetadata !== previous.sessionNameMetadata) {
    const active = agentSessionPresentationIndex(current.sessions), retained = graph && namePresentationAliases(graph)
    const addName = ({ hostId, agentSessionId }: State['sessionNameMetadata'][string]): void => {
      addSession(agentSessionId, 'sessionNameMetadata')
      for (const presentation of active.forAgent(hostId, agentSessionId)) addSession(presentation.id, 'sessionNameMetadata')
      for (const id of retained?.get(sessionNameMetadataKey(hostId, agentSessionId)) ?? []) addSession(id, 'sessionNameMetadata')
    }
    for (const [key, value] of Object.entries(current.sessionNameMetadata)) {
      if (value !== previous.sessionNameMetadata[key]) addName(value)
    }
    for (const [key, value] of Object.entries(previous.sessionNameMetadata)) {
      if (!Object.hasOwn(current.sessionNameMetadata, key)) addName(value)
    }
  }
  if (sessionFactReaders.size && current.recoveryCandidates !== previous.recoveryCandidates) {
    // Pane consumes find(first); admission must preserve that even for overlapping observations.
    const before = new Map<string, State['recoveryCandidates'][number]>()
    const after = new Map<string, State['recoveryCandidates'][number]>()
    for (const candidate of previous.recoveryCandidates) if (!before.has(candidate.agentSessionId)) before.set(candidate.agentSessionId, candidate)
    for (const candidate of current.recoveryCandidates) if (!after.has(candidate.agentSessionId)) after.set(candidate.agentSessionId, candidate)
    for (const id of sessionFactReaders.keys()) if (before.get(id) !== after.get(id)) addSession(id)
  }
  if (directoryReaders.size && current.sessions !== previous.sessions) {
    const slot = sessionPresentationReplacementPosition(previous.sessions, current.sessions)
    // A move invalidates both directories. A structural replacement can add
    // or remove any member, so recheck every mounted directory once.
    const listeners = new Set<Listener>()
    if (slot === undefined) {
      for (const readers of directoryReaders.values()) for (const reader of readers) listeners.add(reader)
    } else {
      for (const { hostId, workspacePath } of [previous.sessions[slot]!, current.sessions[slot]!]) {
        const readers = directoryReaders.get(directorySessionKey(hostId, workspacePath))
        if (readers) for (const reader of readers) listeners.add(reader)
      }
    }
    for (const listener of listeners) listener()
  }
  for (const scope of changed) for (const listener of listenersByScope.get(scope)?.listeners ?? []) listener()
  for (const reader of changedReaders ?? []) reader()
  for (const [key, readers] of fieldReaders) {
    if (current[key] !== previous[key]) for (const reader of readers) reader()
  }
}

// Receipt-only readers never consume focus, configuration or Session publications.
function subscribeReceipts(keys: NonNullable<RetainedConsumerScope['receiptScopes']>, listener: Listener): () => void {
  for (const { scope, key } of keys) {
    const inbox = listenersByReceipt.get(scope) ?? new Map<string | undefined, Set<Listener>>()
    const readers = inbox.get(key) ?? new Set<Listener>()
    readers.add(listener)
    inbox.set(key, readers)
    listenersByReceipt.set(scope, inbox)
  }
  return () => {
    for (const { scope, key } of keys) {
      const inbox = listenersByReceipt.get(scope), readers = inbox?.get(key)
      if (!inbox || !readers) continue
      readers.delete(listener)
      if (!readers.size) inbox.delete(key)
      if (!inbox.size) listenersByReceipt.delete(scope)
    }
  }
}

function indexScope(index: Map<string, Set<RetainedConsumerScope>>, id: string, scope: RetainedConsumerScope): void {
  const scopes = index.get(id) ?? new Set()
  scopes.add(scope)
  index.set(id, scopes)
}

function removeScope(index: Map<string, Set<RetainedConsumerScope>>, id: string, scope: RetainedConsumerScope): void {
  const scopes = index.get(id)!
  scopes.delete(scope)
  if (!scopes.size) index.delete(id)
}

// Speaker facts also use the Pane counters but follow multiple senders, never their Goal associations.
function goalPresentationId(kind: ConsumerKind, scope: RetainedConsumerScope) {
  return (kind === 'sessionPane' && scope.pane || kind === 'terminal' && scope.terminalAssociation)
    ? scope.sessionIds[0] : undefined
}

// Each Pane or terminal association follows one presentation. Retain only its subscription key,
// never the Session row or a reverse directory for unmounted Agents.
function routeGoalReader(scope: RetainedConsumerScope, session: State['sessions'][number] | undefined) {
  const entry = listenersByScope.get(scope)!
  if (entry.goalKey !== undefined) removeScope(goalReaders, entry.goalKey, scope)
  entry.goalKey = session?.kind === 'agent' ? JSON.stringify([session.control.hostId, session.control.agentSessionId]) : undefined
  if (entry.goalKey !== undefined) indexScope(goalReaders, entry.goalKey, scope)
}

function subscribeScope(kind: ConsumerKind, scope: RetainedConsumerScope, listener: Listener): () => void {
  const group = kind === 'sessionPane' && scope.navigation ? 'navigation' : kind
  const shared = sharedFacts[kind].length && !scope.activeFile &&
    (scope.sessionIds.length || (kind !== 'speaker' && kind !== 'timelineObservation'))
  let listeners = listenersByScope.get(scope)?.listeners
  if (!listeners) {
    // A field or caret listener can outlive every Goal reader. Capture a fresh
    // baseline before the first scope starts receiving Store publications.
    if (!listenersByScope.size) observedGoalGraph = currentCoreSpatialGraph()
    listeners = new Set()
    listenersByScope.set(scope, { kind, listeners })
    const presentationId = goalPresentationId(kind, scope)
    if (presentationId !== undefined)
      routeGoalReader(scope, sessionPresentationById(useAppStore.getState().sessions).get(presentationId))
    if (shared) indexScope(sharedReaders, group, scope)
    if (scope.takeoverSource) indexScope(takeoverReaders, scope.takeoverSource, scope)
    if (scope.activeFile?.visible) indexScope(activeFileReaders, scope.activeFile.workspaceId, scope)
    if (scope.pane?.regionId !== undefined) indexScope(panesByRegion, scope.pane.regionId, scope)
    if (scope.pane?.tabId) { indexScope(panesByTab, scope.pane.tabId, scope); routePaneZone(scope, useAppStore.getState()) }
    if (scope.terminal) indexScope(terminalsByHost, scope.terminal.hostId, scope)
    if (scope.terminal?.regionId !== undefined) indexScope(terminalsByRegion, scope.terminal.regionId, scope)
    for (const id of scope.sessionIds) {
      indexScope(scopesBySession, id, scope)
      if (kind !== 'terminal') {
        const readers = sessionFactReaders.get(id)
        if (readers) readers.count++
        else sessionFactReaders.set(id, { count: 1, revision: useAppStore.getState().timelines[id]?.revision })
      }
    }
  }
  listeners.add(listener)
  return () => {
    listeners!.delete(listener)
    if (listeners!.size === 0) {
      if (scope.pane?.tabId) { removeScope(panesByTab, scope.pane.tabId, scope); routePaneZone(scope) }
      if (listenersByScope.get(scope)?.goalKey !== undefined) routeGoalReader(scope, undefined)
      listenersByScope.delete(scope)
      if (!listenersByScope.size) observedGoalGraph = null
      if (shared) removeScope(sharedReaders, group, scope)
      if (scope.takeoverSource) removeScope(takeoverReaders, scope.takeoverSource, scope)
      if (scope.activeFile?.visible) removeScope(activeFileReaders, scope.activeFile.workspaceId, scope)
      if (scope.pane?.regionId !== undefined) removeScope(panesByRegion, scope.pane.regionId, scope)
      if (scope.terminal) removeScope(terminalsByHost, scope.terminal.hostId, scope)
      if (scope.terminal?.regionId !== undefined) removeScope(terminalsByRegion, scope.terminal.regionId, scope)
      for (const id of scope.sessionIds) {
        removeScope(scopesBySession, id, scope)
        if (kind !== 'terminal' && --sessionFactReaders.get(id)!.count === 0) sessionFactReaders.delete(id)
      }
    }
  }
}

function retainSubscription(release: () => void) {
  unsubscribe ??= useAppStore.subscribe(notify)
  return () => {
    release()
    if (!listenersByScope.size && !listenersByReceipt.size && !fieldReaders.size && !composerCaretReaders.size && !directoryReaders.size) {
      unsubscribe?.()
      unsubscribe = undefined
    }
  }
}

// A stable subscriber must not retain the Hook render's first selector context.
function createScopedSubscription(kind: ConsumerKind, scope: RetainedConsumerScope) {
  return (listener: Listener) => retainSubscription(scope.receiptScopes
    ? subscribeReceipts(scope.receiptScopes, listener) : subscribeScope(kind, scope, listener))
}

function subscribeKey<K>(index: Map<K, Set<Listener>>, key: K, listener: Listener) {
  const readers = index.get(key) ?? new Set<Listener>()
  index.set(key, readers)
  readers.add(listener)
  return retainSubscription(() => {
    if (readers.delete(listener) && !readers.size) index.delete(key)
  })
}

// Match raw presentation facts exactly, including partially observed directories.
export function directorySessionKey(hostId: string, path: string) {
  return JSON.stringify([hostId, path])
}

export function useObservedDirectorySessions<T>(keys: readonly string[], active: boolean, select: (sessions: State['sessions']) => T) {
  const subscribe = useCallback((listener: Listener) => {
    const release = keys.map(key => subscribeKey(directoryReaders, key, listener))
    return () => { for (const dispose of release) dispose() }
  }, [keys])
  const snapshot = () => select(useAppStore.getState().sessions)
  return useSyncExternalStore(active ? subscribe : inactiveSubscription, snapshot, snapshot)
}

export function subscribeComposerCaret(regionId: string | undefined, listener: Listener) {
  return subscribeKey(composerCaretReaders, regionId, listener)
}

export function useWorkfaceField<K extends WorkfaceField, T>(key: K, select: (field: State[K]) => T, active = true): T {
  const subscribe = useCallback((listener: Listener) => subscribeKey(fieldReaders, key, listener), [key])
  const snapshot = () => select(useAppStore.getState()[key])
  return useSyncExternalStore(active ? subscribe : inactiveSubscription, snapshot, snapshot)
}

function inactiveSubscription() { return () => {} }

/** Optional readers with a broad dependency set release the global listener when closed. */
export function useAppStoreWhen<T>(active: boolean, select: (state: State) => T): T {
  const snapshot = () => select(useAppStore.getState())
  return useSyncExternalStore(active ? useAppStore.subscribe : inactiveSubscription, snapshot, snapshot)
}

/** A transient Goal binding must be remembered even when React batches its removal. */
export function observeTerminalAssociation(sessionId: string, observe: (state: State) => void): () => void {
  const read = () => observe(useAppStore.getState())
  read()
  return createScopedSubscription('terminal', { sessionIds: [sessionId], navigation: false, terminalAssociation: true })(read)
}

/** One shared admission, then only related consumers. Visibility limits presentation reads. */
export function useObservedAppStore<K extends ConsumerKind, T>(kind: K, visible: boolean, scope: RetainedConsumerScope, selector: (state: ConsumerFacts<K>) => T): T {
  const visibility = useRef(visible)
  visibility.current = visible
  const previous = useRef<T>(undefined as T)
  const initialized = useRef(false)
  const observed = useCallback(() => {
    const value = selector(useAppStore.getState())
    const changed = initialized.current && !Object.is(previous.current, value)
    previous.current = value
    initialized.current = true
    if (kind === 'composer' || kind === 'sessionPane') rendererPerformance.check(kind, visibility.current, changed)
    return value
  }, [kind, selector])
  const subscribeScope = useMemo(() => createScopedSubscription(kind, scope), [kind, scope])
  // getSnapshot always consumes the current authoritative Store, including parent render/reveal.
  return useSyncExternalStore(subscribeScope, observed, observed)
}
/** One per component, after a successful commit; aborted renders are not commits. */
export function useObservedConsumerCommit(kind: MeasuredConsumerKind, visible: boolean): void {
  useLayoutEffect(() => { rendererPerformance.commit(kind, visible) })
}
