import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, type RefObject } from 'react'
import type { AgentMuxSpaceCatalog, TopicCategory } from '@agentmux/core/control'
import type { SpaceZoneBindings } from '../../../shared/space-addresses'
import { focusedScanControl, openScanControls, type FocusScanPointer } from './focus-scan-interaction'
import { focusLanesByContext, type FocusContextReference, type FocusProjectLane } from './focus-project-lanes'
import { createFocusCollectionIndex, focusTopicContextKey, projectFocusCollectionLanes, type FocusScanLane } from './focus-collection-lanes'

function interacting(rows: RefObject<HTMLElement | null>, pointer: RefObject<FocusScanPointer>) {
  const root = rows.current
  if (!root) return false
  if (pointer.current.down || focusedScanControl(root, pointer.current) ||
      root.querySelector(openScanControls + ', [data-focus-collection-review]')) return true
  const selection = root.ownerDocument.getSelection()
  return Boolean(selection && !selection.isCollapsed && (root.contains(selection.anchorNode) || root.contains(selection.focusNode)))
}
const membership = (lanes: readonly FocusScanLane[]) => JSON.stringify(lanes.map(lane => [lane.id, lane.contextRefs]))
type CollectionIndex = ReturnType<typeof createFocusCollectionIndex>
function originalLane(index: ReadonlyMap<string, readonly FocusProjectLane[]>, lane: FocusProjectLane, ref: FocusContextReference) {
  const held = index.get(focusTopicContextKey(ref.hostId, ref.id)) ?? []
  return held.find(previous => previous.id === lane.id)
    ?? ((lane.topicId || held[0]?.topicId) && held.length === 1 ? held[0] : undefined)
}

/** Keep existing Contexts in their committed presentation while new ones use current facts. */
function heldProjection(lanes: readonly FocusProjectLane[], previous: readonly FocusProjectLane[],
  priorIndex: CollectionIndex | null, currentIndex: CollectionIndex | null): FocusScanLane[] | undefined {
  if (priorIndex === currentIndex && previous === lanes) return
  const originals = focusLanesByContext(previous)
  if (priorIndex === currentIndex && !lanes.some(lane => lane.contextRefs.some(ref => {
    const original = originalLane(originals, lane, ref)
    return original && (original.id !== lane.id || original.objectKind !== lane.objectKind)
  }))) return
  const segments = new Map<string, { lane: FocusProjectLane; index: CollectionIndex | null }>()
  for (const lane of lanes) {
    const active = new Set(lane.activeAgentRefs.map(ref => focusTopicContextKey(ref.hostId, ref.id)))
    for (const ref of lane.contextRefs) {
      const original = originalLane(originals, lane, ref)
      let source = original ?? lane
      if (original && original.id === lane.id) {
        // Hold only the previous classification; current labels and status stay live.
        const { objectKind: _currentKind, ...current } = lane
        source = original.objectKind ? { ...current, objectKind: original.objectKind } : current
      }
      const key = JSON.stringify([Boolean(original), source.hostId, source.id])
      let segment = segments.get(key)
      if (!segment) {
        const { orderPriority: _previousRank, ...heldScope } = source
        segment = { lane: { ...heldScope, contextRefs: [], activeAgentRefs: [], lastActivityAt: null }, index: original ? priorIndex : currentIndex }
        segments.set(key, segment)
      }
      segment.lane.contextRefs.push(ref)
      if (active.has(focusTopicContextKey(ref.hostId, ref.id))) segment.lane.activeAgentRefs.push(ref)
      segment.lane.lastActivityAt = Math.max(segment.lane.lastActivityAt ?? 0, lane.lastActivityAt ?? 0) || null
      if (lane.orderPriority !== undefined) segment.lane.orderPriority = Math.min(segment.lane.orderPriority ?? lane.orderPriority, lane.orderPriority)
    }
  }
  const result = new Map<string, { lane: FocusScanLane; topics: FocusProjectLane[]; issues: Set<string> }>()
  for (const { lane, index } of segments.values()) {
    for (const projected of index ? projectFocusCollectionLanes([lane], index) : [lane as FocusScanLane]) {
      let entry = result.get(projected.id)
      if (!entry) {
        entry = { lane: projected, topics: [], issues: new Set() }
        result.set(projected.id, entry)
      } else {
        entry.lane.contextRefs.push(...projected.contextRefs)
        entry.lane.activeAgentRefs.push(...projected.activeAgentRefs)
        entry.lane.lastActivityAt = Math.max(entry.lane.lastActivityAt ?? 0, projected.lastActivityAt ?? 0) || null
        if (projected.orderPriority !== undefined) entry.lane.orderPriority = Math.min(entry.lane.orderPriority ?? projected.orderPriority, projected.orderPriority)
      }
      if (projected.collection) entry.topics.push(...projected.collection.topics)
      if (projected.summary) entry.issues.add(projected.summary)
    }
  }
  return [...result.values()].map(({ lane, topics, issues }) => ({ ...lane,
    summary: [...issues].join('\n') || null, ...(lane.collection ? { collection: { ...lane.collection, topics } } : {}) }))
}

