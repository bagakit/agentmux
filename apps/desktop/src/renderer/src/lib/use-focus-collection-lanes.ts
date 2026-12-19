import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, type RefObject } from 'react'
import type { AgentMuxSpaceCatalog } from '@agentmux/core/control'
import { occupiedScanSection, sectionSelector, watchScanRelease, type FocusScanPointer } from './focus-scan-interaction'
import { focusLaneSegment, type FocusContextReference, type FocusProjectLane } from './focus-project-lanes'
import { createFocusCollectionIndex, focusCollectionMembers, focusScanMembers, focusScanOrderKey, focusTopicContextKey,
  projectFocusCollectionLanes, type FocusProjectContent, type FocusScanLane, type FocusScanMember } from './focus-collection-lanes'

function heldProjection(desired: readonly FocusScanLane[], previous: readonly FocusScanLane[], root: HTMLElement, pointer: FocusScanPointer) {
  let sections: Map<string, HTMLElement> | undefined
  const pending = new Set<HTMLElement>(), checked = new Set<string>()
  function hold(group: FocusScanLane) {
    sections ??= new Map(Array.from(root.querySelectorAll<HTMLElement>(sectionSelector), element => [element.dataset.focusOrderKey!, element]))
    const key = focusScanOrderKey(group), section = sections.get(key)
    if (!section) return false
    if (!checked.has(key)) {
      checked.add(key)
      if (occupiedScanSection(section, pointer)) pending.add(section)
    }
    return pending.has(section)
  }
  const originals = new Map<string, Map<string, FocusScanLane>>()
  for (const group of previous) {
    for (const lane of focusScanMembers(group)) for (const ref of lane.contextRefs) {
      const key = focusTopicContextKey(ref.hostId, ref.id)
      const entries = originals.get(key) ?? new Map<string, FocusScanLane>()
      entries.set(lane.id, group)
      originals.set(key, entries)
    }
  }
  let counts: Map<string, number> | undefined
  function uniquePlacement(key: string) {
    if (!counts) {
      counts = new Map()
      for (const group of desired) for (const lane of focusScanMembers(group)) for (const ref of lane.contextRefs) {
        const subject = focusTopicContextKey(ref.hostId, ref.id)
        counts.set(subject, (counts.get(subject) ?? 0) + 1)
      }
    }
    return counts.get(key) === 1
  }
  const groups = new Map(desired.map(group => [group.id, { group, parts: [] as FocusScanMember[] }]))
  for (const group of desired) for (const lane of focusScanMembers(group)) {
    let targets: Map<FocusScanLane, FocusContextReference[]> | undefined
    for (const [index, ref] of lane.contextRefs.entries()) {
      const key = focusTopicContextKey(ref.hostId, ref.id)
      const entries = originals.get(key)
      let original = entries?.get(lane.id)
      if (!original && entries?.size === 1 && (lane.topicId || entries.values().next().value?.collection) && uniquePlacement(key)) {
        original = entries.values().next().value
      }
      const target = original && original.id !== group.id && hold(original) ? original : group
      if (!targets) {
        if (target === group) continue
        targets = new Map()
        if (index) targets.set(group, lane.contextRefs.slice(0, index))
      }
      const refs = targets.get(target) ?? []
      refs.push(ref)
      targets.set(target, refs)
    }
    if (!targets) {
      groups.get(group.id)!.parts.push(lane)
      continue
    }
    const active = new Set(lane.activeAgentRefs.map(ref => focusTopicContextKey(ref.hostId, ref.id)))
    for (const [target, refs] of targets) {
      const entry = groups.get(target.id) ?? { group: target, parts: [] }
      groups.set(target.id, entry)
      const segment = focusLaneSegment(lane, refs, active)
      entry.parts.push(target === group ? segment : { ...segment, currentGroup: group })
    }
  }
  if (!pending.size) return
  const lanes: FocusScanLane[] = []
  for (const { group, parts } of groups.values()) {
    if (!parts.length) continue
    const original = focusScanMembers(group)
    if (original.length === parts.length && original.every((lane, index) => lane === parts[index])) lanes.push(group)
    else if (!group.collection && parts.length === 1 && !parts[0]!.currentGroup) lanes.push(parts[0]!)
    else lanes.push(focusCollectionMembers(group, parts))
  }
  return { lanes, pending }
}

export function useFocusCollectionLanes(lanes: readonly FocusProjectLane[], catalog: AgentMuxSpaceCatalog,
  content: FocusProjectContent, rows: RefObject<HTMLElement | null>, pointer: RefObject<FocusScanPointer>, visible: boolean): FocusScanLane[] {
  const hasTopics = useMemo(() => lanes.some(lane => lane.objectKind === 'topic' && lane.topicId), [lanes])
  const index = useMemo(() => visible && hasTopics ? createFocusCollectionIndex(catalog, content) : null, [visible, hasTopics, catalog, content])
  const desired = useMemo<FocusScanLane[]>(() => index ? projectFocusCollectionLanes(lanes, index) : [...lanes], [lanes, index])
  const committed = useRef(desired)
  const [revision, update] = useReducer(value => value + 1, 0)
  const projection = useMemo(() => {
    const previous = committed.current
    if (!visible || !rows.current || previous === desired || !hasTopics && !previous.some(group => group.collection || group.segments)) return
    return heldProjection(desired, previous, rows.current, pointer.current)
  }, [desired, visible, rows, pointer, revision, hasTopics])
  const result = visible ? projection?.lanes ?? desired : committed.current
  useLayoutEffect(() => { committed.current = result }, [result])
  useEffect(() => {
    if (!projection) return
    const root = rows.current
    if (!root) { update(); return }
    return watchScanRelease(root, projection.pending, pointer.current, update)
  }, [projection, rows, pointer])
  return result
}
