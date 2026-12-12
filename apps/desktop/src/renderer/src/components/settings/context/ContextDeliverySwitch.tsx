import { Switch } from '@agentmux/client-ui/input'
import type { ContextSubscription } from '@agentmux/core'
import { api } from '../../../lib/api'
import { useSettingsSave } from '../SettingsSaveBar'
import './context-delivery.css'

export function ContextDeliverySwitch({ subscription, disabled, label, onChange, onPending }: {
  subscription: ContextSubscription
  disabled?: boolean
  label?: string
  onPending?(): void
  onChange(value: ContextSubscription): void
}) {
  const save = useSettingsSave()
  const { target, subscriptionId, receiving = true, deliveryRevision = 0 } = subscription
  const archive = !!subscription.scope?.range
  return <div className="context-delivery">
    <div>
      <strong>{save.saving ? 'Updating…' : save.error ? 'Check status' : !receiving ? 'Paused' : archive ? 'Archive reading on' : 'Receiving'}</strong>
      <Switch aria-label={label ?? (archive ? 'Read archive for ' : 'Receive messages for ') + subscriptionId} checked={receiving}
        disabled={disabled || save.saving || !!save.error} onChange={() => void save.run(async () => {
          onPending?.()
          onChange(await api.userContext.call('context.delivery', { target, subscriptionId,
            receiving: !receiving, expectedRevision: deliveryRevision }))
        })} />
    </div>
    {save.error && <p role="alert">{save.error} Refresh to check this subscription.</p>}
  </div>
}
