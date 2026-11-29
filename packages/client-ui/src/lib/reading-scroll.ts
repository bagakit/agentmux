import type { ReadingScrollOrigin, ScrollGeometry } from './activity-autoscroll.js'
import { conversationRangeIntersects, conversationSelectedRange } from './use-conversation-reading-selection.js'

type ReadingScrollKind = Exclude<ReadingScrollOrigin, 'user'>
const scrolls = new WeakMap<HTMLElement, { top: number; kind: ReadingScrollKind }>()

/** Record a completed UI scroll on its exact viewport, without taking control of scrolling. */
export function markProgrammaticReadingScroll(viewport: HTMLElement, kind: ReadingScrollKind = 'restore'): void {
  scrolls.set(viewport, { top: viewport.scrollTop, kind })
}

export function consumeProgrammaticReadingScroll(viewport: HTMLElement): ReadingScrollKind | null {
  const scroll = scrolls.get(viewport)
  scrolls.delete(viewport)
  return scroll?.top === viewport.scrollTop ? scroll.kind : null
}

/** A selection holds the physical reading position without cancelling follow intent. */
export function hasReadingSelection(viewport: HTMLElement | null): boolean {
  const range = conversationSelectedRange(viewport?.ownerDocument.defaultView?.getSelection())
  return Boolean(viewport && range && conversationRangeIntersects(viewport, range))
}

/** Explicit viewport navigation may clear its own selection, never another pane's. */
export function clearSelectionForReadingNavigation(viewport: HTMLElement): boolean {
  const selection = viewport.ownerDocument.defaultView?.getSelection()
  const range = conversationSelectedRange(selection)
  if (!selection || !range) return true
  if (viewport.contains(range.startContainer) && viewport.contains(range.endContainer)) {
    selection.removeAllRanges()
    return true
  }
  return !range.intersectsNode(viewport)
}

/** Read the completed physical movement once, before applying the host's readable-tail geometry. */
export function observeReadingScroll(viewport: HTMLElement, last: { current: ScrollGeometry | null }): { geometry: ScrollGeometry; origin: ReadingScrollOrigin } {
  const current = { scrollTop: viewport.scrollTop, clientHeight: viewport.clientHeight, scrollHeight: viewport.scrollHeight }
  const previous = last.current
  last.current = current
  const marked = consumeProgrammaticReadingScroll(viewport)
  const end = Math.max(0, current.scrollHeight - current.clientHeight)
  const clamped = previous && previous.scrollTop > end && current.scrollTop < previous.scrollTop
    && (previous.clientHeight !== current.clientHeight || previous.scrollHeight !== current.scrollHeight)
    && Math.abs(current.scrollTop - end) <= 1
  return { geometry: current, origin: marked ?? (clamped ? 'restore' : 'user') }
}
