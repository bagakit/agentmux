import type { ReactNode } from 'react'
import { conversationRangeIntersects } from '../lib/use-conversation-reading-selection.js'

const recordSelector = '[data-conversation-layout-key]'

/** A presentation choice retains the original component and body state. */
export function ConversationDetailRecord({ visible, children }: { visible: boolean; children: ReactNode }) {
  return <div className="conversation-detail-record" hidden={!visible} inert={!visible}>{children}</div>
}

/** Keep only records whose detail policy would otherwise hide the current reading. */
export function protectedConversationDetailRecords(reader: HTMLElement | null, recordKeys: ReadonlySet<string>): Set<string> {
  const protectedKeys = new Set<string>()
  if (!reader || recordKeys.size === 0) return protectedKeys
  function protect(node: HTMLElement, range?: Range) {
    const key = node.dataset.conversationLayoutKey!
    if (recordKeys.has(key) && (!range || conversationRangeIntersects(node, range))) protectedKeys.add(key)
  }
  const protectAncestors = (element: Element | null) => {
    for (let node = element?.closest<HTMLElement>(recordSelector); node && node !== reader && reader.contains(node);
      node = node.parentElement?.closest<HTMLElement>(recordSelector)) protect(node)
  }
  const { ownerDocument: document } = reader
  const focused = document.activeElement
  if (focused && focused !== document.body && reader.contains(focused)) protectAncestors(focused)
  const selection = document.defaultView?.getSelection()
  const range = selection && !selection.isCollapsed && selection.rangeCount ? selection.getRangeAt(0) : null
  if (range && conversationRangeIntersects(reader, range)) {
    const common = range.commonAncestorContainer
    const commonElement = common.nodeType === Node.ELEMENT_NODE ? common as Element : null
    const local = reader.contains(common)
    if (local) protectAncestors(commonElement ?? common.parentElement)
    const branch = local ? commonElement : reader
    for (const node of branch?.querySelectorAll<HTMLElement>(recordSelector) ?? []) protect(node, range)
  }
  return protectedKeys
}
