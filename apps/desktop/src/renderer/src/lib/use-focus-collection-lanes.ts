import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, type RefObject } from 'react'
import type { AgentMuxSpaceCatalog } from '@agentmux/core/control'
import { focusedScanControl, openScanControls, type FocusScanPointer } from './focus-scan-interaction'
import { focusLaneSegment, focusLanesByContext, type FocusContextReference, type FocusProjectLane } from './focus-project-lanes'
import { createFocusCollectionIndex, focusCollectionMembers, focusScanOrderKey, focusTopicContextKey,
  projectFocusCollectionLanes, type FocusProjectContent, type FocusScanLane } from './focus-collection-lanes'

function occupiedSections(root: HTMLElement, pointer: FocusScanPointer, groups: readonly FocusScanLane[]) {
  const occupied = new Set<string>()
  function hold(target: Element) {
    const section = target.closest<HTMLElement>('[data-focus-order-key]')?.dataset.focusOrderKey
    if (section) occupied.add(section)
    else if (groups.length === 1) occupied.add(focusScanOrderKey(groups[0]!))
  }
  if (pointer.over) occupied.add(pointer.over)
  if (pointer.down) occupied.add(pointer.down)
  const control = focusedScanControl(root, pointer)
  if (control) hold(control)
  for (const element of root.querySelectorAll(openScanControls + ', [data-focus-collection-review]')) hold(element)
  const selection = root.ownerDocument.getSelection()
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null
  if (range && !range.collapsed && range.intersectsNode(root)) {
    for (const section of root.querySelectorAll('[data-focus-order-key]')) if (range.intersectsNode(section)) hold(section)
  }
  return occupied
}

function heldProjection(desired: readonly FocusScanLane[], previous: readonly FocusScanLane[], occupied: ReadonlySet<string>) {
  const originals = new Map<string, Map<string, FocusScanLane>>()
  for (const group of previous) {
    if (!occupied.has(focusScanOrderKey(group))) continue
    for (const lane of group.collection?.topics ?? [group]) for (const ref of lane.contextRefs) {
      const key = focusTopicContextKey(ref.hostId, ref.id)
      const entries = originals.get(key) ?? new Map<string, FocusScanLane>()
      entries.set(lane.currentPlacement?.laneId ?? lane.id, group)
      originals.set(key, entries)
    }
  }
  if (!originals.size) return
  const members = (group: FocusScanLane) => group.collection?.topics ?? [group]
  let currentLanes: ReturnType<typeof focusLanesByContext> | undefined
  let previousLanes: ReturnType<typeof focusLanesByContext> | undefined
  const pending = new Set<string>()
  const groups = new Map(desired.map(group => [group.id, { group, parts: [] as FocusScanLane[] }]))
  for (const group of desired) for (const lane of members(group)) {
    if (!lane.contextRefs.some(ref => originals.has(focusTopicContextKey(ref.hostId, ref.id)))) {
      groups.get(group.id)!.parts.push(lane)
      continue
    }
    const targets = new Map<FocusScanLane, FocusContextReference[]>()
    for (const ref of lane.contextRefs) {
      const key = focusTopicContextKey(ref.hostId, ref.id)
      const entries = originals.get(key)
      let original = entries?.get(lane.id)
      if (!original && entries?.size === 1 && (lane.topicId || entries.values().next().value?.collection)) {
        currentLanes ??= focusLanesByContext(desired.flatMap(members))
        previousLanes ??= focusLanesByContext(previous.flatMap(members))
        if (currentLanes.get(key)?.length === 1 && previousLanes.get(key)?.length === 1) original = entries.values().next().value
      }
      const target = original && original.id !== group.id ? original : group
      if (target !== group) pending.add(focusScanOrderKey(target))
      const refs = targets.get(target) ?? []
      refs.push(ref)
      targets.set(target, refs)
    }
    for (const [target, refs] of targets) {
      const entry = groups.get(target.id) ?? { group: target, parts: [] }
      groups.set(target.id, entry)
      if (target === group) {
        entry.parts.push(targets.size === 1 ? lane : focusLaneSegment(lane, refs, lane))
        continue
      }
      const segment = focusLaneSegment(lane, refs, target.collection ? lane : target)
      entry.parts.push({ ...segment, id: target.collection ? JSON.stringify(['held-topic', target.id, lane.id]) : target.id,
        currentPlacement: { laneId: lane.id, group } })
    }
  }
  if (!pending.size) return
  const lanes: FocusScanLane[] = []
  for (const { group, parts } of groups.values()) {
    if (!parts.length) continue
    const original = members(group)
    if (original.length === parts.length && original.every((lane, index) => lane === parts[index])) lanes.push(group)
    else if (!group.collection && parts.length === 1) lanes.push(parts[0]!)
    else lanes.push(focusCollectionMembers(group, parts))
  }
  return { lanes, pending }
}

export function useFocusCollectionLanes(lanes: readonly FocusProjectLane[], catalog: AgentMuxSpaceCatalog,
  content: FocusProjectContent, rows: RefObject<HTMLElement | null>, pointer: RefObject<FocusScanPointer>, visible: boolean): FocusScanLane[] {
  const hasTopics = useMemo(() => lanes.some(lane => lane.objectKind === 'topic' && lane.topicId), [lanes])
  const index = useMemo(() => visible && hasTopics ? createFocusCollectionIndex(catalog, content) : null, [visible, hasTopics, catalog, content])
  const lastIndex = useRef(index)
  const currentIndex = index ?? lastIndex.current
  const desired = useMemo<FocusScanLane[]>(() => currentIndex ? projectFocusCollectionLanes(lanes, currentIndex) : [...lanes], [lanes, currentIndex])
  const committed = useRef(desired)
  const [revision, update] = useReducer(value => value + 1, 0)
  const projection = useMemo(() => {
    const previous = committed.current
    if (!visible || !rows.current || previous === desired || !hasTopics && !previous.some(group => group.collection)) return
    const occupied = occupiedSections(rows.current, pointer.current, previous)
    return occupied.size ? heldProjection(desired, previous, occupied) : undefined
  }, [desired, visible, rows, pointer, revision, hasTopics])
  const result = projection?.lanes ?? desired
  useLayoutEffect(() => {
    if (index) lastIndex.current = index
    else if (visible && !hasTopics && !projection) lastIndex.current = null
    committed.current = result
  }, [index, visible, hasTopics, projection, result])
  useEffect(() => {
    if (!projection || !rows.current) return
    const root = rows.current, document = root.ownerDocument
    const flush = () => {
      const occupied = occupiedSections(root, pointer.current, result)
      for (const section of projection.pending) if (!occupied.has(section)) { update(); return }
    }
    const observer = new MutationObserver(flush)
    observer.observe(root, { childList: true, subtree: true, attributeFilter: ['aria-expanded', 'class', 'data-state'] })
    const events = ['focusin', 'focusout', 'pointerout', 'pointerup', 'pointercancel', 'dragend', 'keyup', 'selectionchange']
    for (const name of events) document.addEventListener(name, flush)
    document.defaultView?.addEventListener('blur', flush)
    flush()
    return () => {
      observer.disconnect()
      for (const name of events) document.removeEventListener(name, flush)
      document.defaultView?.removeEventListener('blur', flush)
    }
  }, [projection, result, rows, pointer])
  return result
}
