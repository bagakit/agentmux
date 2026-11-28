import { useLayoutEffect, useReducer, useRef } from 'react'
import { isKnownAgentTime } from '@agentmux/core/agent-time'
import type { FocusBucket, FocusContext } from './focus-context'
import { focusContextIdentityKey } from './focus-context-identity'

export type FocusGroupChange = { order: number }
type Rank = {
  at: number; index: number; bucket: FocusBucket
  arrivals?: Partial<Record<FocusBucket, number>>
  change?: FocusGroupChange
}
const keyOf = (row: FocusContext) => focusContextIdentityKey(row.hostId, row.id)

/** Keep the reading route for this visit, before filters or Zone layout hide any of its members. */
export function useFocusCardOrder(rows: readonly FocusContext[], visible: boolean, interactionTimes?: ReadonlyMap<string, number>,
  revision = 0, now = Date.now()) {
  const interaction = interactionTimes !== undefined
  const committed = useRef({ visible: false, interaction, revision, ranks: new Map<string, Rank>(), order: 0 })
  const seen = useRef(new WeakSet<FocusGroupChange>())
  const [, refresh] = useReducer(value => value + 1, 0)
  const previous = committed.current
  const reset = visible && (!previous.visible || previous.interaction !== interaction || previous.revision !== revision)
  let ranks = reset ? new Map<string, Rank>() : previous.ranks
  let order = previous.order
  if (visible) for (const row of rows) {
    const key = keyOf(row)
    const old = previous.ranks.get(key)
    if (!reset && old?.bucket === row.bucket) continue
    // Write to a fresh snapshot so an interrupted render cannot fix a rank.
    if (ranks === previous.ranks) ranks = new Map(ranks)
    const at = interactionTimes ? interactionTimes.get(key) : row.lastActivityAt
    const rank: Rank = reset || !old
      ? { at: isKnownAgentTime(at, now) ? at : 0, index: ranks.size, bucket: row.bucket }
      : { ...old, bucket: row.bucket }
    if (old && previous.visible) {
      if (old.bucket !== row.bucket) {
        rank.change = { order: ++order }
        rank.arrivals = { ...rank.arrivals, [row.bucket]: order }
      } else if (old.change) rank.change = old.change
    }
    ranks.set(key, rank)
  }
  useLayoutEffect(() => { committed.current = { visible, interaction, revision, ranks, order } }, [visible, interaction, revision, ranks, order])
  function compareCards(a: FocusContext, b: FocusContext, bucket?: FocusBucket): number {
    const first = ranks.get(keyOf(a)), second = ranks.get(keyOf(b))
    if (bucket) {
      // A held card uses the rank from the group in which it is still displayed.
      const arrivals = (second?.arrivals?.[bucket] ?? 0) - (first?.arrivals?.[bucket] ?? 0)
      if (arrivals) return arrivals
    }
    return (second?.at ?? 0) - (first?.at ?? 0) || (first?.index ?? ranks.size) - (second?.index ?? ranks.size)
  }
  function groupChange(row: FocusContext, displayedBucket: FocusBucket) {
    const change = ranks.get(keyOf(row))?.change
    return visible && row.bucket === displayedBucket && change && !seen.current.has(change) ? change : undefined
  }
  function acknowledgeGroupChange(change: FocusGroupChange) {
    seen.current.add(change)
    refresh()
  }
  return { compareCards, groupChange, acknowledgeGroupChange }
}
