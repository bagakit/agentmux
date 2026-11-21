import { useLayoutEffect, useRef } from 'react'
import { isKnownAgentTime } from '@agentmux/core/agent-time'
import type { FocusContext } from './focus-context'
import { focusContextIdentityKey } from './focus-context-identity'

type Rank = { at: number; index: number }
const keyOf = (row: FocusContext) => focusContextIdentityKey(row.hostId, row.id)

/** Keep the reading route for this visit, before filters or Zone layout hide any of its members. */
export function useFocusCardOrder(rows: readonly FocusContext[], visible: boolean, interactionTimes?: ReadonlyMap<string, number>,
  revision = 0, now = Date.now()) {
  const interaction = interactionTimes !== undefined
  const committed = useRef({ visible: false, interaction, revision, ranks: new Map<string, Rank>() })
  const previous = committed.current
  const reset = visible && (!previous.visible || previous.interaction !== interaction || previous.revision !== revision)
  let ranks = reset ? new Map<string, Rank>() : previous.ranks
  if (visible) for (const row of rows) {
    const key = keyOf(row)
    if (ranks.has(key)) continue
    const at = interactionTimes ? interactionTimes.get(key) : row.lastActivityAt
    // Write to a fresh snapshot so an interrupted render cannot fix a rank.
    if (ranks === previous.ranks) ranks = new Map(ranks)
    ranks.set(key, { at: isKnownAgentTime(at, now) ? at : 0, index: ranks.size })
  }
  useLayoutEffect(() => { committed.current = { visible, interaction, revision, ranks } }, [visible, interaction, revision, ranks])
  return (a: FocusContext, b: FocusContext): number => {
    const first = ranks.get(keyOf(a)), second = ranks.get(keyOf(b))
    return (second?.at ?? 0) - (first?.at ?? 0) || (first?.index ?? ranks.size) - (second?.index ?? ranks.size)
  }
}
