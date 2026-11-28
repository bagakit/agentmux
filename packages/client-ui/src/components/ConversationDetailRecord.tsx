import type { ReactNode } from 'react'
import { conversationRangeIntersects, type ReadingSelection } from '../lib/use-conversation-reading-selection.js'

const recordSelector = '[data-conversation-layout-key]'

function rangeEdgeChild(parent: Element, container: Node, offset: number, edge: 'start' | 'end'): ChildNode | null {
  if (parent === container) return parent.childNodes.item(edge === 'start' ? offset : offset - 1)
  if (!parent.contains(container)) return edge === 'start' ? parent.firstChild : parent.lastChild
  let child = container
  while (child.parentNode !== parent) child = child.parentNode!
  return child as ChildNode
}

function visitSelectedRecords(branch: Element, range: Range, visit: (node: HTMLElement, range?: Range) => void): void {
  const first = rangeEdgeChild(branch, range.startContainer, range.startOffset, 'start')
  const last = rangeEdgeChild(branch, range.endContainer, range.endOffset, 'end')
  if (!first || !last) return
  // Only the two endpoint branches can be partially selected. Whole interior
  // branches can use the browser's selector without a range test per record.
  for (let node: ChildNode | null = first; node; node = node.nextSibling) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      const element = node as HTMLElement
      const endpoint = node.contains(range.startContainer) || node.contains(range.endContainer)
      if (element.matches(recordSelector)) visit(element, endpoint ? range : undefined)
      if (endpoint) visitSelectedRecords(element, range, visit)
      else for (const record of element.querySelectorAll<HTMLElement>(recordSelector)) visit(record)
    }
    if (node === last) break
  }
}

/** A presentation choice retains the original component and body state. */
export function ConversationDetailRecord({ visible, children }: { visible: boolean; children: ReactNode }) {
  return <div className="conversation-detail-record" hidden={!visible} inert={!visible}>{children}</div>
}

/** Keep only records whose detail policy would otherwise hide the current reading. */
export function protectedConversationDetailRecords(reader: HTMLElement | null, recordKeys: ReadonlySet<string>, selection: ReadingSelection): Set<string> {
  const protectedKeys = new Set<string>()
  if (!reader || recordKeys.size === 0) return protectedKeys
  function protect(node: HTMLElement, range?: Range) {
    const key = node.dataset.conversationLayoutKey!
    if (recordKeys.has(key) && (!range || conversationRangeIntersects(node, range))) protectedKeys.add(key)
  }
  const protectAncestors = (element: Element | null) => {
    // An interleaved reply keeps its own detail level even inside a collapsed
    // group's original reading slot. Focusing it must not insert that header.
    const group = element?.closest('[data-conversation-process-peer]')?.closest('[data-conversation-process-group]')
    for (let node = element?.closest<HTMLElement>(recordSelector); node && node !== reader && node !== group && reader.contains(node);
      node = node.parentElement?.closest<HTMLElement>(recordSelector)) protect(node)
  }
  protectAncestors(selection.focused)
  const endpoints = selection.isCollapsed ? undefined : selection.ranges[0]
  if (!endpoints) return protectedKeys
  const range = reader.ownerDocument.createRange()
  range.setStart(endpoints.start, endpoints.startOffset)
  range.setEnd(endpoints.end, endpoints.endOffset)
  if (conversationRangeIntersects(reader, range)) {
    const common = range.commonAncestorContainer
    const commonElement = common.nodeType === Node.ELEMENT_NODE ? common as Element : null
    const local = reader.contains(common)
    if (local) protectAncestors(commonElement ?? common.parentElement)
    const branch = local ? commonElement : reader
    if (branch) visitSelectedRecords(branch, range, protect)
  }
  return protectedKeys
}
