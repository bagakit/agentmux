import { useEffect, useMemo, useState } from 'react'
import { focusTopicContextKey, type focusScanProjectFilters } from './focus-collection-lanes'
import type { FocusContext } from './focus-context'
import { FOCUS_FILTER_STATES, focusMatchesProject, focusMatchesState, focusMatchesTypes, type FocusFilters, type FocusStateFilter } from './focus-filters'
import type { FocusLaneOrigin, FocusSourceType } from './focus-lane-origin'
import type { FocusProjectLane, FocusRetainedProject } from './focus-project-lanes'
import { focusSearchContextKey } from './focus-search'

type TaskFilter = {
  rows: readonly FocusContext[]
  filters: FocusFilters
  contextKeys: ReadonlySet<string> | undefined
  lanes: ReadonlyMap<string, readonly FocusProjectLane[]>
  origins: ReadonlyMap<string, FocusLaneOrigin>
  projects: ReturnType<typeof focusScanProjectFilters>
  retained: readonly FocusRetainedProject[]
  hosts: readonly { id: string; label: string }[] | undefined
  interactions: ReadonlyMap<string, number> | undefined
  duration: number | undefined
  now: number
  visible: boolean
  inspecting: boolean
}

function increment<T>(counts: Map<T, number>, key: T) {
  counts.set(key, (counts.get(key) ?? 0) + 1)
}

/** Cards, list and map share the same matching set and clock. Menu counts omit
 * only their own dimension and reuse each row's membership and predicates. */
export function useFocusTaskFilter({
  rows, filters, contextKeys, lanes, origins, projects, retained, hosts, interactions, duration, now, visible, inspecting,
}: TaskFilter) {
  const options = useMemo(() => {
    const all = new Map(projects.options)
    for (const { key, name, hostId } of retained) all.set(key, { id: key, name, hostId })
    const names = new Map<string, number>(), labels = new Map(hosts?.map(host => [host.id, host.label]))
    for (const item of all.values()) increment(names, item.name)
    return Array.from(all.values(), item => ({ ...item, count: 0,
      name: names.get(item.name)! > 1 ? `${item.name} · ${labels.get(item.hostId) || item.hostId}` : item.name }))
  }, [projects, retained, hosts])
  const inspect = visible && inspecting
  const states = new Map<FocusStateFilter, number>(), types = new Map<FocusSourceType, number>(), counts = new Map<string, number>()
  let expires = Infinity
  const { projects: selectedProjects, types: selectedTypes, states: selectedStates } = filters
  const checkMemberships = inspect || selectedProjects.length || selectedTypes.length
  const matchRows = checkMemberships || contextKeys || duration !== undefined || selectedStates.length
  const matched = !matchRows ? rows : rows.filter(row => {
    if (contextKeys && !contextKeys.has(focusSearchContextKey(row.hostId, row.id, row.kind))) return false
    const stateMatch = focusMatchesState(row, selectedStates)
    if (!checkMemberships && duration === undefined) return stateMatch
    const key = focusTopicContextKey(row.hostId, row.id)
    if (duration !== undefined) {
      const at = interactions?.get(key)
      if (!at || at + duration < now) return false
      expires = Math.min(expires, at + duration + 1)
    }
    if (!checkMemberships) return stateMatch
    const memberships = lanes.get(key) ?? []
    const keys = inspect || selectedProjects.length ? [...new Set(memberships.flatMap(lane => projects.byLane.get(lane.id) ?? []))] : []
    const sourceTypes = inspect || selectedTypes.length ? [...new Set(memberships.flatMap(lane => origins.get(lane.id)?.contextTypes?.get(key) ?? ['unknown' as const]))] : []
    const projectMatch = !selectedProjects.length || keys.some(id => focusMatchesProject(id, selectedProjects))
    const typeMatch = focusMatchesTypes(sourceTypes, selectedTypes)
    if (inspect) {
      if (typeMatch && stateMatch) for (const id of keys) increment(counts, id)
      if (projectMatch && typeMatch) for (const { id } of FOCUS_FILTER_STATES) if (focusMatchesState(row, [id])) increment(states, id)
      if (projectMatch && stateMatch) for (const type of sourceTypes) increment(types, type)
    }
    return projectMatch && typeMatch && stateMatch
  })
  const [, tick] = useState(0)
  useEffect(() => {
    if (!visible || !Number.isFinite(expires)) return
    const timer = setTimeout(() => tick(value => value + 1), Math.max(0, expires - Date.now()))
    return () => clearTimeout(timer)
  }, [expires, visible])
  const counted = inspect ? options.map(option => ({ ...option, count: counts.get(option.id) ?? 0 })) : options
  return { matched, filterOptions: { projects: counted, states, types } }
}
