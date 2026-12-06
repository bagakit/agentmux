import { useCallback, useLayoutEffect, useReducer, useRef } from 'react'
import { isKnownAgentTime } from '@agentmux/core/agent-time'
import type { FocusBucket, FocusContext } from './focus-context'
import { focusContextIdentityKey } from './focus-context-identity'

export type FocusGroupChange = { order: number; presented?: true }
export type FocusGroupChanges = ReadonlyMap<string, FocusGroupChange>
export type FocusGroupObservation = {
  change: FocusGroupChange
  retainedByLane?: Map<string, FocusGroupChange | undefined>
}
type Rank = {
  at: number; index: number; bucket: FocusBucket
  observation?: FocusGroupObservation
}
const keyOf = (row: FocusContext) => focusContextIdentityKey(row.hostId, row.id)

/** Keep the reading route for this visit, before filters or Zone layout hide any of its members. */
export function useFocusCardOrder(rows: readonly FocusContext[], visible: boolean, interactionTimes?: ReadonlyMap<string, number>,
  revision = 0, now = Date.now()) {
  const interaction = interactionTimes !== undefined
  const committed = useRef({ visible: false, interaction, revision, ranks: new Map<string, Rank>(), order: 0, visitStart: 0, orderStart: 0 })
  const seen = useRef(new WeakSet<FocusGroupChange>())
  const [, refresh] = useReducer(value => value + 1, 0)
  const previous = committed.current
  const reset = visible && (!previous.visible || previous.interaction !== interaction || previous.revision !== revision)
  const visitStart = visible && !previous.visible ? previous.order : previous.visitStart
  const orderStart = reset ? previous.order : previous.orderStart
  let ranks = reset ? new Map<string, Rank>() : previous.ranks
  let order = previous.order
  if (visible) for (const row of rows) {
    const key = keyOf(row)
    const old = previous.ranks.get(key)
    // An unknown clock is provisional. Freeze only the first reliable sample of this scan.
    let at = reset ? 0 : old?.at ?? 0
    if (!at) {
      const sample = interactionTimes ? interactionTimes.get(key) : row.lastActivityAt
      if (isKnownAgentTime(sample, now)) at = sample
    }
    if (!reset && old?.bucket === row.bucket && old.at === at) continue
    // Write to a fresh snapshot so an interrupted render cannot fix a rank.
    if (ranks === previous.ranks) ranks = new Map(ranks)
    const rank: Rank = reset || !old
      ? { at, index: ranks.size, bucket: row.bucket }
      : { ...old, at, bucket: row.bucket }
    if (old && previous.visible) {
      if (old.bucket !== row.bucket) {
        rank.observation = { change: { order: ++order } }
      } else if (old.observation) rank.observation = old.observation
    }
    ranks.set(key, rank)
  }
  useLayoutEffect(() => { committed.current = { visible, interaction, revision, ranks, order, visitStart, orderStart } },
    [visible, interaction, revision, ranks, order, visitStart, orderStart])
  function placementOrder(order?: number) {
    return order !== undefined && order > orderStart ? order : 0
  }
  function compareCards(a: FocusContext, b: FocusContext, placedChanges?: FocusGroupChanges): number {
    const firstKey = keyOf(a), secondKey = keyOf(b)
    if (placedChanges?.size) {
      const arrivals = placementOrder(placedChanges.get(secondKey)?.order) - placementOrder(placedChanges.get(firstKey)?.order)
      if (arrivals) return arrivals
    }
    const first = ranks.get(firstKey), second = ranks.get(secondKey)
    return (second?.at ?? 0) - (first?.at ?? 0) || (first?.index ?? ranks.size) - (second?.index ?? ranks.size)
  }
  function observedGroupChange(key: string) {
    return visible ? ranks.get(key)?.observation : undefined
  }
  function unreadGroupChange(change: FocusGroupChange | undefined) {
    return visible && change && change.order > visitStart && !seen.current.has(change) ? change : undefined
  }
  const acknowledgeGroupChange = useCallback((change: FocusGroupChange) => {
    seen.current.add(change)
    refresh()
  }, [])
  return { compareCards, observedGroupChange, unreadGroupChange, acknowledgeGroupChange }
}
