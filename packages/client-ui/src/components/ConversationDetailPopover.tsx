import { autoPlacement, autoUpdate, computePosition, detectOverflow, flip, getOverflowAncestors, hide, offset, shift, size, type Placement } from '@floating-ui/dom'
import { Root as DismissableLayer } from '@radix-ui/react-dismissable-layer'
import { createContext, useContext, useLayoutEffect, useRef, type ReactNode } from 'react'
import { isImeOwnedKeyboardEvent } from '../lib/ime-keyboard-event.js'
import { SemanticIcon } from '../theme/icons.js'

const ReadingPaneAnchor = createContext<HTMLElement | null>(null)

/** The native top layer escapes clipping while the inspector stays attached to its message. */
export function ConversationDetailPopover({ anchor, avoidOverlapWith, attachToOwner, title, heading, id, onClose, initialFocus, children }: {
  anchor: HTMLElement; title: string; heading?: ReactNode; id: string; onClose(): void; children: ReactNode
  avoidOverlapWith?: HTMLElement | null
  attachToOwner?: boolean
  initialFocus?(surface: HTMLElement): HTMLElement | null
}) {
  const paneAnchor = useContext(ReadingPaneAnchor)
  const panel = useRef<HTMLDivElement>(null)
  const dismiss = useRef(onClose); dismiss.current = onClose
  const focusTarget = useRef(initialFocus); focusTarget.current = initialFocus
  useLayoutEffect(() => {
    const surface = panel.current!
    surface.showPopover?.()
    let active = true, revision = 0
    let placement: Placement = 'top-end', lastAnchor = ''
    let placed = false
    // Child inspectors still belong to the reading pane. A parent's inner scroll area
    // clips the reference for hide(), but must not limit the size of a new top layer.
    const collision = { padding: 8, altBoundary: true, ...(paneAnchor ? {
      boundary: getOverflowAncestors(paneAnchor).filter((node): node is Element => 'nodeType' in node && node.nodeType === 1),
    } : {}) }
    const owner = attachToOwner ? avoidOverlapWith : null
    const reference = owner ?? anchor
    const place = async () => {
      const version = ++revision
      const gap = 5
      const rect = anchor.getBoundingClientRect()
      const avoid = avoidOverlapWith?.getBoundingClientRect()
      const view = anchor.ownerDocument.defaultView
      // The hit area can straddle the bubble edge while the receipt is visibly beside it.
      const centerX = (rect.left + rect.right) / 2
      const beside = avoid && (centerX < avoid.left ? 'left' : centerX > avoid.right ? 'right' : undefined)
      const topGap = avoid ? Math.max(0, rect.top - avoid.top) : 0
      const bottomGap = avoid ? Math.max(0, avoid.bottom - rect.bottom) : 0
      const vertical: Placement[] = topGap <= bottomGap ? ['top-end', 'bottom-end'] : ['bottom-end', 'top-end']
      const preferences: Placement[] = owner ? ['right-start', 'bottom-start', 'top-start'] : beside ? [beside, ...vertical] : vertical
      const geometry = [rect.top, rect.bottom, rect.left, rect.right, avoid?.top, avoid?.bottom, avoid?.right, beside, view?.innerHeight, view?.innerWidth].join('/')
      const moved = geometry !== lastAnchor
      // Long originals scroll on the chosen side. A moved anchor can choose its side again.
      const result = await computePosition(reference, surface, { placement: avoid && moved ? preferences[0]! : placement, strategy: 'fixed',
        middleware: [avoid && !owner ? { name: 'offset', async fn(state) {
          if (state.placement === 'left' || state.placement === 'right') return offset(gap).fn(state)
          const overflow = await detectOverflow(state, { ...collision, elementContext: 'reference', altBoundary: false })
          const space = Math.max(-overflow.top - topGap, -overflow.bottom - bottomGap)
          const clearance = space >= state.rects.floating.height + gap ? (state.placement.startsWith('top') ? topGap : bottomGap) : 0
          return offset(gap + clearance).fn(state)
        } } : offset(gap),
          moved && (avoid ? flip({ ...collision, crossAxis: false, fallbackPlacements: preferences.slice(1) })
            : autoPlacement({ ...collision, alignment: 'end', allowedPlacements: vertical })),
          shift(collision),
          size({ ...collision, apply({ availableHeight, availableWidth }) {
            if (active && version === revision) {
              surface.style.setProperty('--detail-available-height', Math.max(0, availableHeight) + 'px')
              surface.style.setProperty('--detail-available-width', Math.max(0, availableWidth) + 'px')
            }
          } }), hide()] })
      if (!active || version !== revision) return
      if (rect.width && rect.height && result.middlewareData.hide?.referenceHidden) { dismiss.current(); return }
      lastAnchor = geometry; placement = result.placement
      Object.assign(surface.style, { left: result.x + 'px', top: result.y + 'px', visibility: 'visible' })
      if (!placed && anchor === anchor.ownerDocument.activeElement && anchor.matches(':focus-visible')) {
        const target = focusTarget.current?.(surface) ?? surface
        target.focus({ preventScroll: true })
      }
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
    const stop = autoUpdate(reference, surface, () => { void place() })
    return () => {
      active = false; stop(); observer.disconnect()
      if (surface.isConnected) surface.hidePopover?.()
    }
  }, [anchor, avoidOverlapWith, attachToOwner, paneAnchor])
  function closeWithFocus() { onClose(); anchor.focus({ preventScroll: true }) }
  return <DismissableLayer asChild onEscapeKeyDown={event => { event.preventDefault(); if (!isImeOwnedKeyboardEvent(event)) closeWithFocus() }}
    onInteractOutside={event => {
      // Contributed commands can enter this panel through a React portal.
      const target = event.target as Node
      if (anchor.contains(target) || panel.current?.contains(target)) event.preventDefault()
    }} onDismiss={onClose}>
    <div ref={panel} id={id} popover="manual" role="dialog" aria-label={title} tabIndex={-1} className="conversation-detail-popover">
      <header className="conversation-detail-popover__head"><strong>{heading ?? title}</strong>
        <button type="button" className="conversation-input-details__toggle" aria-label={'关闭' + title} onClick={closeWithFocus}><SemanticIcon name="action.close" size={13} aria-hidden="true" /></button>
      </header>
      <div className="conversation-detail-popover__content"><ReadingPaneAnchor.Provider value={paneAnchor ?? anchor}>{children}</ReadingPaneAnchor.Provider></div>
    </div>
  </DismissableLayer>
}
