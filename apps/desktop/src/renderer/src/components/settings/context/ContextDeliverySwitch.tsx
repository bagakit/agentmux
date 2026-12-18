import { Switch } from '@agentmux/client-ui/input'
import type { ContextSubscription } from '@agentmux/core'
import { changeDelivery, type DeliveryChange } from './useDeliveryPage'
import './context-delivery.css'

export function ContextDeliverySwitch({ subscription, disabled, label, change }: {
  subscription: ContextSubscription
  disabled?: boolean
  label?: string
  change: DeliveryChange | undefined
}) {
  const { subscriptionId, receiving = true } = subscription
  const archive = !!subscription.scope?.range
  return <div className="context-delivery">
    <div>
      <strong>{change === 'saving' ? 'Updating…' : change ? 'Check status' : !receiving ? 'Paused' : archive ? 'Archive reading on' : 'Receiving'}</strong>
      <Switch aria-label={label ?? (archive ? 'Read archive for ' : 'Receive messages for ') + subscriptionId} checked={receiving}
        disabled={disabled || !!change} onChange={() => void changeDelivery(subscription)} />
    </div>
    {change && change !== 'saving' && <p role="alert">{change.error} Refresh to check this subscription.</p>}
  </div>
}
