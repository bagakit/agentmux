import type { FocusContext } from './focus-context'
import type { FocusProjectPreference } from '../../../shared/focus-project-preferences'
import { focusProjectFrames, focusScanOrderKey, focusTopicContextKey, type FocusGroupTime, type FocusScanLane } from './focus-collection-lanes'
import { compareFocusWork } from '@agentmux/client-ui/focus-order'

export type FocusProjectOrder = 'priority' | 'activity' | 'delivery' | 'interaction' | 'name'
export type FocusProjectFilter = (members: readonly FocusScanLane[]) => FocusScanLane[]
export type FocusPosition = { order: FocusProjectOrder; revision: number; keys: string[]; pinned: string[] }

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
    const first = frame.lanes[0]!, key = focusScanOrderKey(first)
    const name = first.collection || first.topicId ? first.name : first.labels[0] ?? first.name
    const topics = frame.topics?.lanes ?? []
    const members = [...frame.lanes, ...topics]
    // Only visible projects own slots. Each keeps its full membership for ranking and pin ownership.
    const visible = filter ? filter(members) : members
    if (!visible.length) continue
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
  // Saving a pin never changes a timestamp. The explicit switch alone reserves the leading slots.
  const pinned = pinnedFirst ? [...pins] : []
  const stable = prior && prior.order === order && prior.revision === revision &&
    prior.pinned.length === pinned.length && pinned.every((key, i) => key === prior.pinned[i])
  const rank = new Map(stable ? prior.keys.map((key, index) => [key, index]) : [])
  const at = (group: Group) => group.completedAt !== undefined
    ? group.completedAt ?? 0 : group.interactionAt ?? group.lastActivityAt ?? 0
  const desired = [...groups.keys()].filter(key => !pinnedFirst || !pins.has(key)).sort((a, b) => {
    const first = groups.get(a)!, second = groups.get(b)!
    if (order === 'name') {
      const byName = first.name.localeCompare(second.name, undefined, { numeric: true, sensitivity: 'base' })
      if (byName) return byName
    }
    const delta = order === 'activity' || order === 'interaction' || order === 'delivery' ? at(second) - at(first)
      : compareFocusWork(first, second)
    return delta || (rank.get(a) ?? rank.size) - (rank.get(b) ?? rank.size)
  })
  return { pinned, desired, rank, changed: Boolean(stable && desired.some((key, i) => key !== prior.keys[i])) }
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
