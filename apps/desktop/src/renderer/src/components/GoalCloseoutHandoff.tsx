import { Button } from '@agentmux/client-ui/components/Button'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { GoalCloseoutHandoff as Handoff } from '@agentmux/demand/goals'
import { requestAgentConversationFloatingOpen } from '../lib/pmo-teams-topic-floating'
import { useGoalRecipientStatus } from '../lib/use-goal-recipient-status'
import { goalDiscussionRequestKey } from '../lib/goal-discussion-request'
import { useAppStore } from '../store'
import { useGoalAgentName, useGoalDiscussionRecipient } from '../lib/goal-discussion-recipient'

const ConversationIcon = semanticIconComponent('object.conversation')
const RefreshIcon = semanticIconComponent('action.refresh')

type Props = {
  goalId: string
  handoff: Handoff | undefined
  detail: boolean
  pending: boolean
  error: string | undefined
  compact?: boolean
  tone?: 'you' | 'attention'
  onHandoff(): void
  onOpen(): void
}

export function GoalCloseoutHandoff(props: Props) {
  const { goalId, handoff, pending, error, compact = false, tone, onHandoff, onOpen } = props
  const delivery = handoff?.delivery
  const retained = useAppStore(state => state.goalDiscussionRequests[goalDiscussionRequestKey(goalId, 'closeout')] !== undefined)
  const assigned = useGoalAgentName(handoff?.agentSessionId, handoff?.hostId)
  const recipient = useGoalDiscussionRecipient(goalId)
  const name = handoff ? assigned ?? handoff.agentSessionId : recipient.name ?? (recipient.kind === 'new' ? 'Mote' : 'goal discussion')
  if (props.detail && handoff) return <SavedHandoff {...props} handoff={handoff} name={assigned} />
  const recover = retained || Boolean(error) || delivery === 'unconfirmed'
  const delivered = delivery === 'confirmed'
  const open = handoff || recipient.name || recipient.kind === 'new' ? `Open ${name} discussion` : 'Open original discussion'
  const title = delivered ? `Handoff delivered · ${open}`
    : `${name} will verify existing work, coordinate remaining work and finish verified results.`
  return <div className="goal-next-action goal-closeout-handoff" data-goal-closeout-handoff={delivery ?? (recover ? 'unconfirmed' : 'available')}
    data-goal-action-tone={delivered ? 'delivered' : tone} data-goal-action-error={error ? '' : undefined}>
    {delivered ? <Button type="button" onClick={handoff ? () => requestAgentConversationFloatingOpen(handoff.agentSessionId, handoff.hostId) : onOpen} title={compact ? title : undefined} aria-label={compact ? open : undefined}>
        {compact ? <><ConversationIcon size={12} aria-hidden="true" /><span className="goal-next-action__label">Open {name}</span></> : open}
      </Button>
      : <Button type="button" disabled={pending} onClick={onHandoff}
          title={title}
          aria-label={pending ? undefined : recover ? `Check the original ${name} handoff` : `Hand off to ${name} to verify and finish`}>
          {pending ? (compact ? <span className="goal-next-action__label">Sending…</span> : 'Sending handoff…')
            : recover ? (compact ? <><RefreshIcon size={12} aria-hidden="true" /><span className="goal-next-action__label">Check {name}</span></> : 'Check and continue handoff')
            : `Hand off to ${name}`}
        </Button>}
    {error && !delivered ? <span role="status">{error}</span>
      : compact ? null
      : delivered ? <span role="status">Handoff delivered</span>
      : !pending && !recover ? <span>{!recipient.name && recipient.kind !== 'new' ? recipient.description + ' ' : ''}Coordinate remaining work, verify results and finish the goal</span> : null}
  </div>
}

export function GoalReviewer({ handoff }: { handoff: Handoff }) {
  const name = useGoalAgentName(handoff.agentSessionId, handoff.hostId)
  return <SavedHandoff handoff={handoff} name={name} pending={false} />
}

function SavedHandoff({ handoff, name, pending, error, onHandoff }: {
  handoff: Handoff; name: string | null; pending: boolean; error?: string | undefined; onHandoff?: () => void
}) {
  const zh = navigator.language.startsWith('zh')
  const observed = useGoalRecipientStatus(handoff, pending)
  const delivered = handoff.delivery === 'confirmed'
  const stopped = ['exited', 'interrupted', 'retired'].includes(observed.status)
  const status = zh
    ? { checking: '正在查询', unknown: '状态待核实', busy: '忙碌中', blocked: '遇到阻碍', online: '在线', waiting: '等待输入', exited: '已退出', interrupted: '已中断', offline: '连接已断开', retired: '会话已关闭', starting: '启动中' }
    : { checking: 'Checking', unknown: 'Status unknown', busy: 'Busy', blocked: 'Blocked', online: 'Online', waiting: 'Waiting for input', exited: 'Exited', interrupted: 'Interrupted', offline: 'Disconnected', retired: 'Session closed', starting: 'Starting' }
  const guidance = !onHandoff
    ? delivered ? zh ? '原核验请求已送达。' : 'Original request delivered.' : zh ? '原核验请求的送达情况尚未确认。' : 'Delivery of the original request is unconfirmed.'
    : delivered
    ? stopped ? zh ? '已送达，但会话已停止。打开原对话查看进展或选择其他负责人。' : 'Delivered, but the session stopped. Check the conversation or choose another owner.'
      : zh ? '已送达，无需重发。可以查看原对话了解进展。' : 'Delivered. Check the conversation for progress. No need to resend.'
    : pending ? zh ? '正在核对原请求和接收状态…' : 'Checking the original request and recipient…'
    : observed.status === 'retired' ? zh ? '原会话已关闭。可核对是否送达，或另选负责人检查原工作。' : 'The conversation is closed. Check delivery or choose another owner to inspect the work.'
    : error ? zh ? '未能确认交接。请查看原对话，或再次核对同一请求。' : 'Could not confirm delivery. Open the conversation or check this request again.'
    : zh ? '先核对送达情况。仅在确认未送达时续接原会话，交由对方核验并在通过后结束目标。'
      : 'Checks delivery first. If unsent, resumes the original conversation so the reviewer can verify the work and close the goal.'
  const open = () => requestAgentConversationFloatingOpen(handoff.agentSessionId, handoff.hostId)
  return <div className="goal-handoff" data-goal-closeout-handoff={handoff.delivery} data-recipient-state={observed.status}>
    <div className="goal-outcome__person">
      <span>{zh ? '核验人' : 'Reviewer'}</span><strong title={handoff.agentSessionId}>{name ?? (zh ? '原核验会话' : 'Original reviewer')}</strong><span>{status[observed.status]}</span>
    </div>
    <div className="goal-handoff__next">
      <p role="status">{guidance}</p>
      <div className="goals-inline-actions">
        {!delivered && onHandoff && <Button type="button" variant="primary" disabled={pending} onClick={onHandoff}>
          {pending ? zh ? '正在核对…' : 'Checking…' : observed.status === 'retired' ? zh ? '核对送达情况' : 'Check delivery' : zh ? '核对并继续交接' : 'Check and continue handoff'}
        </Button>}
        <Button type="button" onClick={open}>{zh ? '打开原对话' : 'Open conversation'}</Button>
      </div>
    </div>
    {(observed.issue || error && !delivered) && <details>
      <summary>{zh ? '查看核对详情' : 'Check details'}</summary>
      <p>{!delivered && error}</p><p>{observed.issue}</p>
      <Button type="button" onClick={observed.refresh}>{zh ? '刷新状态' : 'Refresh recipient status'}</Button>
    </details>}
  </div>
}
