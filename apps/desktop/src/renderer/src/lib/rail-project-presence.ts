import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { agentRegionNameReference, currentCoreSpatialGraph, type AppState } from '../store'
import { useDirectorySessions } from './workbench-session-subscriptions'
import { useAppStoreWhen } from './use-observed-app-store'
import { createHomeRegionSelector } from './project-home-work'
import { agentRegionsByZone } from './workspace-agent-scope'
import { workbenchSelectionCatalog } from './desktop-focus-navigation'
import { recoveryPresentation } from './session-presentation'
import type { SpaceProject } from './space-projects'
import type { SessionSnapshot, WorkspaceRecord } from '../../../shared/contracts'

type Member = Pick<SpaceProject, 'hostId' | 'overview'> & { workspaces?: readonly WorkspaceRecord[] }
const none: SessionSnapshot[] = []

/** A rail branch belongs to one resource Host. Resolve open Topic Regions
 * with the same original binding checks used by the project overview. */
export function useRailProjectSessions(projects: readonly Member[], visible: boolean) {
  const host = projects[0]?.hostId
  const { directories, topics } = useMemo(() => ({
    directories: projects.flatMap(p => [
      ...p.workspaces ?? [], ...p.overview?.paths?.map(path => ({ hostId: p.hostId, path })) ?? []
    ]),
    topics: projects.flatMap(p => p.overview?.members ?? [])
  }), [projects])
  const directory = useDirectorySessions(directories, visible)
  const active = visible && !!host && topics.length > 0
  const regions = useAppStoreWhen(active, state => active ? agentRegionsByZone(workbenchSelectionCatalog(state)) : null)
  const select = useMemo(() => {
    if (!host || !regions || !topics.some(topic => regions.has(topic.zoneId))) return null
    const read = createHomeRegionSelector(host, topics, regions, agentRegionNameReference)
    let previous: AppState['sessions'] | undefined
    let bindings: ReturnType<typeof read> | undefined
    let linked = none
    return (state: AppState) => {
      const current = read(state.sessions, currentCoreSpatialGraph())
      if (previous === state.sessions && bindings === current) return linked
      previous = state.sessions
      bindings = current
      linked = [...new Set(current.values())].flatMap(id => {
        const session = recoveryPresentation(state.sessions, host, id)
        return session ? [session] : []
      })
      return linked
    }
  }, [host, regions, topics])
  const linked = useAppStoreWhen(!!select, useShallow(select ?? (() => none)))
  return useMemo(() => {
    if (!linked.length) return directory
    return [...new Set([...directory, ...linked])]
  }, [directory, linked])
}
