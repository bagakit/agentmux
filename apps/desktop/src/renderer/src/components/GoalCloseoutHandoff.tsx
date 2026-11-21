import { Button } from '@agentmux/client-ui/components/Button'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useGoalDiscussionRecipient } from '../lib/goal-discussion-recipient'

const ForwardIcon = semanticIconComponent('navigation.forward')
const ConversationIcon = semanticIconComponent('object.conversation')
const RefreshIcon = semanticIconComponent('action.refresh')

export function GoalCloseoutHandoff({ goalId, delivery, pending, error, compact = false, tone, onHandoff, onOpen }: {
  goalId: string
  delivery: 'unconfirmed' | 'confirmed' | undefined
  pending: boolean
  error: string | undefined
  compact?: boolean
  tone?: 'you' | 'attention'
  onHandoff(): void
  onOpen(): void
}) {
  const recipient = useGoalDiscussionRecipient(goalId)
  const name = recipient.name ?? 'Mote'
  const recover = Boolean(error) || delivery === 'unconfirmed'
  const delivered = delivery === 'confirmed'
  const title = delivered ? `Handoff delivered · Open ${name} discussion`
    : `${name} will verify existing work, coordinate remaining work and finish verified results.`
  return <div className="goal-next-action goal-closeout-handoff" data-goal-closeout-handoff={delivery ?? (recover ? 'unconfirmed' : 'available')}
    data-goal-action-tone={delivered ? 'delivered' : tone} data-goal-action-error={error ? '' : undefined}>
    {delivered ? <Button type="button" onClick={onOpen} title={compact ? title : undefined} aria-label={compact ? `Open ${name} discussion` : undefined}>
        {compact ? <><ConversationIcon size={12} aria-hidden="true" /><span className="goal-next-action__label">Open {name}</span></> : `Open ${name} discussion`}
      </Button>
      : <Button type="button" disabled={pending} onClick={onHandoff}
          title={title}
          aria-label={pending ? undefined : recover ? `Check the original ${name} handoff` : `Hand off to ${name} to verify and finish`}>
          {pending ? (compact ? <span className="goal-next-action__label">Sending…</span> : 'Sending handoff…')
            : recover ? (compact ? <><RefreshIcon size={12} aria-hidden="true" /><span className="goal-next-action__label">Check {name}</span></> : 'Check handoff')
            : compact ? <><ForwardIcon size={12} aria-hidden="true" /><span className="goal-next-action__label">To {name}</span></> : `Hand off to ${name}`}
        </Button>}
    {error ? <span role="status">{error}</span>
      : compact ? null
      : delivered ? <span role="status">Handoff delivered</span>
      : !pending && !recover ? <span>Verify and finish</span> : null}
  </div>
}
