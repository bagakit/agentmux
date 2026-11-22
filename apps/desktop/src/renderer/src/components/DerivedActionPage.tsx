import type { ComponentProps, ComponentPropsWithoutRef, ReactNode, Ref } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { AgentAvatar } from './AgentAvatar'

const ForwardIcon = semanticIconComponent('navigation.forward')
const CancelIcon = semanticIconComponent('action.cancel')

export function DerivedActionOrigin({ label, executorId, providerId, destination }: Pick<ComponentProps<typeof AgentAvatar>, 'label' | 'executorId' | 'providerId'> & { destination?: ReactNode }) {
  return <div className="session-takeover__origin">
    {destination === undefined ? <span className="session-takeover__from">From</span> : null}
    <AgentAvatar executorId={executorId} providerId={providerId} label={label} size={22} />
    <span title={label}>{label}</span>
    {destination !== undefined ? <><ForwardIcon size={14} aria-hidden="true" /><span className="session-takeover__destination">{destination}</span></> : null}
  </div>
}

/** Derived actions share a local workface. Each workflow owns its form, submissions and receipts. */
export function DerivedActionPage({ surfaceRef, active, closing = false, className = '', origin, heading, artwork, closeLabel, onClose, children, ...section }: ComponentPropsWithoutRef<'section'> & {
  surfaceRef: Ref<HTMLElement>; active: boolean; closing?: boolean; origin?: ReactNode; heading: ReactNode; artwork?: ReactNode
  closeLabel: string; onClose(): void
}) {
  return <section {...section} ref={surfaceRef} className={`session-takeover ${className}`.trim()} data-derived-page=""
    hidden={!active} inert={!active || closing} data-motion-active={active} data-state={closing ? 'closing' : 'open'}
    onKeyDown={event => {
      if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); event.stopPropagation(); onClose() }
    }}>
    <div className="session-takeover__content">
      {origin}
      <header className="session-takeover__heading">
        <div className="session-takeover__heading-copy">{heading}</div>
        {artwork}
        <IconButton type="button" className="session-takeover__cancel" data-takeover-close aria-label={closeLabel}
          title={`${closeLabel} · Esc`} onClick={onClose}><CancelIcon size={16} /></IconButton>
      </header>
      {children}
    </div>
  </section>
}
