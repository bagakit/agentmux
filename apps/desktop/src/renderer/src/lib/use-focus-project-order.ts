import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, type RefObject } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { FocusScanLane } from './focus-collection-lanes'
import { EMPTY_FOCUS_PROJECTS, type FocusProjectPreference } from '../../../shared/focus-project-preferences'
import { focusOrderGroups, focusProjectRoute, placeFocusProjects, type FocusPosition, type FocusProjectOrder } from './focus-project-order'

export type { FocusProjectOrder } from './focus-project-order'

function groupAt(root: HTMLElement, target: EventTarget | null) {
  const element = target instanceof Element ? target : target instanceof Node ? target.parentElement : null
  return element && root.contains(element) ? element.closest<HTMLElement>('[data-focus-order-key]')?.dataset.focusOrderKey : undefined
}

const openControls = '.is-menu-open, .focus-context--renaming, [aria-haspopup][aria-expanded="true"], .focus-project-lanes__axis[data-state="open"]'

/** Only this hook reads the DOM. The order model owns grouping, stable ties and slot placement. */
export function useFocusProjectOrder(lanes: readonly FocusScanLane[], visible: boolean, layout: RefObject<HTMLElement | null>,
  interaction: RefObject<boolean>, preferences: readonly FocusProjectPreference[] = EMPTY_FOCUS_PROJECTS,
  order: FocusProjectOrder = 'activity', revision = 0, times?: ReadonlyMap<string, number>): FocusScanLane[] {
  const committed = useRef<FocusPosition | null>(null)
  const pointer = useRef<{ over?: string | undefined; down?: string | undefined; button?: Element | null }>({})
  const [, release] = useReducer(value => value + 1, 0)
  const model = useMemo(() => focusOrderGroups(lanes, preferences, times), [lanes, preferences, times])
  const { desired, pinned, rank, changed } = focusProjectRoute(model, order, revision, committed.current)
  const root = layout.current
  const occupied = new Set<string>()
  if (root && changed) {
    const hold = (section?: string) => {
      const key = section && model.owner.get(section)
      if (key) occupied.add(key)
    }
    hold(pointer.current.over)
    hold(pointer.current.down)
    // A clicked button can retain focus for hours. Only keyboard focus holds its slot after the pointer leaves.
    const active = root.ownerDocument.activeElement
    if (active !== pointer.current.button) hold(groupAt(root, active))
    const selection = root.ownerDocument.getSelection()
    if (selection && !selection.isCollapsed) {
      hold(groupAt(root, selection.anchorNode))
      hold(groupAt(root, selection.focusNode))
    }
    for (const control of root.querySelectorAll(openControls)) hold(groupAt(root, control))
  }
  const keys = placeFocusProjects(desired, rank, occupied)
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
      pointer.current.button = pointer.current.down && event.target instanceof Element ? event.target.closest('button') : null
      interaction.current = pointer.current.down !== undefined
    }
    const up = () => {
      interaction.current = false
      pointer.current.down = undefined
      if (pending) release()
    }
    const clearButton = (event: Event) => {
      if (event.type === 'keydown' || event.target === pointer.current.button) pointer.current.button = null
    }
    const blur = () => { pointer.current.over = undefined; up() }
    root.addEventListener('pointerover', over)
    root.addEventListener('pointerout', out)
    doc.addEventListener('pointerdown', down, true)
    doc.addEventListener('keydown', clearButton, true)
    doc.addEventListener('focusout', clearButton, true)
    doc.addEventListener('pointerup', up, true)
    doc.addEventListener('pointercancel', blur, true)
    doc.addEventListener('dragend', up, true)
    doc.defaultView?.addEventListener('blur', blur)
    return () => {
      root.removeEventListener('pointerover', over)
      root.removeEventListener('pointerout', out)
      doc.removeEventListener('pointerdown', down, true)
      doc.removeEventListener('keydown', clearButton, true)
      doc.removeEventListener('focusout', clearButton, true)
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
    if (rows) observer.observe(rows, { subtree: true, attributeFilter: ['aria-expanded', 'class', 'data-state'] })
    doc.addEventListener('focusout', release)
    doc.addEventListener('selectionchange', release)
    return () => {
      observer.disconnect()
      doc.removeEventListener('focusout', release)
      doc.removeEventListener('selectionchange', release)
    }
  }, [pending, layout])
  return useShallow((ordered: FocusScanLane[]) => ordered)([...pinned, ...keys].flatMap(key => model.groups.get(key)!.lanes))
}
