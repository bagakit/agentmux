import * as ContextMenu from '@radix-ui/react-context-menu'
import { useRef, useState, type ReactNode } from 'react'
import type { AgentMuxFocusContextReference } from '@agentmux/core/focus-control'
import { FocusGroupDiscussion } from './FocusGroupDiscussion'
import { DocumentOverlayPortal } from './WindowOverlayHost'
import '../styles/focus-project-menu.css'

export function FocusSelectionMenu({ selection, open, onOpenChange, onRestoreFocus, children }: {
  selection: ReadonlyMap<string, AgentMuxFocusContextReference>; open: boolean; onOpenChange(open: boolean): void
  onRestoreFocus?: (() => void) | undefined; children: ReactNode
}) {
  const origin = useRef<HTMLElement>(null)
  const escape = useRef(false)
  const [references, setReferences] = useState<readonly AgentMuxFocusContextReference[]>()
  const [container, setContainer] = useState<HTMLDivElement | null>(null)
  return <><ContextMenu.Root modal={false} open={open} onOpenChange={next => {
    if (next) {
      escape.current = false
      setReferences([...selection.keys()].sort().map(key => selection.get(key)!))
    }
    onOpenChange(next)
  }}>
    <ContextMenu.Trigger ref={origin} asChild onKeyDown={event => {
      if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return
      event.preventDefault()
      const rect = event.currentTarget.getBoundingClientRect()
      const view = event.currentTarget.ownerDocument.defaultView
      if (view) event.currentTarget.dispatchEvent(new view.MouseEvent('contextmenu', {
        bubbles: true, cancelable: true, button: 2, clientX: rect.left, clientY: rect.bottom
      }))
    }}>{children}</ContextMenu.Trigger>
    {open ? <DocumentOverlayPortal component={ContextMenu.Portal}>
      <ContextMenu.Content role="dialog" aria-label={`Derive from ${references?.length ?? selection.size} selected Agents`}
        className="tab-context-menu focus-derive-menu" data-focus-has-derive="" collisionPadding={8}
        onKeyDownCapture={event => { if (event.key === 'Tab') event.stopPropagation() }}
        onEscapeKeyDown={() => { escape.current = true }}
        onCloseAutoFocus={event => {
          event.preventDefault()
          if (escape.current && origin.current?.isConnected) {
            onRestoreFocus?.()
            origin.current.focus({ preventScroll: true })
          }
          escape.current = false
        }}>
        <div ref={setContainer} />
      </ContextMenu.Content>
    </DocumentOverlayPortal> : null}
  </ContextMenu.Root>{references ? <FocusGroupDiscussion references={references} active={open}
    origin={{ trigger: origin.current, dismiss: () => onOpenChange(false) }} container={open ? container : null} /> : null}</>
}
