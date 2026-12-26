import { goalLanguage, goalText } from '../lib/goal-text'
import { Button } from '@agentmux/client-ui/components/Button'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { GoalCloseoutHandoff as Handoff } from '@agentmux/demand/goals'
import type { DemandRecord } from '../lib/global-demand-board'
import { requestAgentConversationFloatingOpen } from '../lib/pmo-teams-topic-floating'
import { useGoalRecipientStatus } from '../lib/use-goal-recipient-status'
import { goalDiscussionRequestKey } from '../lib/goal-discussion-request'
import { useAppStore } from '../store'
import { useGoalAgentName, useGoalDiscussionRecipient } from '../lib/goal-discussion-recipient'

const ConversationIcon = semanticIconComponent('object.conversation')
const RefreshIcon = semanticIconComponent('action.refresh')

type ActionProps = {
  pending: boolean
  error: string | undefined
  compact?: boolean
  tone?: 'you' | 'attention'
}
type Props = ActionProps & {
  goal: DemandRecord
  detail: boolean
  onHandoff(replace: boolean): void
}

export function GoalCloseoutHandoff(props: Props) {
  const { goal, onHandoff } = props
  const handoff = goal.closeoutHandoff
  const key = goalDiscussionRequestKey(goal.id, 'closeout')
  const held = useAppStore(state => state.goalDiscussionRequests[key])
  const assigned = useGoalAgentName(handoff?.agentSessionId, handoff?.hostId)
  if (handoff) {
    // A current grant wins even when a different device created it. Keep the older local reference.
    const check = () => onHandoff(!!held && handoff.operationId !== held.requestId)
    if (props.detail) return <SavedHandoff {...props} handoff={handoff} name={assigned} onHandoff={check} />
    return <HandoffAction {...props} handoff={handoff} name={assigned ?? goalText('original reviewer', '原核验人')} onHandoff={check} />
  }
  // Only a new, explicit handoff can replace an old scope. Missing delivery alone never does.
  const renew = !!held?.expectedCloseoutBasis && !!goal.closureBasis && (held.expectedCloseoutBasis !== goal.closureBasis ||
    !!goal.participations?.some(item => item.kind === 'discussion' && item.operationId === held.requestId))
  return <HandoffOffer {...props} action={renew ? 'renew' : held || props.error ? 'check' : 'send'} />
}

function HandoffOffer(props: Props & { action: 'renew' | 'check' | 'send' }) {
  const recipient = useGoalDiscussionRecipient(props.goal.id)
  const name = recipient.name ?? (recipient.kind === 'new' ? 'Mote' : goalText('goal discussion', '目标讨论'))
  return <HandoffAction {...props} name={name} onHandoff={() => props.onHandoff(props.action === 'renew')}
    description={!recipient.name && recipient.kind !== 'new' ? recipient.description : ''} />
}

function HandoffAction({ handoff, pending, error, compact, tone, onHandoff, name, description, action }:
  ActionProps & { onHandoff(): void; name: string; description?: string; handoff?: Handoff; action?: 'renew' | 'check' | 'send' }) {
  const delivery = handoff?.delivery
  const recover = action === 'check' || delivery === 'unconfirmed'
  const renew = action === 'renew'
  const delivered = handoff?.delivery === 'confirmed'
  const open = goalText(`Open ${name} discussion`, `打开与 ${name} 的讨论`)
  const label = renew ? goalText(`Start a new handoff to ${name} to verify and finish`, `发起新交接，交给 ${name} 核验并结案`)
    : recover ? goalText(`Check the original ${name} handoff`, `核对原先交给 ${name} 的请求`)
    : goalText(`Hand off to ${name} to verify and finish`, `交给 ${name} 核验并结案`)
  const title = delivered ? goalText(`Handoff delivered · ${open}`, `交接已送达 · ${open}`)
    : goalText(`${name} will verify existing work, coordinate remaining work and finish verified results.`, `${name} 会核验现有成果，协调剩余工作，通过后结束目标。`)
  return <div className="goal-next-action goal-closeout-handoff" data-goal-closeout-handoff={delivery ?? (recover ? 'unconfirmed' : 'available')}
    data-goal-action-tone={delivered ? 'delivered' : tone} data-goal-action-error={error ? '' : undefined}>
    {delivered ? <Button type="button" onClick={() => requestAgentConversationFloatingOpen(handoff.agentSessionId, handoff.hostId)} title={compact ? title : undefined} aria-label={compact ? open : undefined}>
        {compact ? <><ConversationIcon size={12} aria-hidden="true" /><span className="goal-next-action__label">{goalText('Open', '打开')} {name}</span></> : open}
      </Button>
      : <Button type="button" disabled={pending} onClick={onHandoff}
          title={title}
          aria-label={pending ? undefined : label}>
          {pending ? (compact ? <span className="goal-next-action__label">{goalText('Sending…', '正在发送…')}</span> : goalText('Sending handoff…', '正在交接…'))
            : recover ? (compact ? <><RefreshIcon size={12} aria-hidden="true" /><span className="goal-next-action__label">{goalText('Check', '核对')} {name}</span></> : goalText('Check and continue handoff', '核对并继续交接'))
            : renew ? goalText('Start a new handoff', '发起新交接') : goalText(`Hand off to ${name}`, `交给 ${name}`)}
        </Button>}
    {renew && !compact ? <span>{goalText(`The previous request is saved. ${name} will verify and finish this goal under a new authorization.`, `旧请求已保留。将重新授权 ${name} 核验成果，通过后结束目标。`)}</span>
      : error && !delivered ? <span role="status">{error}</span>
      : compact ? null
      : delivered ? <span role="status">{goalText('Handoff delivered', '交接已送达')}</span>
      : !pending && !recover ? <span>{description ? description + ' ' : ''}{goalText('Coordinate remaining work, verify results and finish the goal', '协调剩余工作，核验成果，通过后结束目标')}</span> : null}
  </div>
}

export function GoalReviewer({ handoff }: { handoff: Handoff }) {
  const name = useGoalAgentName(handoff.agentSessionId, handoff.hostId)
  return <SavedHandoff handoff={handoff} name={name} pending={false} />
}

function SavedHandoff({ handoff, name, pending, error, onHandoff }: {
  handoff: Handoff; name: string | null; pending: boolean; error?: string | undefined; onHandoff?: () => void
}) {
  const zh = goalLanguage() === 'zh'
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
      : zh ? '无需重发。可在原对话查看进展。' : 'No need to resend. Follow progress in the original conversation.'
    : pending ? zh ? '正在核对原请求和接收状态…' : 'Checking the original request and recipient…'
    : observed.status === 'retired' ? zh ? '原会话已关闭。可核对是否送达，或另选负责人检查原工作。' : 'The conversation is closed. Check delivery or choose another owner to inspect the work.'
    : error ? zh ? '未能确认交接。请查看原对话，或再次核对同一请求。' : 'Could not confirm delivery. Open the conversation or check this request again.'
    : zh ? '确认未送达才恢复原对话，请对方核验成果，通过后结束目标。'
      : 'If the request never arrived, resume the original conversation so the reviewer can verify and finish the goal.'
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
