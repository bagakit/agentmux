import { MessageDeliveryDisclosure, MessageDeliveryFailure, type MessageDeliveryFailureProps } from '@agentmux/client-ui/components/MessageDeliveryFailure'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { presentMessageDeliveryFailure } from '@agentmux/client-ui/message-delivery-presentation'

export function MobileDeliveryDetails({ body, submittingLabel, checkLabel, actionKey, ...diagnostic }: Omit<MessageDeliveryFailureProps, 'compact' | 'embedded'> & {
  body: string
  checkLabel?: string | undefined
  actionKey?: string
  submittingLabel?: string | undefined
}) {
  const outcome = submittingLabel ? null : presentMessageDeliveryFailure(diagnostic)
  const kind = outcome?.kind
  const icon = kind === 'saved-waiting' ? 'status.queued'
    : kind === 'stopped' || kind === 'launch-carried' ? 'status.info'
    : kind === 'native-admitted' || kind === 'admitted' || kind === 'terminal-confirmed' ? 'action.confirm'
    : kind === 'unknown' ? 'status.unknown' : 'status.warning'
  return <MessageDeliveryDisclosure className="mobile-delivery-details" contentClassName="mobile-delivery-details__content"
    kind={kind ?? 'submitting'} summary={<>
      <span className="mobile-delivery-details__body">{body}</span>
      <span className="mobile-delivery-details__state">
        {outcome ? <><SemanticIcon name={icon} size={14} aria-hidden="true" />{kind === 'unknown' && checkLabel ? checkLabel : outcome.title}</> : submittingLabel}
        <SemanticIcon className="mobile-delivery-details__caret" name="navigation.disclosure" size={12} aria-hidden="true" />
      </span>
    </>}>
    {outcome ? <MessageDeliveryFailure key={actionKey} {...diagnostic} embedded /> : diagnostic.originalRecord}
  </MessageDeliveryDisclosure>
}
