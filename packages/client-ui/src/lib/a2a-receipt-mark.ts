import type { DurableAgentMuxMessage } from '@agentmux/core'
import type { ConversationReceiptMark } from '../components/ConversationReceiptMark.js'

/** A positive processing receipt belongs only to this original letter. */
export function a2aDeliveryReceiptMark(state: DurableAgentMuxMessage['delivery']['state']): ConversationReceiptMark {
  switch (state) {
    case 'queued': return { icon: 'conversation.delivery-waiting', label: '已入队' }
    case 'delivered': return { icon: 'conversation.delivery-admitted', label: '原信触达' }
    case 'accepted': return { icon: 'conversation.delivery-admitted', label: '已接单' }
    case 'replied': return { icon: 'conversation.delivery-admitted', label: '已回复' }
    case 'failed': return { icon: 'status.failed', label: '投递失败', brief: '投递失败', failed: true }
    case 'timed-out': return { icon: 'status.failed', label: '投递超时', brief: '投递超时', failed: true }
    case 'cancelled': return { icon: 'status.info', label: '投递已取消', brief: '已取消' }
  }
}

/** Only a submitted notice's own recorded result can establish its confirmation time. */
export function a2aNotificationSubmittedAt(notice: DurableAgentMuxMessage['notification']): number | undefined {
  return notice?.state === 'submitted' ? notice.resultRecordedAt ?? undefined : undefined
}

/** Only the result recorded against the selected notice can confirm its submission. */
export function a2aNotificationReceiptMark(notice: DurableAgentMuxMessage['notification']): ConversationReceiptMark {
  switch (notice?.state) {
    case 'submitted': return a2aNotificationSubmittedAt(notice) === undefined
      ? { icon: 'status.info', label: '通知时间未记录', brief: '时间未记录' }
      : { icon: 'conversation.delivery-admitted', label: '通知确认' }
    case 'pending': return { icon: 'conversation.delivery-waiting', label: '等待通知' }
    case 'not-applied': return { icon: 'status.failed', label: '本次未通知', brief: '未通知', failed: true }
    case 'unconfirmed': return { icon: 'conversation.delivery-unconfirmed', label: '通知待核实', brief: '通知待核实', unconfirmed: true }
    case 'inbox-only': return { icon: 'object.inbox', label: '仅入收件箱' }
    case 'automatic-settled': return { icon: 'status.info', label: '自动提醒已停止', brief: '提醒已停止' }
    case 'unassociated': case undefined: return { icon: 'status.info', label: '通知信息未关联', brief: '关联待核对' }
  }
}
