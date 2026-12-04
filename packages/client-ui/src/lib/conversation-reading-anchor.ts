import type { ConversationProcessMember } from '../components/ConversationRecordSequence.js'
import { conversationSelectedRange } from './use-conversation-reading-selection.js'

export { conversationSelectedRange }

export type ReadingOffset = { offset: number; placedOffset?: number }
export type ReadingAnchor = ReadingOffset & ({ kind: 'record' | 'segment' | 'layout'; id: string }
  | { kind: 'group'; id: string; member?: string })

/** Only following the tail authorizes a fresh latest read. A protected row can be temporarily unmeasurable. */
export type ConversationReadingPosition = ReadingAnchor | 'tail' | null

function processMembers(group: HTMLElement): readonly ConversationProcessMember[] {
  return JSON.parse(group.dataset.conversationProcessMembers ?? '[]')
}

const collapsedHead = ':scope > .wf-observation__header > .wf-head[aria-expanded="false"]'
/** Prefer a visible selected original; endpoint checks never scan the reading window. */
export function selectedConversationReadingNode(root: HTMLElement, selector: string,
  visible: (node: HTMLElement) => boolean, candidates: () => Iterable<Element>): HTMLElement | null {
  const range = conversationSelectedRange(root.ownerDocument.getSelection())
  if (!range) return null
  // Element/offset endpoints can name a process container; it is not an original leaf.
  const isLeaf = (node: HTMLElement) => !node.hasAttribute('data-conversation-process-key')
  const node = range.startContainer
  const element = node.nodeType === 1 ? node as Element : node.parentElement
  const selected = element?.closest<HTMLElement>(selector)
  if (selected && isLeaf(selected) && root.contains(selected) && visible(selected)) return selected
  const end = range.endContainer.nodeType === 1 ? range.endContainer as Element : range.endContainer.parentElement
  const last = end?.closest<HTMLElement>(selector)
  if (last && isLeaf(last) && root.contains(last) && visible(last)) return last
  let first: HTMLElement | null = null
  for (const candidate of candidates()) {
    const row = candidate.closest<HTMLElement>(selector)
    // A group header can intersect a crossing Range without being its readable leaf.
    if (!row || !isLeaf(row) || !root.contains(row)) continue
    if (first && !(row.compareDocumentPosition(first) & 4)) continue
    try { if (!range.intersectsNode(row)) continue } catch { continue }
    if (visible(row)) first = row
  }
  return first
}
// A prepended placeholder can now be the first visible row. Its own top
// will not move when its body expands, but the reader's original row will.
export function readingAnchorInPlace(node: HTMLElement, bounds: DOMRect, anchor: ReadingOffset): boolean {
  const rect = node.getBoundingClientRect()
  return rect.height > 0 && rect.bottom > bounds.top && rect.top < bounds.bottom && rect.top - bounds.top === (anchor.placedOffset ?? anchor.offset)
}

export function conversationReadingAnchor(viewport: HTMLElement, observedScope?: HTMLElement | null, nativeOnly = false,
  visibleShells?: Iterable<Element>, retained?: ReadingAnchor | null): ReadingAnchor | null {
  const bounds = viewport.getBoundingClientRect()
  if (bounds.height <= 0) return null
  const selector = nativeOnly ? '[data-native-record-id], [data-conversation-process-key]' : '[data-segment-key], [data-native-record-id], [data-conversation-process-key], [data-conversation-layout-key]:not([data-conversation-process-key])'
  const selected = selectedConversationReadingNode(viewport, selector, row => anchorFromRows([row], bounds) !== null,
    () => visibleShells ?? (observedScope ?? viewport).querySelectorAll<HTMLElement>(selector))
  const selectedAnchor = selected && anchorFromRows([selected], bounds)
  if (selectedAnchor) return selectedAnchor
  if (retained) {
    const row = anchorNode(observedScope ?? viewport, retained)
    if (row && readingAnchorInPlace(row, bounds, retained)) return retained
  }
  if (visibleShells) {
    // The host already observes these shells for its visible reading band. Reuse
    // those candidates rather than measuring every earlier record on scroll.
    const rows = [...new Set([...visibleShells].map(node => node.closest<HTMLElement>(selector)))]
      .filter((node): node is HTMLElement => Boolean(node && node.isConnected && viewport.contains(node)))
      .sort((a, b) => a === b ? 0 : a.compareDocumentPosition(b) & 4 ? -1 : 1)
    const anchor = anchorFromRows(rows, bounds)
    if (anchor) return anchor
  }
  // Read the actual mixed DOM order. Source priority would choose a later native
  // row over an earlier captured message. A cold observation still has a complete
  // reading path; once visibility is known the scroll path stays local.
  return anchorFromRows((observedScope ?? viewport).querySelectorAll<HTMLElement>(selector), bounds)
}

