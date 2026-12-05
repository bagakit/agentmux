import { Switch } from '@agentmux/client-ui/input'
import type { ContextSubscription } from '@agentmux/core'
import { api } from '../../../lib/api'
import { useSettingsSave } from '../SettingsSaveBar'
import './context-delivery.css'

export function ContextDeliverySwitch({ subscription, disabled, label, onChange }: {
  subscription: ContextSubscription
  disabled?: boolean
  label?: string
  onChange(value: ContextSubscription): void
}) {
  const save = useSettingsSave()
  const { target, subscriptionId, receiving = true, deliveryRevision = 0 } = subscription
  return <div className="context-delivery">
    <div>
      <strong>{save.saving ? 'Updating…' : save.error ? 'Check status' : receiving ? 'Receiving' : 'Paused'}</strong>
      <Switch aria-label={label ?? 'Receive messages for ' + subscriptionId} checked={receiving}
        disabled={disabled || save.saving} onChange={() => void save.run(async () => {
          onChange(await api.userContext.call('context.delivery', { target, subscriptionId,
            receiving: !receiving, expectedRevision: deliveryRevision }))
        })} />
    </div>
    {save.error && <p role="alert">{save.error} Refresh to check this subscription.</p>}
  </div>
}
