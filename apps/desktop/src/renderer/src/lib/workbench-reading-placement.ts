import { markProgrammaticReadingScroll } from '@agentmux/client-ui/reading-scroll'

function isHtmlElement(node: Node | null | undefined): node is HTMLElement {
  return node?.nodeType === 1 && (node as Element).namespaceURI === 'http://www.w3.org/1999/xhtml'
}
type ReadingRange = { start: Node; startOffset: number; end: Node; endOffset: number }
type ReadingScroll = { element: HTMLElement; top: number; left: number }
function captureReadingRanges(host: HTMLElement): ReadingRange[] {
  const selection = host.ownerDocument.getSelection()
  return selection ? Array.from({ length: selection.rangeCount }, (_, index) => {
    const range = selection.getRangeAt(index)
    return host.contains(range.startContainer) && host.contains(range.endContainer)
      ? { start: range.startContainer, startOffset: range.startOffset, end: range.endContainer, endOffset: range.endOffset }
      : null
  }).filter((range): range is ReadingRange => range !== null) : []
}
function captureReadingScrolls(host: HTMLElement, ranges: ReadingRange[], activeElement: Element | null): ReadingScroll[] {
  const containers = new Set<HTMLElement>()
  const readers = host.querySelectorAll<HTMLElement>('[data-workbench-reading-scroll]')
  for (const node of [...readers, ...ranges.flatMap(range => [range.start, range.end]), activeElement]) {
    let element = isHtmlElement(node) ? node : node?.parentElement
    while (element && host.contains(element)) {
      containers.add(element)
      element = element.parentElement
    }
  }
  const scrolls: ReadingScroll[] = []
  for (const element of containers) {
    const top = element.scrollTop, left = element.scrollLeft
    if (top || left) scrolls.push({ element, top, left })
  }
  return scrolls
}
function restoreReadingRanges(host: HTMLElement, ranges: ReadingRange[], activeElement: Element | null, active: boolean, reparentedWithoutInput = false): void {
  if (!host.isConnected) return
  if (!ranges.every(endpoints => host.contains(endpoints.start) && host.contains(endpoints.end))) return
  const document = host.ownerDocument
  const currentInput = document.activeElement
  const restoreInput = active && currentInput === document.body && isHtmlElement(activeElement) && host.contains(activeElement) &&
    (activeElement.isContentEditable || activeElement.matches('input, textarea, [contenteditable="true"]')) &&
    !activeElement.closest('[hidden], [inert], [aria-hidden="true"]')
  // A scroll-only snapshot has no selection to repair. Keep the original input
  // repair path below, including its protection for a later selection elsewhere.
  if (ranges.length === 0 && !restoreInput) return
  const selection = document.getSelection()
  if (!selection) return
  if (ranges.length === 0 && selection.rangeCount) {
    const current = selection.getRangeAt(0)
    if (!current.collapsed && !host.contains(selection.anchorNode)) return
  }
  if (currentInput !== activeElement && isHtmlElement(currentInput) &&
    currentInput !== document.body) return
  // A later selection is the user's current intent. Only repair a DOM-induced
  // collapse, or preserve the exact same already-restored endpoints.
  let unchanged = selection.rangeCount === ranges.length
  for (let index = 0; index < selection.rangeCount; index++) {
    const current = selection.getRangeAt(index)
    const original = ranges[index]
    if (!original) return
    const same = current.startContainer === original.start && current.startOffset === original.startOffset &&
      current.endContainer === original.end && current.endOffset === original.endOffset
    if (!same) unchanged = false
    if (!same && (!current.collapsed || current.startContainer.nodeType === 3 && !reparentedWithoutInput)) return
  }
  // Reparenting can blur a live editor to body. Restore only that exact input
  // in an active presentation; a later focused control remains the user's intent.
  if (restoreInput) activeElement.focus({ preventScroll: true })
  if (unchanged) return
  selection.removeAllRanges()
  for (const endpoints of ranges) {
    const range = document.createRange()
    range.setStart(endpoints.start, endpoints.startOffset)
    range.setEnd(endpoints.end, endpoints.endOffset)
    selection.addRange(range)
  }
}
type ReadingSnapshot = {
  document: Document
  hadDocumentFocus: boolean
  ranges: ReadingRange[]
  scrolls: ReadingScroll[] | null
  activeElement: Element | null
  retiring: boolean
  moved: boolean
}

