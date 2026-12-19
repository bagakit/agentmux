import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState, type RefObject } from 'react'
import { focusAgentPinKey, type FocusAgentPin, type FocusLanePinEntry } from './focus-agent-pins'
import { focusScanProjectKey, type FocusScanLane } from './focus-collection-lanes'
import type { FocusContext } from './focus-context'
import { focusContextIdentityKey } from './focus-context-identity'

type Placement = {
  laneId: string | null
  id: string
  key: string
  subject: string | undefined
  pin: FocusAgentPin | undefined
}
type Scope = {
  laneId: string | null
  register(placement: Placement): () => void
  outside: ReadonlySet<string> | undefined
  search: RefObject<HTMLInputElement | null>
}
const rowKey = (row: FocusContext) => focusContextIdentityKey(row.hostId, row.id)
const laneKey = (lane: FocusScanLane) => focusScanProjectKey(lane) ?? lane.id
export const FocusRenameScope = createContext<Scope | null>(null)
export const FocusRenamePins = createContext<readonly FocusLanePinEntry[]>([])

export function useFocusRenamePlacement(context: FocusContext) {
  const scope = useContext(FocusRenameScope)
  const pins = useContext(FocusRenamePins)
  const [placement] = useState(() => {
    const key = rowKey(context)
    const pin = pins.find(entry => rowKey(entry.context) === key)
    return { laneId: scope?.laneId ?? null, id: context.id, key, subject: focusAgentPinKey(context),
      pin: pin && { key: pin.key, mode: pin.mode } }
  })
  const register = scope?.register
  useLayoutEffect(() => register?.(placement), [register, placement])
  return scope?.outside?.has(placement.key) ? scope.search : null
}

export function useFocusRenameEditors() {
  const [edits, setEdits] = useState<readonly Placement[]>([])
  const register = useCallback((placement: Placement) => {
    setEdits(previous => [...previous, placement])
    return () => setEdits(previous => previous.filter(item => item !== placement))
  }, [])
  return { edits, register, editingCoordination: edits.some(edit => edit.laneId === null) }
}

export function useFocusRenames({ edits, register }: ReturnType<typeof useFocusRenameEditors>,
  rows: readonly FocusContext[], search: RefObject<HTMLInputElement | null>) {
  const byLane = useMemo(() => {
    if (!edits.length) return
    const ids = new Set(edits.map(edit => edit.id))
    const current = new Map<string, FocusContext>()
    for (const row of rows) if (ids.has(row.id)) current.set(rowKey(row), row)
    const lanes = new Map<Placement['laneId'], { edit: Placement; context: FocusContext }[]>()
    for (const edit of edits) {
      const context = current.get(edit.key)
      if (!context || focusAgentPinKey(context) !== edit.subject) continue
      const held = lanes.get(edit.laneId) ?? []
      held.push({ edit, context })
      lanes.set(edit.laneId, held)
    }
    return lanes
  }, [edits, rows])
  const keepRenameLanes = useCallback((members: readonly FocusScanLane[], matches: FocusScanLane[]) => {
    if (!byLane) return matches
    for (const lane of members) {
      const key = laneKey(lane)
      if (!byLane.has(key) || matches.some(match => laneKey(match) === key)) continue
      matches.push({ ...lane, contextRefs: [], activeAgentRefs: [],
        ...(lane.segments ? { segments: [] } : {}),
        ...(lane.collection ? { collection: { ...lane.collection, topics: [] } } : {}) })
    }
    return matches
  }, [byLane])
  function renameCards(laneId: Placement['laneId'], matches: readonly FocusContext[],
    cards: { ordinary: readonly FocusContext[]; entries: FocusLanePinEntry[] } = { ordinary: matches, entries: [] }) {
    let { ordinary, entries } = cards
    let outside: Set<string> | undefined
    for (const { edit, context } of byLane?.get(laneId) ?? []) {
      if (matches.includes(context)) continue
      outside ??= new Set<string>()
      outside.add(edit.key)
      if (edit.pin) entries = [...entries, { ...edit.pin, context }]
      else ordinary = [...ordinary, context]
    }
    return { ordinary, entries, scope: { laneId, register, search, outside } }
  }
  return { editing: !!byLane?.size, keepRenameLanes, renameCards }
}
