import { Switch } from '@agentmux/client-ui/input'
import type { ContextSubscription } from '@agentmux/core'
import { deliveryStatus, GrantAction } from './GrantControls'
import { changeDelivery, type DeliveryChange } from './useDeliveryPage'
import './context-delivery.css'

export function ContextDeliverySwitch({ subscription, disabled, subject = subscription.subscriptionId, change, refresh }: {
  refresh(): void
  subscription: ContextSubscription
  disabled?: boolean
  subject?: string
  change: DeliveryChange | undefined
}) {
  const { receiving = true } = subscription
  const archive = !!subscription.scope?.range
  return <>
    <div className="context-delivery" data-receiving={receiving && !change}>
      <strong>{change === 'saving' ? 'Updating…' : change ? 'Check status' : deliveryStatus(subscription)}</strong>
      <Switch aria-label={(archive ? 'Read archive for ' : 'Receive messages for ') + subject} checked={receiving}
        disabled={disabled || !!change} onChange={() => void changeDelivery(subscription)} />
    </div>
    {change && change !== 'saving' && <div className="context-delivery-issue" role="alert">
      <p>{change.error}</p>
      <GrantAction subject={subject} onClick={refresh}>Refresh status</GrantAction>
    </div>}
  </>
}
