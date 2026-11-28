import { useLayoutEffect, useState, type ComponentProps, type RefObject } from 'react'
import { autoUpdate, computePosition, flip, offset, shift, size } from '@floating-ui/dom'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { DocumentOverlayPortal } from './WindowOverlayHost'
import '../styles/mote-navigation-popover.css'

/** The non-modal overlay keeps the close control reachable even in a short window. */
export function MoteNavigationPopover({ anchor, open, handoffFocus, className, ...props }: ComponentProps<typeof Dialog.Content> & {
  anchor: RefObject<HTMLButtonElement | null>
  open: boolean
  handoffFocus: RefObject<boolean>
}) {
  const [panel, setPanel] = useState<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    const trigger = anchor.current
    if (!open || !trigger || !panel) return
    let mounted = true
    const place = async () => {
      const position = await computePosition(trigger, panel, { strategy: 'fixed', placement: 'bottom-end', middleware: [
        offset(5), flip({ padding: 10 }), shift({ padding: 10 }), size({ padding: 10, apply: ({ availableHeight, availableWidth }) => {
          if (!mounted) return
          panel.style.maxHeight = `${Math.max(0, availableHeight)}px`
          panel.style.maxWidth = `${Math.max(0, availableWidth)}px`
        } })
      ] })
      if (!mounted) return
      const first = !panel.hasAttribute('data-positioned')
      panel.style.left = `${position.x}px`
      panel.style.top = `${position.y}px`
      panel.setAttribute('data-positioned', '')
      const { activeElement, body } = panel.ownerDocument
      if (first && (activeElement === trigger || activeElement === body)) panel.focus({ preventScroll: true })
    }
    const release = autoUpdate(trigger, panel, () => { void place() })
    return () => { mounted = false; release() }
  }, [anchor, open, panel])
  return <DocumentOverlayPortal component={Dialog.Portal}>
    <Dialog.Content {...props} ref={setPanel} className={`mote-navigation-popover ${className ?? ''}`} aria-describedby={undefined} tabIndex={-1}
      onOpenAutoFocus={event => event.preventDefault()}
      onCloseAutoFocus={event => { if (handoffFocus.current) event.preventDefault() }} />
  </DocumentOverlayPortal>
}
