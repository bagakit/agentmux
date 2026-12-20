import { useMemo, useRef } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { regionIds } from '@agentmux/layout'
import { agentRegionNameReference, useAppStore } from '../store'
import { sessionNamesForReferences } from './session-name-metadata'
import type { SessionSnapshot, WorkspaceRecord } from '../../../shared/contracts'
import { createSessionViewModeSelector, sessionPresentationById, sessionPresentationsAtPath, uniqueSessionPresentation } from './session-presentation'
import { agentDisplayName, type WorkbenchTab } from './workbench-tabs'
import { workbenchAgentFactsFor } from './workbench-tab-presentation'
import { regionSurfaceLabel } from './region-display-name'
import { isSessionSurface } from './workbench-surface-kinds'
import { directorySessionKey, useObservedAppStore, useObservedDirectorySessions } from './use-observed-app-store'
import { moteDefaultExecutor } from './mote-quick-preferences'
import { scratchTopicsForWorkspace, scratchTopicKind } from './scratch-topic-snapshots'

function tabSessionIds(tab: WorkbenchTab | undefined): string[] {
  return tab ? [...new Set(Object.values(tab.regions).flatMap((surface) => isSessionSurface(surface) ? [surface.sessionId] : []))] : []
}

function useWorkbenchTabScope(tab: WorkbenchTab | undefined) {
  return useMemo(() => ({ sessionIds: tabSessionIds(tab), navigation: false }), [tab?.regions])
}

/** A Launcher follows its Tab and topic directory without observing any Run. */
export function useLauncherMotePreferences(tabId: string | undefined, workspaceId: string | undefined, topicId: string | undefined) {
  const scope = useWorkbenchTabScope(undefined)
  return useObservedAppStore('workbenchTab', true, scope, useShallow(state => {
    const tab = tabId ? state.tabs[tabId] : undefined
    const owner = tabId ? tab?.workspaceId : workspaceId
    const id = tabId ? tab?.topicId : topicId
    if (!id) return { moteId: undefined, moteExecutor: undefined }
    const workspace = state.config?.workspaces.find(item => item.id === owner)
    const moteId = scratchTopicKind(id, scratchTopicsForWorkspace(state.scratchTopicSnapshots, workspace)) === 'mote' ? id : undefined
    return { moteId, moteExecutor: moteDefaultExecutor(state, owner ?? '', moteId) }
  }))
}

/** A Tab consumes only its Regions' Session references, never another Tab's runtime updates. */
function sessionsForIds(sessions: readonly SessionSnapshot[], ids: readonly string[]) {
  if (ids.length === 0) return []
  const byId = sessionPresentationById(sessions)
  return ids.flatMap(id => {
    const session = byId.get(id)
    return session ? [session] : []
  })
}

export function sessionsForWorkbenchTab(sessions: readonly SessionSnapshot[], tab: WorkbenchTab) {
  return sessionsForIds(sessions, tabSessionIds(tab))
}

export function useWorkbenchTabSessions(tab: WorkbenchTab | undefined) {
  const scope = useWorkbenchTabScope(tab)
  return useObservedAppStore('workbenchTab', true, scope, useShallow(state =>
    sessionsForIds(state.sessions, scope.sessionIds)))
}

export function nameMetadataForTab(state: Pick<ReturnType<typeof useAppStore.getState>, 'sessions' | 'sessionNameMetadata' | 'pendingAgentLaunches'>, tab: WorkbenchTab | undefined) {
  return sessionNamesForReferences(state.sessionNameMetadata, tab ? Object.values(tab.regions).flatMap(region => {
    if (region.kind !== 'agent') return []
    const session = uniqueSessionPresentation(state.sessions, region.sessionId)
    const reference = agentRegionNameReference({ tabId: tab.id, regionId: region.regionId, agentSessionId: region.sessionId })
    const control = session?.kind === 'agent' ? session.control : undefined
    if (session === null || reference && control && reference.agentSessionId !== control.agentSessionId) return []
    return [{ presentationId: region.sessionId, agentSessionId: reference?.agentSessionId ?? control?.agentSessionId ?? region.sessionId, hosts: [
      reference?.hostId,
      control?.hostId,
      state.pendingAgentLaunches[region.sessionId]?.request?.hostId
    ]}]
  }) : [])
}

/** Names read exact durable execution bindings; they never grant Session or Run capabilities. */
export function useWorkbenchTabNameMetadata(tab: WorkbenchTab | undefined) {
  const scope = useWorkbenchTabScope(tab)
  return useObservedAppStore('workbenchTab', true, scope, useShallow(state => nameMetadataForTab(state, tab)))
}