const departingHosts = new WeakMap<Element, () => void>()

export function captureDepartingWorkbenchSlot(slot: HTMLDivElement): void {
  for (const child of slot.children) departingHosts.get(child)?.()
}

export function createWorkbenchReadingPlacement(host: HTMLElement) {
  let snapshot: ReadingSnapshot | null = null
  let listenDocument: Document | null = null
  const userEvents = ['pointerdown', 'keydown', 'beforeinput', 'wheel', 'touchmove'] as const
  const clear = () => {
    for (const event of userEvents) listenDocument?.removeEventListener(event, onUserInput, true)
    listenDocument = null
    snapshot = null
  }
  function onUserInput(event: Event): void {
    if (!snapshot) return
    if (event.composedPath().includes(host) || !snapshot.scrolls?.length) {
      clear()
    } else {
      // Opening a parked reader can change document focus, but its scrolling
      // remains the original reader's state until the user interacts there.
      snapshot.ranges = []
      snapshot.activeElement = null
    }
  }
  function capture(scroll: boolean, retiring = false): void {
    if (!host.isConnected) return
    if (snapshot) {
      if (scroll && !snapshot.scrolls) snapshot.scrolls = captureReadingScrolls(host, snapshot.ranges, snapshot.activeElement)
      snapshot.retiring ||= retiring
      return
    }
    const document = host.ownerDocument
    const ranges = captureReadingRanges(host)
    const activeElement = document.activeElement
    const scrolls = scroll ? captureReadingScrolls(host, ranges, activeElement) : null
    const captured = { document, ranges, scrolls, activeElement, retiring, moved: false, hadDocumentFocus: document.hasFocus() }
    snapshot = captured
    // A requested destination can arrive in a later commit. The visible original
    // remains the reading owner until a move or the outgoing slot's removal.
    queueMicrotask(() => { if (snapshot === captured && !captured.moved && !captured.retiring) clear() })
    if (ranges.length || scrolls?.length || activeElement && host.contains(activeElement)) {
      listenDocument = document
      for (const event of userEvents) document.addEventListener(event, onUserInput, true)
    }
  }
  function restore(original: ReadingSnapshot, active: boolean, visible: boolean): void {
    const document = host.ownerDocument
    const adopted = original.document !== document
    // Preserve a hidden same-document transition until its next reveal or user input.
    if (!visible && !adopted) return
    clear()
    const focused = document.activeElement
    if (original.scrolls) {
      for (const { element, top, left } of original.scrolls) {
        if (!host.contains(element) || !element.isConnected) continue
        if (adopted || top && element.scrollTop === 0) {
          element.scrollTop = top
          markProgrammaticReadingScroll(element)
        }
        if (adopted || left && element.scrollLeft === 0) element.scrollLeft = left
      }
    }
    if (visible) restoreReadingRanges(host, original.ranges, original.activeElement,
      active && (!adopted || original.hadDocumentFocus), adopted || focused === original.activeElement)
  }
  return {
    listen(beforeRemoval: () => void): () => void {
      departingHosts.set(host, beforeRemoval)
      return () => { departingHosts.delete(host); clear() }
    },
    capture,
    moved(): void { if (snapshot) snapshot.moved = true },
    restoreAdoption(active: boolean, visible: boolean): void {
      // Main can show the destination only after the placement receipt. Restore
      // the original source presentation before that receipt can resolve.
      if (snapshot) restore(snapshot, active, visible)
    },
    restoreAfterPlacement(presentation: () => { active: boolean; visible: boolean }): void {
      const original = snapshot
      if (!original?.moved) return
      // Nested hosts and the original editor finish the same placement commit first.
      queueMicrotask(() => {
        if (snapshot !== original || !host.isConnected) return
        const { active, visible } = presentation()
        restore(original, active, visible)
      })
    }
  }
}
