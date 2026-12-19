import type { FocusContext } from './focus-context'
import type { FocusProjectPreference } from '../../../shared/focus-project-preferences'
import { focusProjectFrames, focusScanOrderKey, focusTopicContextKey, type FocusGroupTime, type FocusScanLane } from './focus-collection-lanes'
import { compareFocusWork } from '@agentmux/client-ui/focus-order'

export type FocusProjectOrder = 'priority' | 'activity' | 'delivery' | 'interaction' | 'name'
export type FocusProjectFilter = (members: readonly FocusScanLane[]) => FocusScanLane[]
type Rank = { lastActivityAt: number; priority: number; index: number }
export type FocusPosition = {
  order: FocusProjectOrder
  revision: number
  ranks: ReadonlyMap<string, Rank>
  visible: readonly string[]
}

/** Build only in delivery view, before filtering. Later work cannot stand in for a delivery. */
export function focusCompletionTimes(contexts: readonly FocusContext[]) {
  const times = new Map<string, number>()
  for (const row of contexts) if (row.lastCompletedAt) times.set(focusTopicContextKey(row.hostId, row.id), row.lastCompletedAt)
  return times
}

function latestMemberTime(lanes: readonly FocusScanLane[], times?: ReadonlyMap<string, number>) {
  let at = 0
  if (times) for (const lane of lanes) for (const ref of lane.contextRefs)
    at = Math.max(at, times.get(focusTopicContextKey(ref.hostId, ref.id)) ?? 0)
  return at
}

function groupTime(order: FocusProjectOrder, activity: number, memberTime: number): FocusGroupTime {
  const lastActivityAt = activity || null
  if (order === 'delivery') return { lastActivityAt, completedAt: memberTime || null }
  return { lastActivityAt, interactionAt: order === 'interaction' && memberTime > activity ? memberTime : undefined }
}

type Group = FocusGroupTime & { lanes: FocusScanLane[]; priority: number; name: string }

/** One sortable slot per displayed project. Keep the original sections and their preference keys. */
export function focusOrderGroups(lanes: readonly FocusScanLane[], preferences: readonly FocusProjectPreference[],
  order: FocusProjectOrder, times?: ReadonlyMap<string, number>, filter?: FocusProjectFilter) {
  const groups = new Map<string, Group>()
  const owner = new Map<string, string>()
  for (const frame of focusProjectFrames(lanes)) {
    const first = frame.lanes[0]!, key = frame.folderKey ?? focusScanOrderKey(first)
    const name = first.collection || first.topicId ? first.name : first.labels[0] ?? first.name
    const topics = frame.topics?.lanes ?? []
    const members = [...frame.lanes, ...topics]
    const visible = filter ? filter(members) : members
    let activity = 0, priority = Infinity
    for (const lane of members) {
      owner.set(focusScanOrderKey(lane), key)
      activity = Math.max(activity, lane.lastActivityAt ?? 0)
      priority = Math.min(priority, lane.orderPriority ?? Infinity)
    }
    const topicTime = latestMemberTime(topics, times)
    const memberTime = Math.max(topicTime, latestMemberTime(frame.lanes, times))
    const orderTime = { ...groupTime(order, activity, memberTime),
      topics: topics.length ? groupTime(order, topics[0]!.lastActivityAt ?? 0, topicTime) : undefined }
    const rows = visible.map(lane => ({ ...lane, orderTime }))
    groups.set(key, { lanes: rows, priority, name, ...orderTime })
  }
  const pins = new Set<string>()
  for (const preference of preferences) {
    const key = owner.get(preference.key)
    if (!preference.pinned || key === undefined || pins.has(key)) continue
    pins.add(key)
    for (const row of groups.get(key)!.lanes) row.orderPinKey = preference.key
  }
  return { groups, owner, pins }
}

type Groups = ReturnType<typeof focusOrderGroups>

export function focusProjectRoute({ groups, pins }: Groups, order: FocusProjectOrder, revision: number, prior: FocusPosition | null, pinnedFirst: boolean) {
  const continuing = prior?.order === order && prior.revision === revision
  const at = (group: Group) => group.completedAt !== undefined
    ? group.completedAt ?? 0 : group.interactionAt ?? group.lastActivityAt ?? 0
  const ranks = new Map<string, Rank>()
  const retained: string[] = [], incoming: string[] = []
  for (const [key, group] of groups) {
    const old = prior?.ranks.get(key)
    const current = at(group)
    ranks.set(key, { lastActivityAt: current, priority: group.priority, index: old?.index ?? prior?.ranks.size ?? 0 })
    if (continuing && order !== 'name' && old && !!old.lastActivityAt === !!current &&
      (order !== 'priority' || old.priority === group.priority)) retained[old.index] = key
    else incoming.push(key)
  }
  const compare = (left: string, right: string) => {
    const first = ranks.get(left)!, second = ranks.get(right)!
    if (order === 'name') return groups.get(left)!.name.localeCompare(groups.get(right)!.name, undefined, { numeric: true, sensitivity: 'base' })
    return order === 'priority' ? compareFocusWork(first, second) : second.lastActivityAt - first.lastActivityAt
  }
  const byCurrentFacts = (left: string, right: string) => compare(left, right) || ranks.get(left)!.index - ranks.get(right)!.index
  incoming.sort(byCurrentFacts)
  const ordered: string[] = []
  let cursor = 0
  for (const key of retained) {
    if (key === undefined) continue
    // Keep tie positions across pin toggles. Manual pins cannot set the insertion point in the ordinary list.
    if (!pinnedFirst || !pins.has(key)) {
      while (cursor < incoming.length && byCurrentFacts(incoming[cursor]!, key) < 0) ordered.push(incoming[cursor++]!)
    }
    ordered.push(key)
  }
  while (cursor < incoming.length) ordered.push(incoming[cursor++]!)
  const pinned = pinnedFirst ? [...pins].filter(key => groups.get(key)!.lanes.length) : []
  const desired: string[] = []
  let refreshable = false
  ordered.forEach((key, index) => {
    ranks.get(key)!.index = index
    if (!groups.get(key)!.lanes.length || pinnedFirst && pins.has(key)) return
    const last = desired.at(-1)
    if (last !== undefined && !refreshable && order !== 'name') refreshable = compare(last, key) > 0
    desired.push(key)
  })
  const changed = continuing && desired.some((key, index) => key !== prior.visible[pinned.length + index])
  const rank = new Map<string, number>()
  if (changed) prior.visible.forEach((key, index) => {
    if (index >= pinned.length && groups.get(key)?.lanes.length && !(pinnedFirst && pins.has(key))) rank.set(key, index - pinned.length)
  })
  return { pinned, desired, ranks, rank, refreshable }
}

/** Only occupied slots stay put. Every other slot follows the current facts. */
export function placeFocusProjects(desired: string[], rank: ReadonlyMap<string, number>, occupied: ReadonlySet<string>) {
  const held = new Map<number, string>()
  for (const key of occupied) {
    const index = rank.get(key)
    if (index !== undefined && index < desired.length) held.set(index, key)
  }
  if (!held.size) return desired
  const fixed = new Set(held.values())
  const free = desired.filter(key => !fixed.has(key))
  let cursor = 0
  return desired.map((_, index) => held.get(index) ?? free[cursor++]!)
}
