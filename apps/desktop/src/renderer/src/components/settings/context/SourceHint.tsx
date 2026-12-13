import { createContext, useContext, useEffect, useId, useRef, useState, type FocusEvent, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'
import { Button, type ButtonProps } from '@agentmux/client-ui/components/Button'
import { markWindowOverlayDismissal } from '../../WindowOverlayHost'

export const SourceHintScope = createContext('')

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
  function open(trigger: Element) {
    cancel()
    // Append after the last action so help cannot cover a fact or move a button under the pointer.
    const group = trigger.closest('[data-personal-source]')?.querySelector('fieldset > .context-actions')
      ?? trigger.closest('.context-line')
    if (!group) return
    show(group)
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
    const trigger = event.currentTarget
    if (!event.buttons && !row) timer.current = setTimeout(() => open(trigger), 300)
  }
  function onFocus(event: FocusEvent<HTMLElement>) {
    if (event.currentTarget.matches(':focus-visible')) open(event.currentTarget)
  }
  return {
    close,
    props: { onMouseEnter, onMouseLeave: hide, onPointerDown: cancel, onFocus, onBlur: close, 'aria-describedby': row ? id : undefined },
    content: row && createPortal(<div id={id} role="tooltip" className="source-action-hint" onMouseEnter={cancel} onMouseLeave={hide}>
      <strong>{source ? label + ' · ' + source : label}</strong>
      <span>{detail}</span>
    </div>, row)
  }
}

export function SourceAction({ detail, children, ...button }: ButtonProps & { detail: string; children: string }) {
  const hint = useHint(children, detail)
  return <>
    <Button {...button} {...hint.props} onClick={event => { hint.close(); button.onClick?.(event) }}>{children}</Button>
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
