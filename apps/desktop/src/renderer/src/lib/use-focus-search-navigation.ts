import { useId, useLayoutEffect, useState, type KeyboardEvent, type RefObject } from 'react'
import type { AgentSessionHistoryDescriptor } from '@agentmux/core'
import { focusTopicContextKey, type FocusScanLane } from './focus-collection-lanes'
import type { FocusContext } from './focus-context'
import type { FocusSearchLocation } from './focus-search'

export type FocusSearchSegment = 'contexts' | 'locations' | 'history'
export type FocusSearchOption =
  | { kind: 'mote'; key: string; id: string }
  | { kind: 'execution'; key: string; scanId: string }
  | { kind: 'location'; key: string; location: FocusSearchLocation }
  | { kind: 'source'; key: string; source: AgentSessionHistoryDescriptor }

type LaneRows = ReadonlyMap<string, readonly FocusContext[]>

/** Cards and search must use the same cohort for combined project scans. */
export function focusScanContexts(lane: FocusScanLane, rows: LaneRows) {
  if (!lane.zones) return rows.get(lane.id) ?? []
  const unique = new Map<string, FocusContext>()
  for (const zone of lane.zones) for (const row of rows.get(zone.id) ?? []) {
    unique.set(focusTopicContextKey(row.hostId, row.id), row)
  }
  return [...unique.values()]
}

export function focusTaskSearchOptions(coordination: readonly FocusContext[], lanes: readonly FocusScanLane[],
  rows: LaneRows, compareCards: (a: FocusContext, b: FocusContext) => number) {
  const options = new Map<string, FocusSearchOption>()
  for (const { hostId, id } of coordination) {
    const key = focusTopicContextKey(hostId, id)
    options.set(key, { kind: 'mote', key, id })
  }
  for (const lane of lanes) for (const context of [...focusScanContexts(lane, rows)].sort(compareCards)) {
    const key = focusTopicContextKey(context.hostId, context.id)
    if (!options.has(key)) options.set(key, { kind: 'execution', key, scanId: lane.id })
  }
  return [...options.values()]
}

// Keep only an address between renders. A missing highlight cannot fall through
// to the default Enter action (reading history or opening a sole Map result).
type Cursor = Pick<FocusSearchOption, 'kind' | 'key'> | 'removed' | null

export function useFocusSearchNavigation({ input, query, manualSegment, mapMode, enabled, options, activate, searchHistory }: {
  input: RefObject<HTMLInputElement | null>
  query: string
  manualSegment: FocusSearchSegment | null
  mapMode: boolean
  enabled: boolean
  options(): FocusSearchOption[]
  activate(option: FocusSearchOption, target?: HTMLElement): void
  searchHistory(): void
}) {
  const [cursor, setCursor] = useState<Cursor>(null)
  const prefix = useId()
  // Typing and unrelated updates need no ranked copy until the user navigates.
  const address = enabled && cursor !== 'removed' ? cursor : null
  const items = address ? options() : null
  const index = items && address ? items.findIndex(item => item.kind === address.kind && item.key === address.key) : -1
  const active = items?.[index]
  const optionId = active ? `focus-search-${prefix}-${index}` : undefined
  function visibleOption() {
    const option = optionId ? input.current?.ownerDocument.getElementById(optionId) : null
    return option && !option.closest('[hidden], [inert]') ? option : null
  }
  const scanId = active?.kind === 'execution' ? active.scanId : undefined
  useLayoutEffect(() => {
    if (address && !active) setCursor('removed')
    visibleOption()?.scrollIntoView?.({ block: 'nearest' })
  }, [address, optionId, scanId])
  useLayoutEffect(() => { setCursor(null) }, [query, manualSegment, mapMode, enabled])

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (enabled && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      const choices = items ?? options()
      if (!choices.length) return
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      const next = index < 0 ? (step > 0 ? 0 : choices.length - 1) : (index + step + choices.length) % choices.length
      const { kind, key } = choices[next]!
      setCursor({ kind, key })
    } else if (event.key === 'Enter') {
      event.preventDefault()
      if (event.metaKey || event.ctrlKey) { searchHistory(); return }
      if (cursor) {
        const target = visibleOption()
        if (active && target) activate(active, target)
        return
      }
      const choices = enabled && mapMode ? options() : null
      if (choices?.length === 1) activate(choices[0]!)
      else searchHistory()
    }
  }
  return { active, optionId, onKeyDown, invalidate: () => setCursor('removed') }
}
