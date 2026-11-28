export { a2aDeliveryReceiptMark, a2aNotificationReceiptMark } from '../lib/a2a-receipt-mark.js'

import { SemanticIcon } from '../theme/icons.js'
import { useVisibleWork } from '../lib/use-visible-work.js'
import type { SemanticIconId } from '../theme/icon-catalog.js'

/** The source owner determines the status. Both ordinary buttons and native
 * disclosure summaries use the same visible glyph and accessible label. */
export type ConversationReceiptMark = { icon: SemanticIconId; label: string; hint?: string; brief?: string; failed?: boolean; sending?: boolean; unconfirmed?: boolean }

export function conversationReceiptMarkAttributes(mark: ConversationReceiptMark, accessibleLabel = mark.label) {
  return { className: 'conversation-receipt-mark', title: accessibleLabel, 'aria-label': accessibleLabel, 'data-failed': mark.failed || undefined, 'data-unconfirmed': mark.unconfirmed || undefined }
}

export function ConversationReceiptMarkContent({ mark }: { mark: ConversationReceiptMark }) {
  return <>{mark.sending ? <SendingReceiptIcon mark={mark} /> : <SemanticIcon name={mark.icon} size={14} aria-hidden="true" />}{mark.brief && <span>{mark.brief}</span>}</>
}

/** Subscribe only while the original operation is actively waiting for admission. */
function SendingReceiptIcon({ mark }: { mark: ConversationReceiptMark }) {
  const { ref, visible } = useVisibleWork<HTMLSpanElement>()
  return <span ref={ref} className="conversation-send-receipt__activity"><SemanticIcon name={mark.icon}
    animation={visible ? 'orbit' : 'none'} size={14} aria-hidden="true" /></span>
}
