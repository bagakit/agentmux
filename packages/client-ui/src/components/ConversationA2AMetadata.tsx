import type { DurableAgentMuxMessage } from '@agentmux/core'
import { a2aDeliveryReceiptMark, a2aNotificationReceiptMark, a2aNotificationSubmittedAt } from '../lib/a2a-receipt-mark.js'
import type { ConversationReceiptMark } from './ConversationReceiptMark.js'
import { ConversationReceiptDisclosure } from './ConversationReceiptDisclosure.js'
import { conversationTimeFormatters, type ConversationTimeFormatter, type ConversationTimeFormatters } from '../lib/conversation-time.js'

type Props = {
  message: DurableAgentMuxMessage
  notificationId?: string | undefined
  timeFormatter?: ConversationTimeFormatter | undefined
}

const validTime = (at: number) => Number.isFinite(new Date(at).getTime())
/** A historical card never borrows the message's later notification. */
export function originalNotice({ message, notificationId }: Props) {
  const notice = message.notification
  return notificationId && notice?.notificationId === notificationId && notice.state !== 'unassociated' ? notice : undefined
}

function modeLabel(notice: ReturnType<typeof originalNotice>) {
  return notice?.mode === 'idle' ? '空闲后通知' : notice?.mode === 'steer' ? '立即通知' : '模式未记录'
}

function RecordedTime({ at, time, withDate, minutes = false }: {
  at: number; time: ConversationTimeFormatters; withDate: boolean; minutes?: boolean
}) {
  if (!validTime(at)) return <span title={String(at)}>时间值无法显示</span>
  return <time dateTime={new Date(at).toISOString()} title={time.detailed(at)}>
    {withDate && time.calendarDate(at) + ' '}{minutes ? time.minuteClock(at) : time.clock(at)}
  </time>
}

type ReceiptScope = 'letter' | 'batch' | 'member'
type ReceiptProps = Props & { scope?: ReceiptScope }

function receiptCrossesDays(props: Props, time: ConversationTimeFormatters) {
  const { envelope, delivery } = props.message
  if (!validTime(envelope.createdAt)) return false
  const sentDay = time.calendarDate(envelope.createdAt)
  const receivedAt = delivery.state === 'queued' ? undefined : delivery.at
  return [originalNotice(props)?.resultRecordedAt, receivedAt].some(at =>
    at != null && validTime(at) && time.calendarDate(at) !== sentDay)
}

export function ConversationA2ASendTime(props: Props) {
  const time = conversationTimeFormatters(props.timeFormatter)
  return <span className="log-turn__time conversation-a2a-sent" aria-label="原信发送时间">
    <RecordedTime at={props.message.envelope.createdAt} time={time} minutes withDate={receiptCrossesDays(props, time)} />
  </span>
}

export function originalReceiptMark({ scope = 'letter', ...props }: ReceiptProps): ConversationReceiptMark {
  const notice = originalNotice(props), notification = a2aNotificationReceiptMark(notice)
  const delivery = a2aDeliveryReceiptMark(props.message.delivery.state)
  if (scope === 'batch') return { ...notification, label: '本批' + notification.label }
  if (scope === 'member') {
    if (notice) return delivery
    return { ...(props.message.delivery.state === 'queued' ? notification : delivery), label: delivery.label + ' · 本封通知关联未确认',
      brief: [delivery.brief, '关联待核对'].filter(Boolean).join(' · ') }
  }
  if (props.message.delivery.state === 'accepted' || props.message.delivery.state === 'replied') return delivery
  if (props.message.delivery.state === 'queued' && a2aNotificationSubmittedAt(notice) !== undefined) return notification
  const primary = delivery.brief || !notification.brief ? delivery : notification
  const brief = [delivery.brief, notification.brief].filter(Boolean).join(' · ')
  return { ...primary, label: delivery.label + ' · ' + notification.label, ...(brief ? { brief } : {}) }
}

