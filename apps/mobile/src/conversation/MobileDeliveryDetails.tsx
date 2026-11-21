import { useState } from 'react'
import { MessageDeliveryFailure, type MessageDeliveryFailureProps } from '@agentmux/client-ui/components/MessageDeliveryFailure'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { presentMessageDeliveryFailure } from '@agentmux/client-ui/message-delivery-presentation'

export function MobileDeliveryDetails({ body, ...diagnostic }: Omit<MessageDeliveryFailureProps, 'compact' | 'embedded'> & {
  body: string
}) {
  const [open, setOpen] = useState(false)
  const outcome = presentMessageDeliveryFailure(diagnostic)
  const icon = outcome.kind === 'saved-waiting' ? 'status.queued'
    : outcome.kind === 'stopped' || outcome.kind === 'launch-carried' ? 'status.info'
    : outcome.kind === 'admitted' || outcome.kind === 'terminal-confirmed' ? 'action.confirm'
    : outcome.kind === 'unknown' ? 'status.unknown' : 'status.warning'
  return <details className="mobile-delivery-details" data-kind={outcome.kind} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>
      <span className="mobile-delivery-details__body">{body}</span>
      <span className="mobile-delivery-details__state"><SemanticIcon name={icon} size={14} aria-hidden="true" />{outcome.title}
        <SemanticIcon className="mobile-delivery-details__caret" name="navigation.disclosure" size={12} aria-hidden="true" />
      </span>
    </summary>
    {open ? <div className="mobile-delivery-details__content">
      <MessageDeliveryFailure {...diagnostic} embedded />
    </div> : null}
  </details>
}
