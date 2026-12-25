import { createContext, useContext, useEffect, useId, useRef, useState, type RefObject, type FocusEvent, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { Button, type ButtonProps } from '@agentmux/client-ui/components/Button'
import { markWindowOverlayDismissal } from '../../WindowOverlayHost'

export const SourceHintScope = createContext<{ name: string; outlet: RefObject<HTMLDivElement | null> } | null>(null)

// A keyboard focus and a pointer can be on different rows. Keep only the most recent explanation.
const owners = new WeakMap<Document, () => void>()

function useHint(label: string, detail: string) {
  const source = useContext(SourceHintScope)
  const id = useId()
  const [row, show] = useState<Element>()
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const cancel = () => clearTimeout(timer.current)
  const close = () => { cancel(); show(undefined) }
  const hide = () => { cancel(); timer.current = setTimeout(close, 120) }
  function open() {
    cancel()
    if (source?.outlet.current) show(source.outlet.current)
  }
  useEffect(() => () => cancel(), [])
  useEffect(() => {
    if (!row) return
    const document = row.ownerDocument
    owners.get(document)?.()
    owners.set(document, close)
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.isComposing) return
      markWindowOverlayDismissal(event)
      close()
    }
    document.addEventListener('keydown', escape, true)
    document.defaultView?.addEventListener('blur', close)
    return () => {
      if (owners.get(document) === close) owners.delete(document)
      document.removeEventListener('keydown', escape, true)
      document.defaultView?.removeEventListener('blur', close)
    }
  }, [row])

  function onMouseEnter(event: MouseEvent<HTMLElement>) {
    cancel()
    if (!event.buttons && !row) timer.current = setTimeout(open, 300)
  }
  function onFocus(event: FocusEvent<HTMLElement>) {
    if (event.currentTarget.matches(':focus-visible')) open()
  }
  return {
    close,
    props: { onMouseEnter, onMouseLeave: hide, onPointerDown: cancel, onFocus, onBlur: close, 'aria-describedby': row ? id : undefined },
    content: row && createPortal(<div id={id} role="tooltip" className="source-action-hint" onMouseEnter={cancel} onMouseLeave={hide}>
      <strong>{source?.name ? label + ' · ' + source.name : label}</strong>
      <span>{detail}</span>
    </div>, row)
  }
}

export function SourceAction({ detail, children, icon, ...button }: ButtonProps & { detail: string; children: string; icon?: Parameters<typeof SemanticIcon>[0]['name'] }) {
  const hint = useHint(children, detail)
  return <>
    <Button {...button} {...hint.props} onClick={event => { hint.close(); button.onClick?.(event) }}>
      {icon && <SemanticIcon name={icon} size={14} aria-hidden="true" />}<span>{children}</span>
    </Button>
    {hint.content}
  </>
}

export function SourceHint({ label, detail }: { label: string; detail: string }) {
  const hint = useHint(label, detail)
  return <>
    <span className="source-hint" tabIndex={0} {...hint.props}>{label}</span>
    {hint.content}
  </>
}