/** Runtime changes only refresh the Region menu when its displayed labels change. */
export function useWorkbenchRegionLabels(tab: WorkbenchTab) {
  const scope = useWorkbenchTabScope(tab)
  return useObservedAppStore('workbenchTab', true, scope, useShallow(state => {
    const byId = sessionPresentationById(state.sessions)
    const sessions = scope.sessionIds.flatMap(id => byId.get(id) ? [byId.get(id)!] : [])
    const metadata = nameMetadataForTab(state, tab)
    const agentFactsFor = workbenchAgentFactsFor(sessions, state.agentNames, state.timelines, metadata)
    return Object.fromEntries(regionIds(tab.layout.root).flatMap(regionId => {
      const region = tab.regions[regionId]
      if (!region) return []
      const facts = region.kind === 'agent' ? agentFactsFor(region.sessionId) : null
      return [[regionId, facts ? agentDisplayName(facts) : regionSurfaceLabel(region, sessions, metadata)]]
    }))
  }))
}

/** The original per-Session records share the same admission as the Tab's identity. */
type WorkbenchRecords = Pick<ReturnType<typeof useAppStore.getState>, 'agentNames' | 'timelines'>
export function useWorkbenchTabRecord(key: 'agentNames', tab: WorkbenchTab | undefined): WorkbenchRecords['agentNames']
export function useWorkbenchTabRecord(key: 'timelines', tab: WorkbenchTab | undefined): WorkbenchRecords['timelines']
export function useWorkbenchTabRecord(key: keyof WorkbenchRecords, tab: WorkbenchTab | undefined) {
  const scope = useWorkbenchTabScope(tab)
  return useObservedAppStore('workbenchTab', true, scope, useShallow(state =>
    recordForSessionIds<WorkbenchRecords[typeof key][string]>(state[key], scope.sessionIds)))
}

/** A retained workspace derives modes only when its own Session or preference facts change. */
export function useWorkbenchActivityPresentation(sessionIds: readonly string[]) {
  const scope = useMemo(() => ({ sessionIds, navigation: false }), [sessionIds])
  const modes = useMemo(() => sessionIds.map(id => [id, createSessionViewModeSelector(id)] as const), [sessionIds])
  return useObservedAppStore('workbenchModes', true, scope, useShallow(state => {
    return Object.fromEntries(modes.map(([id, mode]) =>
      [id, sessionPresentationById(state.sessions).get(id)?.kind === 'agent' && mode(state) !== 'terminal']))
  }))
}

/** Keep naming/timeline subscriptions on the same spatial consumers as the Session lookup. */
export function recordForWorkbenchTab<T>(record: Readonly<Record<string, T>>, tab: WorkbenchTab | undefined): Record<string, T> {
  return recordForSessionIds(record, tabSessionIds(tab))
}

/** Name and timeline records follow the same exact consumers as their Session facts. */
export function recordForSessionIds<T>(record: Readonly<Record<string, T>>, ids: readonly string[]): Record<string, T> {
  return Object.fromEntries(ids.flatMap(id => Object.hasOwn(record, id) ? [[id, record[id]!]] : []))
}

/** Exact registered directories consume the original shared Host/path projection, including worktrees. */
export function useDirectorySessions(directories: readonly Pick<WorkspaceRecord, 'hostId' | 'path'>[], active = true) {
  const keys = useMemo(() => [...new Set(directories.map(({ hostId, path }) => directorySessionKey(hostId, path)))].sort(), [directories])
  const scope = useMemo(() => JSON.stringify(keys), [keys])
  const select = useMemo(() => {
    let previous: WeakRef<readonly SessionSnapshot[]> | undefined
    let selected: SessionSnapshot[] = []
    const singleHost = directories.every(directory => directory.hostId === directories[0]!.hostId)
    return (sessions: readonly SessionSnapshot[]) => {
      if (!active) return null
      if (!directories.length || previous?.deref() === sessions) return selected
      previous = new WeakRef(sessions)
      const members = new Map<string, SessionSnapshot>()
      for (const { hostId, path } of directories) {
        for (const session of sessionPresentationsAtPath(sessions, hostId, path)) {
          // A cross-device group can contain two subjects sharing the same SID.
          members.set(singleHost ? session.id : JSON.stringify([hostId, session.id]), session)
        }
      }
      return selected = [...members.values()]
    }
  }, [active, directories])
  const current = useObservedDirectorySessions(keys, active, useShallow(select))
  return useRetainedSessionPresentation(scope, current)
}

/** Hidden presentation keeps its own confirmed members; it never borrows a previous scope. */
export function useRetainedSessionPresentation(scope: string, current: SessionSnapshot[] | null): SessionSnapshot[] {
  const retained = useRef({ scope, sessions: current ?? [] })
  if (current !== null) retained.current = { scope, sessions: current }
  else if (retained.current.scope !== scope) retained.current = { scope, sessions: [] }
  return retained.current.sessions
}
