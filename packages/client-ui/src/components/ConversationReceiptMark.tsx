export { a2aDeliveryReceiptMark, a2aNotificationReceiptMark } from '../lib/a2a-receipt-mark.js'

import { SemanticIcon } from '../theme/icons.js'
import type { SemanticIconId } from '../theme/icon-catalog.js'

/** The source owner determines the status. Both ordinary buttons and native
 * disclosure summaries use the same visible glyph and accessible label. */
export type ConversationReceiptMark = { icon: SemanticIconId; label: string; brief?: string; failed?: boolean }

export function conversationReceiptMarkAttributes(mark: ConversationReceiptMark, accessibleLabel = mark.label) {
  return { className: 'conversation-receipt-mark', title: accessibleLabel, 'aria-label': accessibleLabel, 'data-failed': mark.failed || undefined }
}

export function ConversationReceiptMarkContent({ mark }: { mark: ConversationReceiptMark }) {
  return <><SemanticIcon name={mark.icon} size={14} aria-hidden="true" />{mark.brief && <span>{mark.brief}</span>}</>
}
