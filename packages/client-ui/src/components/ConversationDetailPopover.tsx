import { autoUpdate, computePosition, flip, hide, offset, shift, size, type Placement } from '@floating-ui/dom'
import { Root as DismissableLayer } from '@radix-ui/react-dismissable-layer'
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { isImeOwnedKeyboardEvent } from '../lib/ime-keyboard-event.js'
import { SemanticIcon } from '../theme/icons.js'

/** Mounted only for an open inspector. Its DOM stays with the exact message while the native top layer escapes clipping. */
export function ConversationDetailPopover({ anchor, title, id, onClose, children }: {
  anchor: HTMLButtonElement; title: string; id: string; onClose(): void; children: ReactNode
}) {
  const panel = useRef<HTMLDivElement>(null)
  const dismiss = useRef(onClose); dismiss.current = onClose
  useLayoutEffect(() => {
    const surface = panel.current!
    surface.showPopover?.()
    let active = true, revision = 0
    let placement: Placement = 'top-end', lastAnchor = ''
    let placed = false
    const place = async () => {
      const version = ++revision
      const rect = anchor.getBoundingClientRect()
      const view = anchor.ownerDocument.defaultView
      const geometry = [rect.top, rect.bottom, view?.innerHeight, view?.innerWidth].join('/')
      // Long originals scroll on the chosen side. A moved anchor can choose its side again.
      const result = await computePosition(anchor, surface, { placement, strategy: 'fixed',
        middleware: [offset(5), ...(geometry !== lastAnchor ? [flip({ padding: 8 })] : []), shift({ padding: 8 }),
          size({ padding: 8, apply({ availableHeight, availableWidth }) {
            if (active && version === revision) {
              surface.style.setProperty('--detail-available-height', Math.max(0, availableHeight) + 'px')
              surface.style.setProperty('--detail-available-width', Math.max(0, availableWidth) + 'px')
            }
          } }), hide()] })
      if (!active || version !== revision) return
      if (rect.width && rect.height && result.middlewareData.hide?.referenceHidden) { dismiss.current(); return }
      lastAnchor = geometry; placement = result.placement
      Object.assign(surface.style, { left: result.x + 'px', top: result.y + 'px', visibility: 'visible' })
      if (!placed && anchor === anchor.ownerDocument.activeElement && anchor.matches(':focus-visible')) surface.focus({ preventScroll: true })
      placed = true
    }
    // A kept-mounted Tab or Region can become inert without moving the button.
    const inspectOwner = () => {
      if (!anchor.isConnected || anchor.closest('[hidden], [inert], [aria-hidden="true"]') ||
          anchor.checkVisibility?.({ visibilityProperty: true }) === false) dismiss.current()
    }
    const observer = new MutationObserver(records => {
      if (!anchor.isConnected || records.some(record => record.type === 'attributes')) inspectOwner()
    })
    for (let node: Element | null = anchor; node; node = node.parentElement) {
      observer.observe(node, { attributes: true, attributeFilter: ['hidden', 'inert', 'aria-hidden', 'style', 'class'], childList: true })
    }
    const stop = autoUpdate(anchor, surface, () => { void place() })
    return () => { active = false; stop(); observer.disconnect() }
  }, [anchor])
  function closeWithFocus() { onClose(); anchor.focus({ preventScroll: true }) }
  return <DismissableLayer asChild onEscapeKeyDown={event => { event.preventDefault(); if (!isImeOwnedKeyboardEvent(event)) closeWithFocus() }}
    onInteractOutside={event => { if (anchor.contains(event.target as Node)) event.preventDefault() }} onDismiss={onClose}>
    <div ref={panel} id={id} popover="manual" role="dialog" aria-label={title} tabIndex={-1} className="conversation-detail-popover">
      <header className="conversation-detail-popover__head"><strong>{title}</strong>
        <button type="button" className="conversation-input-details__toggle" aria-label={'关闭' + title} onClick={closeWithFocus}><SemanticIcon name="action.close" size={13} aria-hidden="true" /></button>
      </header>
      <div className="conversation-detail-popover__content">{children}</div>
    </div>
  </DismissableLayer>
}
