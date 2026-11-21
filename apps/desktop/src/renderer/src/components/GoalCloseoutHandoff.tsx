import { Button } from '@agentmux/client-ui/components/Button'
import { useGoalDiscussionRecipient } from '../lib/goal-discussion-recipient'

export function GoalCloseoutHandoff({ goalId, delivery, pending, error, onHandoff, onOpen }: {
  goalId: string
  delivery: 'unconfirmed' | 'confirmed' | undefined
  pending: boolean
  error: string | undefined
  onHandoff(): void
  onOpen(): void
}) {
  const recipient = useGoalDiscussionRecipient(goalId)
  const name = recipient.name ?? 'Mote'
  const recover = Boolean(error) || delivery === 'unconfirmed'
  return <div className="goal-closeout-handoff" data-goal-closeout-handoff={delivery ?? (recover ? 'unconfirmed' : 'available')}>
    {delivery === 'confirmed' ? <Button type="button" onClick={onOpen}>Open {name} discussion</Button>
      : <Button type="button" variant="primary" disabled={pending} onClick={onHandoff}
          title={`${name} will verify existing work, coordinate remaining work and finish verified results.`}
          aria-label={pending ? undefined : recover ? 'Check the original Mote handoff' : `Hand off to ${name} to verify and finish`}>
          {pending ? 'Sending handoff…' : recover ? 'Check handoff' : `Hand off to ${name}`}
        </Button>}
    {delivery === 'confirmed' ? <span role="status">Handoff delivered</span> : error ? <span role="status">{error}</span>
      : !pending && !recover ? <span>Verify and finish</span> : null}
  </div>
}
