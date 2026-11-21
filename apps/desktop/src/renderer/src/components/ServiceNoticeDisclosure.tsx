import { getModalOverlayContainer, ModalAttachmentDismissal } from '@agentmux/client-ui/components/Modal'
import { useWorkbenchDocument } from '../lib/workbench-document'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { serviceNoticeFingerprint, useServiceNotices, type ServiceNoticeItem } from '../lib/use-service-notices'
import { isImeCompositionKeyDown } from '../lib/ime-composition-keyboard-event'

const ThemeStatusInfoIcon = semanticIconComponent('status.info')
const ThemeNavigationCollapseIcon = semanticIconComponent('navigation.up')
const ThemeActionCloseIcon = semanticIconComponent('action.close')


/** A presentation/read receipt owner. It never clears, retries or reclassifies the supplied facts. */
export function ServiceNoticeDisclosure({ scope, notices, available = true, complete = true, visible = true, title, detailsTitle, persistentTitle = false, compact = false, children, actions, inlineActions, className }: {
  scope: string
  notices: readonly ServiceNoticeItem[]
  available?: boolean
  /** Subset consumers acknowledge their items; the complete owner clears resolved receipts. */
  complete?: boolean
  visible?: boolean
  title?: string
  detailsTitle?: string
  /** Keep the source recognizable after acknowledgement without reopening its details. */
  persistentTitle?: boolean
  compact?: boolean
  children: ReactNode
  actions?: ReactNode
  inlineActions?: ReactNode
  className?: string
}) {
  const document = useWorkbenchDocument()
  const window = document.defaultView!
  const inbox = useServiceNotices(scope, notices, available, complete)
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)
  const openedIdentity = useRef<string | null>(null)
  const [open, setOpen] = useState(false)
  const heading = title ?? notices[0]?.notice.notice.step ?? 'Service notice'
  const detailHeading = detailsTitle ?? (notices.length === 1 && heading === notices[0]?.notice.notice.step ? 'Details' : heading)
  const identity = JSON.stringify([scope, notices.map(item => [item.id, serviceNoticeFingerprint(item)])])
  useEffect(() => {
    if (!notices.length || !visible) {
      panel.current?.hidePopover?.(); setOpen(false)
      if (visible && open && document.activeElement === document.body && previousFocus.current?.isConnected)
        previousFocus.current.focus({ preventScroll: true })
    }
  }, [notices.length, visible, open, document])
  useEffect(() => { panel.current?.hidePopover?.(); setOpen(false) }, [scope])
  useEffect(() => {
    if (openedIdentity.current !== null && openedIdentity.current !== identity) {
      panel.current?.hidePopover?.(); setOpen(false)
    }
  }, [identity])
  function positionDetails() {
    const button = trigger.current, details = panel.current
    const surface = button?.closest<HTMLElement>('[data-workbench-region-id]') ??
      button?.closest<HTMLElement>('.agent-surface, .browser-surface, .terminal-view, .pane-group, .workspace-workbench') ?? document.documentElement
    if (!button || !details) return
    const bounds = surface.getBoundingClientRect()
    const anchor = button.getBoundingClientRect()
    const content = surface.querySelector<HTMLElement>('.agent-body, .browser-body, .terminal-view__xterm, .pane-body')
    const composer = surface.querySelector<HTMLElement>('.agent-input-stack')
    const terminal = surface.querySelector<HTMLElement>('.terminal-view__xterm')
    let top = Math.max(bounds.top + 32, content?.getBoundingClientRect().top ?? bounds.top + 32,
      anchor.bottom + 8)
    let bottom = Math.min(bounds.top + bounds.height * 0.6, composer?.getBoundingClientRect().top ?? bounds.bottom,
      (terminal?.getBoundingClientRect().bottom ?? bounds.bottom) - 32)
    let bottomAnchor: number | null = null
    // Prefer the reading area above the input. When it cannot hold even a
    // heading and readable content, use the original surface for the details
    // explicitly opened by the user; keep them scrollable and dismissible.
    if (bottom - top < 128) {
      const aboveBottom = Math.min(bounds.bottom - 8, anchor.top - 8)
      const aboveTop = Math.max(8, bounds.top + 8)
      if (aboveBottom - aboveTop >= 128) {
        bottom = aboveBottom
        top = aboveTop
        bottomAnchor = aboveBottom
      } else {
        top = aboveTop
        bottom = Math.min(document.documentElement.clientHeight || window.innerHeight, bounds.bottom) - 8
      }
    }
    const width = Math.max(0, Math.min(440, bounds.width - 16))
    // Icon-only and window-level readers stay beside their chrome control.
    details.style.left = `${compact || surface === document.documentElement
      ? Math.max(bounds.left + 8, Math.min(compact ? anchor.right - width : anchor.left, bounds.right - width - 8))
      : bounds.left + 8}px`
    details.style.top = bottomAnchor === null ? `${top}px` : 'auto'
    details.style.bottom = bottomAnchor === null ? 'auto' : `${(document.documentElement.clientHeight || window.innerHeight) - bottomAnchor}px`
    details.style.width = `${width}px`
    details.style.setProperty('--service-disclosure-available-height', `${Math.max(0, bottom - top - 8)}px`)
  }
  useEffect(() => {
    if (!open) return
    positionDetails()
    const surface = trigger.current?.closest<HTMLElement>('[data-workbench-region-id], .agent-surface, .browser-surface, .terminal-view, .pane-group, .workspace-workbench') ?? document.documentElement
    const observer = new window.ResizeObserver(positionDetails)
    observer.observe(surface)
    return () => observer.disconnect()
  }, [open, document])
  if (!notices.length) return null
  function acknowledge() { inbox.acknowledge(notices) }
  function collapse() {
    acknowledge()
    openedIdentity.current = null
    panel.current?.hidePopover?.()
    setOpen(false)
    const focus = previousFocus.current
    if (focus?.isConnected) focus.focus({ preventScroll: true })
    else trigger.current?.focus({ preventScroll: true })
  }
  function rememberFocus() { previousFocus.current = document.activeElement?.nodeType === 1 ? document.activeElement as HTMLElement : null }
  return <div className={`service-disclosure${className ? ` ${className}` : ''}`} data-unread={inbox.unread.length > 0}
    data-kind={notices.some(item => item.notice.kind === 'process-degraded') ? 'process-degraded' : 'indeterminate'}
    onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
    onKeyDown={event => {
      if (!open || event.key !== 'Escape' || isImeCompositionKeyDown(event)) return
      event.preventDefault(); event.stopPropagation(); collapse()
    }}>
    <button type="button" ref={trigger} className="service-disclosure__trigger"
      aria-label={`View service notice: ${heading}`} title={heading} aria-expanded={open} aria-controls={id}
      popoverTarget={id} popoverTargetAction="toggle"
      onPointerDown={rememberFocus} onClick={positionDetails}>
      <ThemeStatusInfoIcon size={14} aria-hidden="true" />
      {!compact && (inbox.unread.length || persistentTitle) ? <span className="service-disclosure__summary"
        role={inbox.unread.length ? 'status' : undefined} aria-live={inbox.unread.length ? 'polite' : undefined}>{heading}</span> : null}
      {notices.length > 1 ? <span className="service-disclosure__count">{notices.length}</span> : null}
    </button>
    {!compact && inbox.unread.length ? <button type="button" className="service-disclosure__close" aria-label={`Collapse service notice: ${heading}`}
      title="Collapse service notice" onPointerDown={rememberFocus} onClick={collapse}><ThemeNavigationCollapseIcon size={14} /></button> : null}
    {inlineActions ? <div className="service-disclosure__inline-actions">{inlineActions}</div> : null}
    {/* Details accompany the original workface and its existing auto-popover. */}
    <div ref={panel} id={id} popover="hint" className="service-disclosure__details" aria-label={heading}
      onToggle={event => {
        const next = event.newState === 'open'; setOpen(next)
        if (next) openedIdentity.current = identity
        else {
          if (openedIdentity.current === identity) acknowledge()
          openedIdentity.current = null
        }
      }}>
      <div className="service-disclosure__heading"><strong>{detailHeading}</strong>
        <button type="button" className="service-disclosure__close" aria-label={`Collapse service details: ${heading}`}
          title="Collapse service details" onClick={collapse}><ThemeActionCloseIcon size={14} /></button>
      </div>
      <div className="service-disclosure__content">
        {children}
      </div>
      {actions ? <div className="service-disclosure__actions">{actions}</div> : null}
    </div>
    <ModalAttachmentDismissal active={Boolean(open && panel.current && getModalOverlayContainer(panel.current))} targetRef={panel}
      onOwnerRemoved={() => panel.current?.hidePopover()}
      onEscapeKeyDown={event => { if (event.defaultPrevented) return; event.preventDefault(); collapse() }} />
  </div>
}
