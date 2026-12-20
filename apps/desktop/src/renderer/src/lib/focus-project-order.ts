import type { FocusContext } from './focus-context'
import type { FocusProjectPreference } from '../../../shared/focus-project-preferences'
import { focusCollectionTopics, focusProjectFrames, focusScanOrderKey, focusTopicContextKey, type FocusGroupTime, type FocusScanLane } from './focus-collection-lanes'
import { compareFocusWork } from '@agentmux/client-ui/focus-order'

export type FocusProjectOrder = 'priority' | 'activity' | 'delivery' | 'interaction' | 'name'
export type FocusProjectFilter = (members: readonly FocusScanLane[]) => FocusScanLane[]
type Rank = { lastActivityAt: number; openingActivityAt: number; priority: number; index: number }
export type FocusPosition = {
  openedAt: number
  order: FocusProjectOrder
  revision: number
  ranks: ReadonlyMap<string, Rank>
  visible: readonly string[]
}

export type FocusDelivery = {
  at: number
  members: readonly { context: FocusContext; outsideFilter: boolean; topic?: string | undefined }[]
}

export function focusDeliveries(contexts: readonly FocusContext[]) {
  const completed = new Map<string, FocusContext>()
  for (const row of contexts) if (row.lastCompletedAt) completed.set(focusTopicContextKey(row.hostId, row.id), row)
  return completed
}

function groupTime(lanes: readonly FocusScanLane[], visible: readonly FocusScanLane[],
  deliveries?: ReadonlyMap<string, FocusContext>, interactions?: ReadonlyMap<string, number>): FocusGroupTime {
  let activity = 0, interaction = 0, completedAt = 0
  const latest = deliveries && new Map<string, { context: FocusContext; lane: FocusScanLane }>()
  for (const lane of lanes) {
    activity = Math.max(activity, lane.lastActivityAt ?? 0)
    if (!deliveries && !interactions) continue
    for (const ref of lane.contextRefs) {
      const key = focusTopicContextKey(ref.hostId, ref.id)
      if (interactions) interaction = Math.max(interaction, interactions.get(key) ?? 0)
      const context = deliveries?.get(key)
      if (!latest || !context?.lastCompletedAt || context.lastCompletedAt < completedAt) continue
      if (context.lastCompletedAt > completedAt) latest.clear()
      completedAt = context.lastCompletedAt
      latest.set(key, { context, lane })
    }
  }
  const result: FocusGroupTime = { lastActivityAt: activity || null }
  if (interaction > activity) result.interactionAt = interaction
  if (latest) {
    result.delivery = null
    if (completedAt && visible.length) {
      const shown = new Set(visible.flatMap(lane => lane.contextRefs.map(ref => focusTopicContextKey(ref.hostId, ref.id))))
      const headings = new Map<FocusScanLane, ReturnType<typeof focusCollectionTopics>>()
      const members = Array.from(latest, ([key, { context, lane }]) => {
        if (!headings.has(lane)) headings.set(lane, focusCollectionTopics(lane))
        return { context, outsideFilter: !shown.has(key), topic: headings.get(lane)?.get(key)?.name }
      })
      result.delivery = { at: completedAt, members }
    } else if (completedAt) result.delivery = { at: completedAt, members: [] }
  }
  return result
}

type Group = FocusGroupTime & { openingActivityAt: number; lanes: FocusScanLane[]; priority: number; name: string }

/** One sortable slot per displayed project. Keep the original sections and their preference keys. */
export function focusOrderGroups(lanes: readonly FocusScanLane[], preferences: readonly FocusProjectPreference[],
  filter?: FocusProjectFilter, deliveries?: ReadonlyMap<string, FocusContext>, interactions?: ReadonlyMap<string, number>) {
  const groups = new Map<string, Group>()
  const owner = new Map<string, string>()
  for (const frame of focusProjectFrames(lanes)) {
    const first = frame.lanes[0]!, key = frame.folderKey ?? focusScanOrderKey(first)
    const name = first.collection || first.topicId ? first.name : first.labels[0] ?? first.name
    const topics = frame.topics?.lanes ?? []
    const members = [...frame.lanes, ...topics]
    const visible = filter ? filter(members) : members
    let priority = Infinity, openingActivityAt = 0
    for (const lane of members) {
      owner.set(focusScanOrderKey(lane), key)
      priority = Math.min(priority, lane.orderPriority ?? Infinity)
      openingActivityAt = Math.max(openingActivityAt, lane.openingActivityAt ?? 0)
    }
    const orderTime = { ...groupTime(members, visible, deliveries, interactions),
      topics: topics.length ? groupTime(topics, visible, deliveries, interactions) : undefined }
    const rows = visible.map(lane => ({ ...lane, orderTime }))
    groups.set(key, { lanes: rows, priority, name, openingActivityAt, ...orderTime })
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
  const at = (group: Group) => order === 'delivery'
    ? group.delivery?.at ?? 0 : group.interactionAt ?? group.lastActivityAt ?? 0
  const ranks = new Map<string, Rank>()
  const retained: string[] = [], incoming: string[] = []
  let restore = false
  const opening = continuing && order === 'activity' && revision === 0
  for (const [key, group] of groups) {
    const old = prior?.ranks.get(key)
    const current = at(group)
    // A live update must not move this neighbour when another project's
    // pre-visit directory or Session evidence arrives late.
    const openingActivityAt = opening && current >= prior.openedAt
      ? Math.max(old?.openingActivityAt ?? 0, group.openingActivityAt) : current
    ranks.set(key, { lastActivityAt: current, openingActivityAt, priority: group.priority, index: old?.index ?? prior?.ranks.size ?? 0 })
    if (opening && old?.lastActivityAt && openingActivityAt > old.openingActivityAt) restore = true
    if (continuing && order !== 'name' && old && !!old.lastActivityAt === !!current &&
      (order !== 'priority' || old.priority === group.priority)) retained[old.index] = key
    else incoming.push(key)
  }
  const compare = (left: string, right: string) => {
    const first = ranks.get(left)!, second = ranks.get(right)!
    if (order === 'name') return groups.get(left)!.name.localeCompare(groups.get(right)!.name, undefined, { numeric: true, sensitivity: 'base' })
    return order === 'priority' ? compareFocusWork(first, second) : second.lastActivityAt - first.lastActivityAt
  }
  // Only reorder slots with pre-visit facts. A project first seen live keeps
  // the slot it entered against the current clocks, even between two old projects.
  if (restore) {
    const openingTime = (key: string) => ranks.get(key)!.openingActivityAt
    const known = retained.filter(openingTime).sort((left, right) => openingTime(right) - openingTime(left))
    let index = 0
    retained.forEach((key, slot) => { if (openingTime(key)) retained[slot] = known[index++]! })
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