function anchorFromRows(rows: Iterable<HTMLElement>, bounds: DOMRect): ReadingAnchor | null {
  for (const row of rows) {
    const rect = row.getBoundingClientRect()
    if (rect.height <= 0 || rect.bottom <= bounds.top || rect.top >= bounds.bottom) continue
    if (row.dataset.segmentKey) return { kind: 'segment', id: row.dataset.segmentKey, offset: rect.top - bounds.top }
    if (row.dataset.nativeRecordId) return { kind: 'record', id: row.dataset.nativeRecordId, offset: rect.top - bounds.top }
    if (row.dataset.conversationLayoutKey && !row.dataset.conversationProcessKey) return { kind: 'layout', id: row.dataset.conversationLayoutKey, offset: rect.top - bounds.top }
    const head = row.querySelector<HTMLElement>('.wf-card--observation > .wf-observation__header > .wf-head[aria-expanded="false"]')
    const headRect = head?.getBoundingClientRect(), id = head?.closest<HTMLElement>('.wf-card--observation')?.dataset.observationId
    if (id && headRect && headRect.height > 0 && headRect.bottom > bounds.top && headRect.top < bounds.bottom) {
      const member = processMembers(row)[0]?.id
      return { kind: 'group', id, offset: headRect.top - bounds.top, ...(member ? { member } : {}) }
    }
  }
  return null
}

function anchorNode(viewport: HTMLElement, anchor: ReadingAnchor, regroup = false): HTMLElement | null {
  const id = CSS.escape(anchor.id)
  return anchor.kind === 'group'
    ? foldedAnchor(viewport, id, regroup ? anchor.member : undefined)
    : anchor.kind === 'segment' ? viewport.querySelector<HTMLElement>(`[data-segment-key='${id}']`)
    : anchor.kind === 'layout' ? viewport.querySelector<HTMLElement>(`[data-conversation-layout-key='${id}']`)
    : viewport.querySelector<HTMLElement>(`[data-native-record-id='${id}']`)
}

// Keep the target through successive layout changes. The actual landing can
// differ by a fraction of a pixel and must not be mistaken for user input.
export function restoreReadingOffset<T extends ReadingOffset>(viewport: HTMLElement, row: HTMLElement, anchor: T,
  cause?: 'resize'): T {
  const bounds = viewport.getBoundingClientRect(), rect = row.getBoundingClientRect()
  if (bounds.height <= 0 || rect.height <= 0) return anchor
  const delta = rect.top - bounds.top - anchor.offset
  if (delta) {
    const target = viewport.scrollTop + delta
    viewport.scrollTop = target
    const residual = target - viewport.scrollTop
    if (residual) {
      const placedOffset = row.getBoundingClientRect().top - bounds.top
      if (cause === 'resize' && Math.abs(residual) > 1) return { ...anchor, offset: placedOffset, placedOffset: undefined }
      return placedOffset === anchor.placedOffset ? anchor : { ...anchor, placedOffset }
    }
  }
  return anchor.placedOffset === undefined ? anchor : { ...anchor, placedOffset: undefined }
}

export function restoreConversationAnchor(viewport: HTMLElement, anchor: ReadingAnchor, cause?: 'resize'): ReadingAnchor {
  const row = anchorNode(viewport, anchor, true)
  if (!row) return anchor
  if (anchor.kind === 'group') {
    const id = row.closest<HTMLElement>('.wf-card--observation')?.dataset.observationId
    if (id && id !== anchor.id) anchor = { ...anchor, id }
  }
  return restoreReadingOffset(viewport, row, anchor, cause)
}

function foldedAnchor(viewport: HTMLElement, escapedId: string, member?: string): HTMLElement | null {
  const original = viewport.querySelector<HTMLElement>(`[data-observation-id='${escapedId}']`)?.querySelector<HTMLElement>(collapsedHead)
  if (original || !member) return original ?? null
  // Prepending originals can give the same folded process a different header ID.
  for (const group of viewport.querySelectorAll<HTMLElement>('[data-conversation-process-members]')) {
    if (!processMembers(group).some(record => record.id === member)) continue
    return group.querySelector<HTMLElement>('.wf-card--observation')?.querySelector<HTMLElement>(collapsedHead) ?? null
  }
  return null
}
