import type { DurableAgentMuxMessage } from '@agentmux/core'
import { formatClock } from '../lib/conversation-time.js'

type Props = {
  message: DurableAgentMuxMessage
  notificationId?: string | undefined
  timeFormatter?: ((timestamp: number) => string) | undefined
}

const validTime = (at: number) => Number.isFinite(new Date(at).getTime())
const fullTime = (at: number) => !validTime(at) ? `时间值无法显示（${at}）` : new Date(at).toLocaleString(undefined, { year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZoneName: 'short' })

/** A historical card never borrows the message's later notification. */
export function originalNotice({ message, notificationId }: Props) {
  const notice = message.notification
  return notificationId && notice?.notificationId === notificationId && notice.state !== 'unassociated' ? notice : undefined
}

function modeLabel(notice: ReturnType<typeof originalNotice>) {
  return notice?.mode === 'idle' ? '空闲后通知' : notice?.mode === 'steer' ? '立即通知' : '模式未记录'
}

function notificationLabel(notice: ReturnType<typeof originalNotice>) {
  if (!notice) return '通知信息未关联'
  if (notice.state === 'submitted') return notice.resultRecordedAt == null ? '通知时间未记录' : '通知确认'
  if (notice.state === 'unconfirmed') return '通知待核实'
  if (notice.state === 'not-applied') return '本次未通知'
  return '等待通知'
}

function RecordedTime({ at, renderClock, withDate = false }: { at: number; renderClock: (at: number) => string; withDate?: boolean }) {
  const date = new Date(at)
  if (!validTime(at)) return <span title={String(at)}>时间值无法显示</span>
  return <time dateTime={date.toISOString()} title={fullTime(at)}>
    {withDate ? `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()} ` : ''}{renderClock(at)}
  </time>
}

export function ConversationA2ASendTime(props: Props) {
  const notice = originalNotice(props)
  const sentAt = props.message.envelope.createdAt
  const other = notice?.state === 'submitted' ? notice.resultRecordedAt : null
  const acrossDays = other != null && new Date(other).toDateString() !== new Date(sentAt).toDateString()
  return <span className="log-turn__time conversation-a2a-sent" title="原消息创建时间">
    发送 <RecordedTime at={sentAt} renderClock={props.timeFormatter ?? formatClock} withDate={acrossDays} />
  </span>
}

export function NotificationTiming(props: Props) {
  const notice = originalNotice(props), sentAt = props.message.envelope.createdAt
  const confirmedAt = notice?.state === 'submitted' ? notice.resultRecordedAt : undefined
  const acrossDays = confirmedAt != null && new Date(sentAt).toDateString() !== new Date(confirmedAt).toDateString()
  return <span className="conversation-a2a-timing__notice">
    <span className="conversation-a2a-timing__stage" data-notification-state={notice?.state ?? 'unassociated'}
      title="本次引用通知的提交结果">
      <span>{notificationLabel(notice)}</span>
      {confirmedAt == null ? null : <RecordedTime at={confirmedAt} renderClock={props.timeFormatter ?? formatClock} withDate={acrossDays} />}
    </span>
    <span className="conversation-a2a-timing__mode">{modeLabel(notice)}</span>
  </span>
}

/** A delivery observation records the latest exact stage, not timestamps for all earlier stages. */
export function ProcessingTiming({ message, timeFormatter = formatClock }: Props) {
  const { state, at } = message.delivery
  const stage = state === 'delivered' ? '原信触达' : state === 'accepted' ? '已接单' : state === 'replied' ? '已回复' : null
  const acrossDays = new Date(message.envelope.createdAt).toDateString() !== new Date(at).toDateString()
  return <>
    {stage && <span className="conversation-a2a-timing__stage">{stage}<RecordedTime at={at} renderClock={timeFormatter} withDate={acrossDays} /></span>}
    {state !== 'accepted' && state !== 'replied' && <span>处理时间未记录</span>}
  </>
}

export function ConversationA2ATiming(props: Props & { hideNotification?: boolean | undefined }) {
  return <div className="conversation-a2a-timing" aria-label="消息通知与处理回执">
    {!props.hideNotification && <NotificationTiming {...props} />}
    {props.hideNotification && !originalNotice(props) && <span>本封通知关联未确认</span>}
    <ProcessingTiming {...props} />
  </div>
}

export function ConversationA2ADetails(props: Props & { hostId: string; onRefresh?: () => void; refreshing?: boolean | undefined; readIssue?: string | undefined }) {
  const notice = originalNotice(props), message = props.message
  const execution = message.execution === 'default' ? '默认发送' : message.execution === 'immediate' ? '立即执行请求' : '未记录'
  return <section className="conversation-a2a-metadata" aria-label="原消息与通知记录">
    <dl>
      <dt>发送记录</dt><dd>{fullTime(message.envelope.createdAt)}<small>原消息创建时间</small></dd>
      <dt>原发送意图</dt><dd>{execution}{message.deliveryMode === 'reference' ? ' · 入箱后引用通知' : ''}</dd>
      <dt>通知模式</dt><dd>{modeLabel(notice)}</dd>
      <dt>通知准备</dt><dd>{notice?.preparedAt == null ? '未记录' : fullTime(notice.preparedAt)}</dd>
      <dt>通知结果</dt><dd>{notificationLabel(notice)}{notice?.resultRecordedAt == null ? null : <small>结果记录于 {fullTime(notice.resultRecordedAt)}</small>}</dd>
      {notice?.reason ? <><dt>结果说明</dt><dd>{notice.reason}</dd></> : null}
      <dt>处理记录</dt><dd><ProcessingTiming {...props} /></dd>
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
