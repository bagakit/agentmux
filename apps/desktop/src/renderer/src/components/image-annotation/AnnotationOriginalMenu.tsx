import * as DropdownMenu from '../DropdownMenu'
import { useEffect, useRef, useState } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { isImeOwnedKeyboardEvent } from '@agentmux/client-ui/ime-keyboard-event'

const DownIcon = semanticIconComponent('navigation.down')

/** The host provides file actions; this menu only presents them. */
export function AnnotationOriginalMenu({ active, busy, loaded, onOpen, onSave }: {
  active: boolean; busy: boolean; loaded: boolean
  onOpen?: ((returnFocus: HTMLElement | null) => void) | undefined
  onSave?: ((returnFocus: HTMLElement | null) => void) | undefined
}) {
  const [open, setOpen] = useState(false), selectedAction = useRef(false), trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => { if (!active) setOpen(false) }, [active])
  if (!onOpen && !onSave) return null
  return <DropdownMenu.Root modal={false} open={active && open} onOpenChange={next => { if (next) selectedAction.current = false; setOpen(next) }}>
    <DropdownMenu.Trigger asChild><button ref={trigger} type="button" disabled={busy} aria-label="Original file actions">Original <DownIcon size={12} /></button></DropdownMenu.Trigger>
    <DropdownMenu.Portal><DropdownMenu.Content className="tab-context-menu image-annotation-original-menu"
      align="start" sideOffset={4} collisionPadding={8}
      onEscapeKeyDown={event => { if (isImeOwnedKeyboardEvent(event)) event.preventDefault(); else event.stopPropagation() }}
      onCloseAutoFocus={event => { if (selectedAction.current) event.preventDefault() }}>
      <DropdownMenu.Label className="image-annotation-original-menu__hint">Originals include the unredacted image and editable annotations.</DropdownMenu.Label>
      {onOpen ? <DropdownMenu.Item className="tab-context-menu__item" disabled={busy} onSelect={() => { selectedAction.current = true; onOpen(trigger.current) }}>Open original…</DropdownMenu.Item> : null}
      {onSave ? <DropdownMenu.Item className="tab-context-menu__item" disabled={busy || !loaded} onSelect={() => { selectedAction.current = true; onSave(trigger.current) }}>Save original…</DropdownMenu.Item> : null}
    </DropdownMenu.Content></DropdownMenu.Portal>
  </DropdownMenu.Root>
}
