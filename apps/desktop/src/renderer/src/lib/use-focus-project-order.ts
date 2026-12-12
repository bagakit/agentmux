import { useEffect, useLayoutEffect, useReducer, useRef, type RefObject } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { focusScanOrderKey, focusTopicContextKey, type FocusScanLane } from './focus-collection-lanes'
import { EMPTY_FOCUS_PROJECTS, type FocusProjectPreference } from '../../../shared/focus-project-preferences'
import { compareFocusLaneActivity } from './focus-project-lanes'

export type FocusProjectOrder = 'priority' | 'activity' | 'interaction' | 'name'

// Compute once before filtering. A project can span worktrees and a Collection
// can span projects. The header and ordering must use the same member set.
export function withGroupInteractions(lanes: readonly FocusScanLane[], times: ReadonlyMap<string, number>) {
  const latest = new Map<string, number>()
  for (const lane of lanes) {
    const key = focusScanOrderKey(lane)
    let at = latest.get(key) ?? 0
    for (const ref of lane.contextRefs) at = Math.max(at, times.get(focusTopicContextKey(ref.hostId, ref.id)) ?? 0)
    latest.set(key, at)
  }
  return lanes.map(lane => {
    const at = latest.get(focusScanOrderKey(lane))!
    return { ...lane, interactionAt: at > (lane.lastActivityAt ?? 0) ? at : null }
  })
}

function compareFocusProjects(order: FocusProjectOrder, a: FocusScanLane, b: FocusScanLane, stable: boolean): number {
  if (order === 'name') {
    const name = (lane: FocusScanLane) => lane.collection || lane.topicId ? lane.name : lane.labels[0] ?? lane.name
    return name(a).localeCompare(name(b), undefined, { numeric: true, sensitivity: 'base' }) || compareFocusLaneActivity(a, b)
  }
  if (order === 'activity' || order === 'interaction') {
    const delta = (b.interactionAt ?? b.lastActivityAt ?? 0) - (a.interactionAt ?? a.lastActivityAt ?? 0)
    if (delta || stable) return delta
  }
  return compareFocusLaneActivity(a, b)
}

type Position = { order: FocusProjectOrder; revision: number; keys: string[]; pinned: string[] }

function groupAt(root: HTMLElement, target: EventTarget | null) {
  const element = target instanceof Element ? target : target instanceof Node ? target.parentElement : null
  return element && root.contains(element) ? element.closest<HTMLElement>('[data-focus-order-key]')?.dataset.focusOrderKey : undefined
}

