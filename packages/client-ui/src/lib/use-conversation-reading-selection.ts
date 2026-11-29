import { useCallback, useLayoutEffect, useRef, useSyncExternalStore, type RefObject } from 'react'
import { useClientUiOwnerDocument } from '../overlay-host.js'

type Endpoints = { start: Node; startOffset: number; end: Node; endOffset: number }
export type ReadingSelection = { rangeCount: number; isCollapsed: boolean; ranges: readonly Endpoints[]; focused: Element | null }
const emptySelection: ReadingSelection = { rangeCount: 0, isCollapsed: true, ranges: [], focused: null }
const serverSnapshot = () => emptySelection
const sameEndpoints = (a: Endpoints, b: Endpoints) => a.start === b.start && a.startOffset === b.startOffset && a.end === b.end && a.endOffset === b.endOffset

/** Use the original Range. Chromium's Selection.isCollapsed can synchronously lay out the document. */
export function conversationSelectedRange(selection: Selection | null | undefined): Range | null {
  const count = selection?.rangeCount ?? 0
  if (!selection || !count) return null
  const range = selection.getRangeAt(0)
  return count === 1 && range.collapsed ? null : range
}

export function conversationRangeIntersects(root: HTMLElement, range: Range): boolean {
  if (root.contains(range.startContainer) || root.contains(range.endContainer)) return true
  try { return range.intersectsNode(root) } catch { return true }
}

/** DOM facts only. React rechecks them before committing each candidate frame. */
export function useConversationReadingSelection(root: RefObject<HTMLElement | null>, candidate: unknown, active: boolean, onChange: (released: boolean) => void): ReadingSelection {
  const platformDocument = useClientUiOwnerDocument()
  const document = root.current?.ownerDocument ?? platformDocument
  const committedOnChange = useRef(onChange)
  const cached = useRef(emptySelection)
  useLayoutEffect(() => { committedOnChange.current = onChange })

  const readSnapshot = useCallback((): ReadingSelection => {
    const node = root.current
    const document = node?.ownerDocument ?? platformDocument
    if (!active || !node || !document) return cached.current = emptySelection
    const activeElement = document.activeElement
    const focused = activeElement && node.contains(activeElement) ? activeElement : null
    const selection = document.defaultView?.getSelection()
    const count = selection?.rangeCount ?? 0
    const ranges: Endpoints[] = []
    let intersects = false
    for (let index = 0; index < count; index++) {
      const range = selection!.getRangeAt(index)
      ranges.push({ start: range.startContainer, startOffset: range.startOffset, end: range.endContainer, endOffset: range.endOffset })
      intersects ||= conversationRangeIntersects(node, range)
    }
    if (!intersects) ranges.length = 0
    if (!intersects && !focused) return cached.current = emptySelection
    const rangeCount = ranges.length, primary = ranges[0]
    const isCollapsed = !primary || (rangeCount === 1 && primary.start === primary.end && primary.startOffset === primary.endOffset)
    const previous = cached.current
    if (previous.focused === focused && previous.rangeCount === rangeCount && previous.isCollapsed === isCollapsed &&
      previous.ranges.length === ranges.length && ranges.every((range, index) => sameEndpoints(range, previous.ranges[index]!))) return previous
    return cached.current = { rangeCount, isCollapsed, ranges, focused }
  }, [root, platformDocument, active])

  const subscribe = useCallback((notify: () => void) => {
    const document = root.current?.ownerDocument ?? platformDocument
    if (!active || !document) return () => {}
    let notified = readSnapshot()
    const update = () => {
      const snapshot = readSnapshot()
      const released = !notified.isCollapsed && snapshot.isCollapsed
      if (snapshot !== notified) { notified = snapshot; notify() }
      committedOnChange.current(released)
    }
    document.addEventListener('selectionchange', update)
    document.addEventListener('focusin', update)
    document.addEventListener('focusout', update)
    return () => {
      document.removeEventListener('selectionchange', update)
      document.removeEventListener('focusin', update)
      document.removeEventListener('focusout', update)
    }
  }, [root, document, platformDocument, active, readSnapshot])
  // A new getSnapshot identity registers this frame's real DOM consistency
  // check even if selectionchange has not reached the document listener yet.
  const getSnapshot = useCallback(() => readSnapshot(), [readSnapshot, candidate])
  return useSyncExternalStore(subscribe, getSnapshot, serverSnapshot)
}