/** Defer only reparenting while a card is being used. Current Context facts,
 * new Agents and original control/navigation stay with their original owners. */
export function useFocusCollectionLanes(lanes: readonly FocusProjectLane[], catalog: AgentMuxSpaceCatalog,
  content: { bindings: SpaceZoneBindings; categories: readonly TopicCategory[] }, rows: RefObject<HTMLElement | null>, pointer: RefObject<FocusScanPointer>, visible: boolean): FocusScanLane[] {
  const hasTopics = useMemo(() => lanes.some(lane => lane.objectKind === 'topic' && lane.topicId), [lanes])
  const index = useMemo(() => visible && hasTopics ? createFocusCollectionIndex(catalog, content) : null, [visible, hasTopics, catalog, content])
  const lastIndex = useRef(index)
  // While hidden, keep projecting current lanes through the last known index;
  // on reveal the latest catalog is rebuilt before it can affect membership.
  const currentIndex = index ?? lastIndex.current
  const held = useRef({ index: currentIndex, lanes })
  const [, update] = useReducer(value => value + 1, 0)
  const desired = useMemo<FocusScanLane[]>(() => currentIndex ? projectFocusCollectionLanes(lanes, currentIndex) : [...lanes], [lanes, currentIndex])
  const prior = held.current
  const heldSources = heldProjection(lanes, prior.lanes, prior.index, currentIndex)
  const pending = heldSources !== undefined && membership(desired) !== membership(heldSources) && interacting(rows, pointer)
  useLayoutEffect(() => {
    if (index) lastIndex.current = index
    else if (visible && !hasTopics && !pending) lastIndex.current = null
    if (!pending) held.current = { index: visible && !hasTopics ? null : currentIndex, lanes }
  }, [index, visible, hasTopics, pending, currentIndex, lanes])
  useEffect(() => {
    if (!pending || !rows.current) return
    const root = rows.current, document = root.ownerDocument
    const flush = () => { if (!interacting(rows, pointer)) update() }
    // One-shot interaction release, not a polling timer or a fact subscription.
    const observer = new MutationObserver(flush)
    observer.observe(root, { childList: true, subtree: true, attributeFilter: ['aria-expanded', 'class', 'data-state'] })
    const events = ['focusout', 'pointerup', 'pointercancel', 'dragend', 'keyup', 'selectionchange']
    for (const name of events) document.addEventListener(name, flush)
    document.defaultView?.addEventListener('blur', flush)
    return () => {
      observer.disconnect()
      for (const name of events) document.removeEventListener(name, flush)
      document.defaultView?.removeEventListener('blur', flush)
    }
  }, [pending, rows, pointer])
  if (!pending) return desired
  const desiredIds = new Map<string, Set<string>>()
  for (const lane of desired) for (const topic of lane.collection?.topics ?? [lane]) for (const ref of topic.contextRefs) {
    const key = focusTopicContextKey(ref.hostId, ref.id), ids = desiredIds.get(key) ?? new Set<string>()
    ids.add(lane.id); desiredIds.set(key, ids)
  }
  return heldSources.map(lane => lane.collection ? { ...lane, collection: { ...lane.collection,
    pending: lane.collection.topics.some(topic => topic.contextRefs.some(ref => !desiredIds.get(focusTopicContextKey(ref.hostId, ref.id))?.has(lane.id))) } } : lane)
}
