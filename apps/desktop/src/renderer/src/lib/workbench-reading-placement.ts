import { markProgrammaticReadingScroll } from '@agentmux/client-ui/reading-scroll'

function isHtmlElement(node: Node | null | undefined): node is HTMLElement {
  return node?.nodeType === 1 && (node as Element).namespaceURI === 'http://www.w3.org/1999/xhtml'
}
type ReadingSelection = { anchor: Node; anchorOffset: number; focus: Node; focusOffset: number }
type ReadingScroll = { element: HTMLElement; top: number; left: number }
function captureReadingSelection(host: HTMLElement): ReadingSelection | null {
  const selection = host.ownerDocument.getSelection()
  const anchor = selection?.anchorNode
  if (!selection || !anchor || !host.contains(anchor)) return null
  const focus = selection.focusNode
  return focus && host.contains(focus)
    ? { anchor, anchorOffset: selection.anchorOffset, focus, focusOffset: selection.focusOffset } : null
}
function captureReadingScrolls(host: HTMLElement, selection: ReadingSelection | null, activeElement: Element | null): ReadingScroll[] {
  const containers = new Set<HTMLElement>()
  const readers = host.querySelectorAll<HTMLElement>('[data-workbench-reading-scroll]')
  for (const node of [...readers, selection?.anchor, selection?.focus, activeElement]) {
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
function restoreReadingSelection(host: HTMLElement, saved: ReadingSelection | null, activeElement: Element | null, active: boolean, reparentedWithoutInput: boolean): void {
  if (!host.isConnected) return
  if (saved && (!host.contains(saved.anchor) || !host.contains(saved.focus))) return
  const document = host.ownerDocument
  const currentInput = document.activeElement
  const restoreInput = active && currentInput === document.body && isHtmlElement(activeElement) && host.contains(activeElement) &&
    (activeElement.isContentEditable || activeElement.matches('input, textarea, [contenteditable="true"]')) &&
    !activeElement.closest('[hidden], [inert], [aria-hidden="true"]')
  if (currentInput && currentInput !== document.body) {
    if (currentInput !== activeElement && isHtmlElement(currentInput)) return
    // Restoring a collapsed caret can focus its editor. A control outside that
    // caret can already hold focus before the move and still own it afterward.
    if (saved && saved.anchor === saved.focus && saved.anchorOffset === saved.focusOffset && !currentInput.contains(saved.anchor)) return
  }
  // A scroll-only snapshot has no selection to repair. Keep the original input
  // repair path below, including its protection for a later selection elsewhere.
  if (!saved && !restoreInput) return
  const selection = document.getSelection()
  if (!selection) return
  const hasRange = selection.rangeCount > 0
  if (!saved && hasRange) return
  // A later selection is the user's current intent. Only repair a DOM-induced
  // collapse, or preserve the exact same already-restored endpoints.
  const unchanged = saved && hasRange && selection.anchorNode === saved.anchor && selection.anchorOffset === saved.anchorOffset &&
    selection.focusNode === saved.focus && selection.focusOffset === saved.focusOffset
  if (!unchanged && hasRange) {
    const current = selection.getRangeAt(0)
    if (!current.collapsed || current.startContainer.nodeType === 3 && !reparentedWithoutInput) return
  }
  // Reparenting can blur a live editor to body. Restore only that exact input
  // in an active presentation; a later focused control remains the user's intent.
  if (restoreInput) activeElement.focus({ preventScroll: true })
  if (saved && !unchanged) selection.setBaseAndExtent(saved.anchor, saved.anchorOffset, saved.focus, saved.focusOffset)
}
type ReadingSnapshot = {
  document: Document
  hadDocumentFocus: boolean
  selection: ReadingSelection | null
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
      snapshot.selection = null
      snapshot.activeElement = null
    }
  }
  function capture(scroll: boolean, retiring = false): void {
    if (!host.isConnected) return
    if (snapshot) {
      if (scroll && !snapshot.scrolls) snapshot.scrolls = captureReadingScrolls(host, snapshot.selection, snapshot.activeElement)
      snapshot.retiring ||= retiring
      return
    }
    const document = host.ownerDocument
    const selection = captureReadingSelection(host)
    const activeElement = document.activeElement
    const scrolls = scroll ? captureReadingScrolls(host, selection, activeElement) : null
    const captured = { document, selection, scrolls, activeElement, retiring, moved: false, hadDocumentFocus: document.hasFocus() }
    snapshot = captured
    // A requested destination can arrive in a later commit. The visible original
    // remains the reading owner until a move or the outgoing slot's removal.
    queueMicrotask(() => { if (snapshot === captured && !captured.moved && !captured.retiring) clear() })
    if (selection || scrolls?.length || activeElement && host.contains(activeElement)) {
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
    if (visible) restoreReadingSelection(host, original.selection, original.activeElement,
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
