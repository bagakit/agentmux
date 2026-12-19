import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, type RefObject } from 'react'
import { clickedScanControl, clickedScanTrigger, focusedScanControl, openScanControls, type FocusScanPointer } from './focus-scan-interaction'
import { useShallow } from 'zustand/react/shallow'
import type { FocusContext } from './focus-context'
import type { FocusScanLane } from './focus-collection-lanes'
import { EMPTY_FOCUS_PROJECTS, type FocusProjectPreference } from '../../../shared/focus-project-preferences'
import { focusDeliveries, focusOrderGroups, focusProjectRoute, placeFocusProjects, type FocusPosition, type FocusProjectFilter, type FocusProjectOrder } from './focus-project-order'

export type { FocusProjectOrder } from './focus-project-order'

const scanModifiers = new Set(['Shift', 'Control', 'Alt', 'Meta', 'AltGraph'])

function groupAt(root: HTMLElement, target: EventTarget | null) {
  const element = target instanceof Element ? target : target instanceof Node ? target.parentElement : null
  return element && root.contains(element) ? element.closest<HTMLElement>('[data-focus-order-key]')?.dataset.focusOrderKey : undefined
}

type OrderChoice = { order: FocusProjectOrder; pinnedFirst: boolean; revision: number }
const defaultOrder: OrderChoice = { order: 'activity', pinnedFirst: false, revision: 0 }

/** A scan can change how it uses pins without editing the saved pin list. */
export function useFocusOrderChoice(preferences: readonly FocusProjectPreference[] = EMPTY_FOCUS_PROJECTS) {
  const [choice, change] = useReducer((previous: OrderChoice, action: FocusProjectOrder | 'toggle-pins'): OrderChoice => ({
    order: action === 'toggle-pins' ? previous.order : action,
    pinnedFirst: action === 'toggle-pins' ? !previous.pinnedFirst : previous.pinnedFirst,
    revision: previous.revision + 1
  }), defaultOrder)
  return { choice, controls: {
    order: choice.order, pinnedFirst: choice.pinnedFirst, onOrderChange: change,
    onTogglePinned: choice.pinnedFirst || preferences.some(item => item.pinned) ? () => change('toggle-pins') : undefined
  } }
}

type FocusProjectOrderOptions = {
  lanes: readonly FocusScanLane[]
  visible: boolean
  retainVisit?: boolean
  layout: RefObject<HTMLElement | null>
  pointer: RefObject<FocusScanPointer>
  preferences?: readonly FocusProjectPreference[] | undefined
  choice?: OrderChoice
  interactions?: ReadonlyMap<string, number> | undefined
  contexts?: readonly FocusContext[]
  filter?: FocusProjectFilter
}

/** Translate live interactions to occupied project slots. */
export function useFocusProjectOrder({ lanes, visible, retainVisit, layout, pointer, preferences = EMPTY_FOCUS_PROJECTS,
  choice = defaultOrder, interactions, contexts, filter }: FocusProjectOrderOptions) {
  const { order, revision, pinnedFirst } = choice
  const deliveries = useMemo(() => order === 'delivery' ? focusDeliveries(contexts ?? []) : undefined, [order, contexts])
  const visits = order === 'interaction' ? interactions : undefined
  const committed = useRef<FocusPosition | null>(null)
  const [, release] = useReducer(value => value + 1, 0)
  const model = useMemo(() => focusOrderGroups(lanes, preferences, filter, deliveries, visits), [lanes, preferences, filter, deliveries, visits])
  const { desired, pinned, ranks, rank, refreshable } = focusProjectRoute(model, order, revision, committed.current, pinnedFirst)
  const root = layout.current
  const occupied = new Set<string>()
  if (root && visible && rank.size) {
    const hold = (section?: string) => {
      const key = section && model.owner.get(section)
      if (key) occupied.add(key)
    }
    hold(pointer.current.over)
    hold(pointer.current.down)
    hold(groupAt(root, focusedScanControl(root, pointer.current)))
    const selection = root.ownerDocument.getSelection()
    if (selection && !selection.isCollapsed) {
      hold(groupAt(root, selection.anchorNode))
      hold(groupAt(root, selection.focusNode))
      if (selection.anchorNode !== selection.focusNode) {
        for (const section of root.querySelectorAll<HTMLElement>('[data-focus-order-key]')) {
          if (selection.containsNode(section, true)) hold(section.dataset.focusOrderKey)
        }
      }
    }
    for (const control of root.querySelectorAll(openScanControls)) hold(groupAt(root, control))
  }
  const keys = placeFocusProjects(desired, rank, occupied)
  const pending = keys.some((key, index) => key !== desired[index])
  const displayed = [...pinned, ...keys]
  useLayoutEffect(() => {
    if (visible) committed.current = { order, revision, ranks, visible: displayed }
    else if (!retainVisit) committed.current = null
  })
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
      pointer.current.clicked = pointer.current.down ? clickedScanControl(event.target) : clickedScanTrigger(root, event.target)
    }
    const up = () => {
      pointer.current.down = undefined
      if (pending) release()
    }
    const keyboard = (event: KeyboardEvent) => {
      if (!scanModifiers.has(event.key)) pointer.current.clicked = null
    }
    const focusOut = (event: FocusEvent) => {
      if (event.target === pointer.current.clicked) pointer.current.clicked = null
    }
    const blur = () => { pointer.current.over = undefined; up() }
    root.addEventListener('pointerover', over)
    root.addEventListener('pointerout', out)
    doc.addEventListener('pointerdown', down, true)
    doc.addEventListener('keydown', keyboard, true)
    doc.addEventListener('focusout', focusOut, true)
    doc.addEventListener('pointerup', up, true)
    doc.addEventListener('pointercancel', blur, true)
    doc.addEventListener('dragend', up, true)
    doc.defaultView?.addEventListener('blur', blur)
    return () => {
      root.removeEventListener('pointerover', over)
      root.removeEventListener('pointerout', out)
      doc.removeEventListener('pointerdown', down, true)
      doc.removeEventListener('keydown', keyboard, true)
      doc.removeEventListener('focusout', focusOut, true)
      doc.removeEventListener('pointerup', up, true)
      doc.removeEventListener('pointercancel', blur, true)
      doc.removeEventListener('dragend', up, true)
      doc.defaultView?.removeEventListener('blur', blur)
    }
  }, [visible, layout, pointer, pending])
  useLayoutEffect(() => {
    if (!visible) pointer.current = {}
  }, [visible, pointer])
  useEffect(() => {
    if (!pending || !layout.current) return
    const root = layout.current, doc = root.ownerDocument
    const observer = new MutationObserver(() => release())
    const rows = root.querySelector('.focus-project-lanes__rows')
    if (rows) observer.observe(rows, { subtree: true, attributeFilter: ['aria-expanded', 'class', 'data-state'] })
    doc.addEventListener('focusout', release)
    doc.addEventListener('selectionchange', release)
    return () => {
      observer.disconnect()
      doc.removeEventListener('focusout', release)
      doc.removeEventListener('selectionchange', release)
    }
  }, [pending, layout])
  const ordered = useShallow((rows: FocusScanLane[]) => rows)(displayed.flatMap(key => model.groups.get(key)!.lanes))
  return { ordered, refreshable }
}
