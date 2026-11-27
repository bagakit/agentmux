import type { ComponentProps, ComponentPropsWithoutRef, ReactNode, Ref } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { isImeOwnedKeyboardEvent } from '@agentmux/client-ui/ime-keyboard-event'
import { AgentAvatar } from './AgentAvatar'

import { resolveBrandHero } from '../lib/brand-hero'
import { useAppStore } from '../store'

const ForwardIcon = semanticIconComponent('navigation.forward')
const CancelIcon = semanticIconComponent('action.cancel')

/** Quiet the covered siblings in their own document and restore their previous state on exit. */
export function isolateDerivedBackground(node: HTMLElement) {
  const siblings = Array.from(node.parentElement?.children ?? []).filter((item): item is HTMLElement =>
    item !== node && 'inert' in item && !item.classList.contains('focus-workspace-stage'))
  const changed = siblings.filter(item => !item.inert)
  changed.forEach(item => { item.inert = true })
  return () => changed.forEach(item => { item.inert = false })
}

export function restoreDerivedFocus(node: HTMLElement, target: HTMLElement | null | undefined) {
  const doc = node.ownerDocument
  if (target?.isConnected && target.ownerDocument === doc && !target.closest('[hidden], [inert], [aria-hidden="true"]') &&
    !target.matches(':disabled, [aria-disabled="true"]') && (doc.activeElement === doc.body || node.contains(doc.activeElement))) {
    target.focus({ preventScroll: true })
  }
}

export function originalDerivedRegionTrigger(node: HTMLElement, sessionId: string | undefined, regionId: string | undefined) {
  if (!sessionId || !regionId) return null
  const header = [...node.ownerDocument.querySelectorAll<HTMLElement>('.agent-region-header')].find(item =>
    item.dataset.agentSessionId === sessionId && item.dataset.ownerRegionId === regionId && !item.closest('[hidden], [inert], [aria-hidden="true"]'))
  return header?.querySelector<HTMLElement>('.agent-region-header__more') ?? null
}

export function DerivedActionOrigin({ label, executorId, providerId, destination }: Pick<ComponentProps<typeof AgentAvatar>, 'label' | 'executorId' | 'providerId'> & { destination?: ReactNode }) {
  return <div className="session-takeover__origin">
    {destination === undefined ? <span className="session-takeover__from">From</span> : null}
    <AgentAvatar executorId={executorId} providerId={providerId} label={label} size={22} />
    <span title={label}>{label}</span>
    {destination !== undefined ? <><ForwardIcon size={14} aria-hidden="true" /><span className="session-takeover__destination">{destination}</span></> : null}
  </div>
}

function DerivedBanner() {
  const realm = useAppStore(state => state.config ? state.config.appearance?.appIcon : null)
  return <img className="session-takeover__banner" src={resolveBrandHero('derived', realm).art} alt="" />
}

/** Derived actions share a local workface. Each workflow owns its form, submissions and receipts. */
export function DerivedActionPage({ surfaceRef, active, closing = false, className = '', origin, heading, artwork = <DerivedBanner />, closeLabel, onClose, children, ...section }: ComponentPropsWithoutRef<'section'> & {
  surfaceRef: Ref<HTMLElement>; active: boolean; closing?: boolean; origin?: ReactNode; heading: ReactNode; artwork?: ReactNode
  closeLabel: string; onClose(): void
}) {
  return <section {...section} ref={surfaceRef} className={`session-takeover ${className}`.trim()} data-derived-page=""
    hidden={!active} inert={!active || closing} data-motion-active={active} data-state={closing ? 'closing' : 'open'}
    onKeyDown={event => {
      if (event.key === 'Escape' && !event.defaultPrevented && !isImeOwnedKeyboardEvent(event)) {
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }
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
