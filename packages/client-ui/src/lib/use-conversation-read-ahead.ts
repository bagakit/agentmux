import { useCallback, useEffect, useReducer, useRef } from 'react'
import { CONVERSATION_MAX_WINDOW_RECORDS, conversationRecordId, type ConversationWindowSnapshot } from '@agentmux/core/conversation'

type Direction = 'earlier' | 'newer'
type ReadableReserve = { distance: number; target: number; extent?: number }
type Demand = { direction: Direction; remaining: number; waiting: boolean; accepted: ConversationWindowSnapshot | null; force: boolean; allowWindowShift: boolean; reserveBefore: ReadableReserve | null }

export function conversationDirectionCursor(frame: ConversationWindowSnapshot | null | undefined, direction: 'older' | 'newer') {
  if (!frame) return null
  const navigation = frame.window.navigation
  return (navigation.available ?? navigation)[direction]
}

/** A failed source can share a directional receipt with new originals from another source. */
export function createConversationDirectionProgress() {
  const stalled: Partial<Record<Direction, { id: string; revision: number }>> = {}
  function isStalled(direction: Direction, window: ConversationWindowSnapshot['window'] | undefined) {
    const previous = stalled[direction]
    return Boolean(previous && window && previous.id === window.id && previous.revision === window.revision)
  }
  function accept(direction: Direction, original: ConversationWindowSnapshot,
    receipt: { snapshot: ConversationWindowSnapshot | null; error: Error | null } | null) {
    const accepted = receipt?.snapshot
    if (!accepted || accepted.window.id !== original.window.id || accepted.window.revision <= original.window.revision) return null
    if (!receipt.error) return accepted
    if ((receipt.error as Error & { code?: string }).code !== 'AGENT_CONVERSATION_SOURCE_READ_UNAVAILABLE') return null
    // Core record IDs include the original source. A changed version of an existing row adds no reading distance.
    const loaded = new Set<string>()
    for (const unit of original.units) for (const record of unit.records) loaded.add(record.id)
    if (accepted.units.some(unit => unit.records.some(record => !loaded.has(record.id)))) return accepted
    stalled[direction] = { id: accepted.window.id, revision: accepted.window.revision }
    return null
  }
  return { isStalled, accept }
}

/** A finite presentation demand over the existing Reader, never another window. */
export function useConversationReadAhead(input: {
  identity: string
  active: boolean
  loading: boolean
  frame: ConversationWindowSnapshot | null
  canRead: (direction: Direction) => boolean
  readableReserve: (direction: Direction) => ReadableReserve | null
  read: (direction: Direction, continuation: boolean, allowWindowShift: boolean) => Promise<ConversationWindowSnapshot | null> | null
}) {
  const current = useRef(input)
  const demand = useRef<Demand | null>(null)
  const [, receiptArrived] = useReducer((value: number) => value + 1, 0)
  if (current.current.identity !== input.identity || !input.active || demand.current && !input.canRead(demand.current.direction)) demand.current = null
  current.current = input

  const advance = useCallback(() => {
    const next = demand.current, value = current.current
    if (!next || !value.active || value.loading || !value.frame || next.waiting) return
    // Only the completed page from this demand can supply its next reserve.
    if (next.accepted && next.accepted !== value.frame) {
      if (next.accepted.window.id !== value.frame.window.id || value.frame.window.revision >= next.accepted.window.revision) demand.current = null
      return
    }
    if (!value.canRead(next.direction)) { demand.current = null; return }
    const reserve = value.readableReserve(next.direction)
    // A wholly folded page can consume a page without adding readable space.
    // Another gesture can continue; the completed layout alone cannot.
    const previous = next.reserveBefore
    if (!next.allowWindowShift && next.accepted && reserve && previous && reserve.distance <= previous.distance + 1 &&
        (reserve.extent ?? 0) <= (previous.extent ?? 0) + 1) {
      demand.current = null
      return
    }
    if (!next.remaining || !next.force && (!reserve || reserve.distance > reserve.target)) { demand.current = null; return }
    // Core may have finished while React still presents the previous frame.
    // Keep the same demand until the Reader can attach it to the accepted page.
    const frame = value.frame
    const read = value.read(next.direction, next.accepted !== null, next.allowWindowShift && !next.accepted)
    if (!read) return
    next.force = false
    next.reserveBefore = reserve
    next.remaining--
    next.waiting = true
    const settle = (accepted: ConversationWindowSnapshot | null) => {
      if (demand.current !== next) return
      if (!accepted) { demand.current = null; return }
      // Displacing records spends the motion the reader supplied. Layout
      // changes can fill a reserve, but cannot authorize another eviction.
      const opposite = next.direction === 'earlier' ? 'newer' : 'older'
      const before = frame.window.outside[opposite], after = accepted.window.outside[opposite]
      if (after && (!before || before.revision !== after.revision ||
          conversationRecordId(before.record) !== conversationRecordId(after.record))) {
        demand.current = null
        return
      }
      next.waiting = false
      next.accepted = accepted
      receiptArrived()
    }
    void read.then(settle, () => settle(null))
  }, [])
  // Layout is feedback for this exact demand. It cannot create or replenish one.
  useEffect(advance)
  const cancel = useCallback(() => { demand.current = null }, [])
  const request = useCallback((direction: Direction, { force = false, allowWindowShift = false } = {}) => {
    const value = current.current
    if (!value.active || !value.canRead(direction) || !value.frame) return
    if (demand.current?.direction === direction) return
    // Geometry decides how much is readable. One demand can inspect at most a
    // Core-window worth of 100-record source pages, even if all of them fold flat.
    // The next physical reading action can continue; layout cannot renew this work.
    demand.current = { direction, remaining: Math.ceil(CONVERSATION_MAX_WINDOW_RECORDS / 100), waiting: false, accepted: null, force, allowWindowShift, reserveBefore: null }
    advance()
  }, [advance])
  return { request, cancel, hasDemand: () => demand.current !== null }
}
