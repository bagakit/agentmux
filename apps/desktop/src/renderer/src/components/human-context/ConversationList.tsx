import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import * as Menu from '@radix-ui/react-context-menu'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { opensContextMenuFromKeyboard } from '../../lib/context-menu-key'
import { sourceKey } from '../../lib/context-source'
import { DocumentOverlayPortal } from '../WindowOverlayHost'
import { HumanConnectorIcon, humanConnectorName } from '../settings/context/HumanConnectorCatalog'
import { useCopyContextLink } from './CopyContextLink'
import type { Conversation } from './inboxPages'

function showMenu(origin: HTMLElement) {
  const bounds = origin.getBoundingClientRect()
  origin.dispatchEvent(new MouseEvent('contextmenu', {
    button: 2, bubbles: true, cancelable: true, clientX: bounds.right - 14, clientY: bounds.top + bounds.height / 2
  }))
}

export function ConversationChoice({ row, label, children }: {
  row: Conversation; label: string; children: ReactNode
}) {
  return <div className="hi-choice" data-source={sourceKey(row.source)}>
    {children}
    <button className="hi-more icon-button" type="button" aria-haspopup="menu" aria-label={'More actions for ' + label}
      title="Conversation actions" onClick={event => showMenu(event.currentTarget)}>
      <SemanticIcon name="action.more" size={15} aria-hidden="true" />
    </button>
  </div>
}

// A single menu for the whole directory. Its identity follows the exact hit
// through reordering, never the selected chat, display name or visible index.
export function ConversationList({ rows, active, open, caption, children }: {
  rows: Conversation[]; active: boolean; caption(row: Conversation): string; open(row: Conversation, details: boolean): void; children: ReactNode
}) {
  const [target, aim] = useState<HTMLElement>()
  const [shown, show] = useState(false)
  const current = active && target ? rows.find(row => sourceKey(row.source) === target.dataset.source) : undefined
  useLayoutEffect(() => {
    if (!current) { show(false); aim(undefined) }
    else if (shown && target) {
      target.dataset.contextTarget = ''
      return () => { delete target.dataset.contextTarget }
    }
  }, [current, shown, target])
  return <Menu.Root modal={false} open={shown && !!current} onOpenChange={show}>
    <Menu.Trigger asChild onContextMenu={event => {
      event.stopPropagation()
      const row = (event.target as Element).closest<HTMLElement>('.hi-choice')
      if (!row) { event.preventDefault(); show(false); return }
      aim(row)
    }} onKeyDown={event => {
      if (event.nativeEvent.isComposing || !opensContextMenuFromKeyboard(event)) return
      const row = (event.target as Element).closest<HTMLElement>('.hi-choice')
      if (!row) return
      event.preventDefault()
      event.stopPropagation()
      showMenu(row)
    }}>
      <div className="hi-rows" onScroll={() => show(false)}>{children}</div>
    </Menu.Trigger>
    {current && target && <Actions row={current} shown={shown} caption={caption(current)} origin={target} open={open} />}
  </Menu.Root>
}

function Actions({ row, caption, origin, open, shown }: {
  row: Conversation; caption: string; shown: boolean; origin: HTMLElement; open(row: Conversation, details: boolean): void
}) {
  const link = useCopyContextLink({ source: row.source }, 1800)
  const focus = useRef<'row' | 'room' | 'outside'>('row')
  // Radix defers focus restoration. An earlier dismissal must not blur
  // a second menu the user has already opened.
  const visible = useRef(shown)
  useLayoutEffect(() => {
    visible.current = shown
    if (shown) focus.current = 'row'
  }, [shown, origin])
  const name = row.displayName || row.source.channelId
  function select(details: boolean) {
    focus.current = 'room'
    open(row, details)
  }
  return <>
    <DocumentOverlayPortal component={Menu.Portal}>
      <Menu.Content aria-label="Conversation actions" className="tab-context-menu hi-row-menu" collisionPadding={8} loop
        onInteractOutside={() => { focus.current = 'outside' }}
        onCloseAutoFocus={event => {
          event.preventDefault()
          if (visible.current || !origin.isConnected) return
          if (focus.current === 'row') origin.querySelector<HTMLElement>('.hi-row')?.focus({ preventScroll: true })
          if (focus.current === 'room') origin.closest('.human-inbox')?.querySelector<HTMLElement>('.hi-identity')?.focus({ preventScroll: true })
          focus.current = 'row'
        }}>
        <Menu.Label className="hi-menu-target">
          <bdi title={name}>{name}</bdi>
          <div title={row.source.accountId + ' · ' + row.source.channelId}>
            <HumanConnectorIcon adapterId={row.source.adapterId} size={13} />
            {humanConnectorName(row.source.adapterId)} · <bdi>{caption}</bdi>
          </div>
        </Menu.Label>
        <Menu.Item className="tab-context-menu__item" onSelect={() => select(false)}>
          <SemanticIcon name="object.conversation" size={14} aria-hidden="true" /><span>Open conversation</span>
        </Menu.Item>
        <Menu.Item className="tab-context-menu__item" disabled={link.busy} onSelect={link.copy} title={link.scope}>
          <SemanticIcon name="object.link" size={14} aria-hidden="true" /><span>{link.busy ? link.status : link.label}</span>
        </Menu.Item>
        <Menu.Separator className="tab-context-menu__separator" />
        <Menu.Item className="tab-context-menu__item" onSelect={() => select(true)}>
          <SemanticIcon name="object.settings" size={14} aria-hidden="true" /><span>Collection settings</span>
        </Menu.Item>
      </Menu.Content>
    </DocumentOverlayPortal>
    {link.status && <p role="status" className="hi-row-copy" data-copy-state={link.state}>
      <bdi>{name}</bdi> · {link.status}
      {link.state === 'failed' && <button className="hi-link" onClick={link.copy}>Retry</button>}
    </p>}
  </>
}