/** Only the original journal's latest delivery observation has a recorded delivery clock. */
export function ReceiptFacts({ scope = 'letter', ...props }: ReceiptProps) {
  const notice = originalNotice(props)
  const confirmedAt = a2aNotificationSubmittedAt(notice)
  const sentAt = props.message.envelope.createdAt, delivery = props.message.delivery
  const time = conversationTimeFormatters(props.timeFormatter)
  const acrossDays = receiptCrossesDays(props, time)
  return <dl className="conversation-a2a-receipt-facts" aria-label="回执时间">
    {scope !== 'batch' && <><dt title="原消息创建时间">发送</dt><dd><RecordedTime at={sentAt} time={time} withDate={acrossDays} /></dd></>}
    {scope !== 'member' && <>
      <dt>{a2aNotificationReceiptMark(notice).label}</dt><dd>
        {confirmedAt == null ? null : <RecordedTime at={confirmedAt} time={time} withDate={acrossDays} />}
        {(notice?.state === 'unconfirmed' || notice?.state === 'not-applied') && notice.resultRecordedAt != null && <RecordedTime at={notice.resultRecordedAt} time={time} withDate={acrossDays} />}
        <span className="conversation-a2a-timing__mode">{modeLabel(notice)}</span>
      </dd>
      {notice?.reason && <><dt>通知说明</dt><dd>{notice.reason}</dd></>}
    </>}
    {scope === 'member' && props.notificationId && !notice && <><dt>通知关联</dt><dd>待核对</dd></>}
    {scope !== 'batch' && <>
      {delivery.state !== 'queued' && <><dt>{a2aDeliveryReceiptMark(delivery.state).label}</dt><dd><RecordedTime at={delivery.at} time={time} withDate={acrossDays} /></dd></>}
      {delivery.reason && <><dt>投递说明</dt><dd>{delivery.reason}</dd></>}
      {delivery.state !== 'accepted' && delivery.state !== 'replied' && <><dt>处理时间</dt><dd>未记录</dd></>}
    </>}
  </dl>
}

export function ConversationA2ATiming(props: ReceiptProps) {
  const mark = originalReceiptMark(props)
  return <ConversationReceiptDisclosure className="conversation-a2a-timing conversation-a2a-member-receipt" title={props.scope === 'batch' ? mark.label : '原信回执'} mark={mark}>
    {() => <ReceiptFacts {...props} />}
  </ConversationReceiptDisclosure>
}

export function ConversationA2ADetails(props: Props & { hostId: string; onRefresh?: () => void; refreshing?: boolean | undefined; readIssue?: string | undefined }) {
  const notice = originalNotice(props), message = props.message
  const time = conversationTimeFormatters(props.timeFormatter)
  const fullTime = (at: number) => validTime(at) ? time.detailed(at) : `时间值无法显示（${at}）`
  const execution = message.execution === 'default' ? '默认发送' : message.execution === 'immediate' ? '立即执行请求' : '未记录'
  return <section className="conversation-a2a-metadata" aria-label="原消息与通知记录">
    <dl>
      <dt>发送记录</dt><dd>{fullTime(message.envelope.createdAt)}<small>原消息创建时间</small></dd>
      <dt>原发送意图</dt><dd>{execution}{message.deliveryMode === 'reference' ? ' · 入箱后引用通知' : ''}</dd>
      <dt>通知模式</dt><dd>{modeLabel(notice)}</dd>
      <dt>通知准备</dt><dd>{notice?.preparedAt == null ? '未记录' : fullTime(notice.preparedAt)}</dd>
      <dt>通知结果</dt><dd>{a2aNotificationReceiptMark(notice).label}{notice?.resultRecordedAt == null ? null : <small>结果记录于 {fullTime(notice.resultRecordedAt)}</small>}</dd>
      {notice?.reason ? <><dt>结果说明</dt><dd>{notice.reason}</dd></> : null}
      {message.delivery.state === 'queued' ? <><dt>原信投递</dt><dd>{a2aDeliveryReceiptMark(message.delivery.state).label}</dd></>
        : <><dt>{a2aDeliveryReceiptMark(message.delivery.state).label}</dt><dd>{fullTime(message.delivery.at)}</dd></>}
      {message.delivery.reason && <><dt>投递说明</dt><dd>{message.delivery.reason}</dd></>}
      <dt>开始处理时间</dt><dd>未记录</dd>
      <dt>原消息 ID</dt><dd><code>{message.envelope.messageId}</code></dd>
      <dt>原通知 ID</dt><dd><code>{props.notificationId ?? '未关联'}</code></dd>
      <dt>Host</dt><dd>{props.hostId}</dd>
    </dl>
    {props.onRefresh && <button type="button" className="conversation-a2a-timing__refresh" onClick={props.onRefresh}
      aria-busy={props.refreshing} aria-label="核对原信回执">{props.refreshing ? '正在核对' : '核对原信回执'}</button>}
    {props.readIssue && <span role="status">{props.readIssue}</span>}
    <p>通知确认表示输入提交结果已记录，不代表 Agent 已阅读、接单或完成。默认策略不表示发送方曾显式选择该模式。</p>
  </section>
}