/** Keep only occupied slots fixed. Other groups can surface new work immediately. */
export function useFocusProjectOrder<T extends FocusScanLane>(lanes: readonly T[], visible: boolean, layout: RefObject<HTMLElement | null>,
  interaction: RefObject<boolean>, preferences: readonly FocusProjectPreference[] = EMPTY_FOCUS_PROJECTS,
  order: FocusProjectOrder = 'activity', revision = 0): T[] {
  const committed = useRef<Position | null>(null)
  const pointer = useRef<{ over?: string | undefined; down?: string | undefined }>({})
  const [, release] = useReducer(value => value + 1, 0)
  const groups = new Map<string, T[]>()
  for (const lane of lanes) {
    const key = focusScanOrderKey(lane)
    const group = groups.get(key)
    if (group) group.push(lane)
    else groups.set(key, [lane])
  }
  const pinned = preferences.filter(item => item.pinned && groups.has(item.key)).map(item => item.key)
  const pins = new Set(pinned)
  const prior = committed.current
  const stable = visible && prior && prior.order === order && prior.revision === revision &&
    prior.pinned.length === pinned.length && pinned.every((key, index) => key === prior.pinned[index])
  const rank = new Map(stable ? prior.keys.map((key, index) => [key, index]) : [])
  const desired = [...groups.keys()].filter(key => !pins.has(key)).sort((a, b) => {
    const first = groups.get(a)![0]!, second = groups.get(b)![0]!
    const delta = compareFocusProjects(order, first, second, Boolean(stable))
    return delta || (rank.get(a) ?? rank.size) - (rank.get(b) ?? rank.size)
  })
  const root = layout.current
  const held = new Map<number, string>()
  if (root && stable && desired.some((key, index) => key !== prior.keys[index])) {
    const hold = (key?: string) => {
      if (key === undefined || !groups.has(key)) return
      const index = rank.get(key)
      if (index !== undefined && index < desired.length) held.set(index, key)
    }
    hold(pointer.current.over)
    hold(pointer.current.down)
    hold(groupAt(root, root.ownerDocument.activeElement))
    const selection = root.ownerDocument.getSelection()
    if (selection && !selection.isCollapsed) {
      hold(groupAt(root, selection.anchorNode))
      hold(groupAt(root, selection.focusNode))
    }
    for (const control of root.querySelectorAll('.is-menu-open, .focus-context--renaming, [aria-haspopup][aria-expanded="true"]')) hold(groupAt(root, control))
  }
  const occupied = new Set(held.values())
  const free = occupied.size ? desired.filter(key => !occupied.has(key)) : desired
  let cursor = 0
  const keys = occupied.size ? desired.map((_, index) => held.get(index) ?? free[cursor++]!) : desired
  const pending = keys.some((key, index) => key !== desired[index])
  useLayoutEffect(() => { committed.current = visible ? { order, revision, keys, pinned } : null })
  useEffect(() => {
    if (!visible || !layout.current) return
    const root = layout.current, doc = root.ownerDocument
    const over = (event: PointerEvent) => { pointer.current.over = groupAt(root, event.target) }
    const out = (event: PointerEvent) => {
      const next = groupAt(root, event.relatedTarget)
      const changed = next !== pointer.current.over
      pointer.current.over = next
      if (pending && changed) release()
    }
    const down = (event: PointerEvent) => {
      pointer.current.down = groupAt(root, event.target)
      interaction.current = pointer.current.down !== undefined
    }
    const up = () => {
      interaction.current = false
      pointer.current.down = undefined
      if (pending) release()
    }
    const blur = () => { pointer.current.over = undefined; up() }
    root.addEventListener('pointerover', over)
    root.addEventListener('pointerout', out)
    doc.addEventListener('pointerdown', down, true)
    doc.addEventListener('pointerup', up, true)
    doc.addEventListener('pointercancel', blur, true)
    doc.addEventListener('dragend', up, true)
    doc.defaultView?.addEventListener('blur', blur)
    return () => {
      root.removeEventListener('pointerover', over)
      root.removeEventListener('pointerout', out)
      doc.removeEventListener('pointerdown', down, true)
      doc.removeEventListener('pointerup', up, true)
      doc.removeEventListener('pointercancel', blur, true)
      doc.removeEventListener('dragend', up, true)
      doc.defaultView?.removeEventListener('blur', blur)
    }
  }, [visible, layout, interaction, pending])
  useLayoutEffect(() => {
    if (!visible) { pointer.current = {}; interaction.current = false }
  }, [visible, interaction])
  useEffect(() => {
    if (!pending || !layout.current) return
    const root = layout.current, doc = root.ownerDocument
    const observer = new MutationObserver(() => release())
    const rows = root.querySelector('.focus-project-lanes__rows')
    if (rows) observer.observe(rows, { subtree: true, attributeFilter: ['aria-expanded', 'class'] })
    doc.addEventListener('focusout', release)
    doc.addEventListener('selectionchange', release)
    return () => {
      observer.disconnect()
      doc.removeEventListener('focusout', release)
      doc.removeEventListener('selectionchange', release)
    }
  }, [pending, layout])
  return useShallow((ordered: T[]) => ordered)([...pinned, ...keys].flatMap(key => groups.get(key)!))
}
