import * as ContextMenu from '@radix-ui/react-context-menu'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { SpaceIconTarget } from '../lib/space-object-appearance'
import { DocumentOverlayPortal } from './WindowOverlayHost'
import { copyMoteAddress } from '../lib/mote-address-copy'
import { useAppStore } from '../store'
import { ConfirmationDialog } from './ConfirmationDialog'

const ThemeActionEditIcon = semanticIconComponent('action.edit')
const ThemeObjectShapesIcon = semanticIconComponent('object.shapes')
const ThemeActionEditNoteIcon = semanticIconComponent('action.edit-note')
const ThemeActionCreateDiscussionIcon = semanticIconComponent('action.create-discussion')
const ThemeObjectNoteIcon = semanticIconComponent('object.note')
const ThemeLayoutExpandIcon = semanticIconComponent('layout.expand')
const ThemeActionPinIcon = semanticIconComponent('action.pin')
const ThemeActionRestoreIcon = semanticIconComponent('action.restore')
const ThemeActionArchiveIcon = semanticIconComponent('action.archive')
const ThemeObjectLinkIcon = semanticIconComponent('object.link')


/** Radix handles pointer menus; these object menus also expose the standard keyboard gesture. */
export function useSpaceObjectMenu(returnFocus?: () => HTMLElement | null) {
  const trigger = useRef<HTMLElement | null>(null)
  const openPicker = useRef<(() => void) | null>(null)
  return {
    triggerProps: {
      ref: trigger,
      onKeyDown(event: KeyboardEvent<HTMLElement>) {
        if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
        event.preventDefault()
        const node = event.currentTarget
        const rect = node.getBoundingClientRect()
        node.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true,
          button: 2, clientX: rect.left + 8, clientY: rect.bottom }))
      }
    },
    onOpenChange(open: boolean) { if (open) openPicker.current = null },
    onCloseAutoFocus(event: Event) {
      event.preventDefault()
      // Hand focus to the Dialog only after the menu's focus scope closes.
      const next = openPicker.current
      openPicker.current = null
      const active = document.activeElement
      const activeInMenu = active?.closest?.('[role="menu"]')
      if (active && active !== document.body && active !== trigger.current && !activeInMenu) {
        if (next) next()
        return
      }
      const node = trigger.current
      const row = node?.matches('[data-space-icon-target]') ? node : node?.querySelector<HTMLElement>('[data-space-icon-target]')
      const focusTarget = row ?? node
      if (focusTarget?.isConnected) focusTarget.focus()
      else returnFocus?.()?.focus()
      // The next Dialog inherits this original invoker, rather than a removed
      // menu item or body. Its focus and native-popover ancestry stay precise.
      if (next) next()
    },
    changeIcon(callback: () => void) { openPicker.current = callback }
  }
}

/** Visible object actions hand a dialog the original invoker after its menu releases focus. */
export function useSpaceObjectActionsMenu() {
  const trigger = useRef<HTMLButtonElement>(null)
  const pendingDialog = useRef<(() => void) | null>(null)
  return {
    trigger,
    onOpenChange(open: boolean) { if (open) pendingDialog.current = null },
    openDialog(callback: () => void) { pendingDialog.current = callback },
    onCloseAutoFocus(event: Event) {
      const callback = pendingDialog.current; pendingDialog.current = null
      if (callback) { event.preventDefault(); trigger.current?.focus(); callback() }
    }
  }
}

/** A real object menu for Space Motes/Topics; registered Folder menus reuse the same entry. */
export function SpaceObjectContextMenu({ target, onChangeIcon, children, onMenuOpen, moteArchive, moteActions, topicActions, returnFocus, extraActions, container, language }: {
  target: SpaceIconTarget | null; onChangeIcon?(target: SpaceIconTarget): void; children: ReactNode; onMenuOpen?(): void
  moteArchive?: { archived: boolean; name?: string; confirm?: boolean; disabled?: boolean; reason?: string; onChange(): Promise<boolean>; returnFocus?(): HTMLElement | null }
  moteActions?: { pinned?: boolean; onTogglePin?(): void; onEdit(): void; onRename?(): void; onNewDiscussion?(): void; onMaterials?(): void; onOpenSpace?(): void } | undefined
  topicActions?: { pinned: boolean; onTogglePin(): void } | undefined
  returnFocus?(): HTMLElement | null
  extraActions?: ReactNode
  container?: () => HTMLElement | null
  language?: 'zh-CN'
}) {
  const chinese = language === 'zh-CN'
  const menu = useSpaceObjectMenu(returnFocus)
  const archiveReturnFocus = useRef<(() => void) | null>(null)
  const archived = useRef(moteArchive?.archived); archived.current = moteArchive?.archived
  const [archiveRequest, setArchiveRequest] = useState<boolean | null>(null)
  // IPC acknowledgement can precede the React commit that filters this row.
  useLayoutEffect(() => () => archiveReturnFocus.current?.(), [])
  useLayoutEffect(() => { archiveReturnFocus.current?.() }, [moteArchive?.archived])
  const [, setOpen] = useState(false)
  function applyArchive(): void {
    if (!moteArchive) return
    const original = menu.triggerProps.ref.current
    const content = document.activeElement?.closest('[role="menu"]'), scope = container?.() ?? null
    let acknowledged = false, relinquished = false
    let frame: number | null = null
    let readiness: MutationObserver | null = null
    const relinquish = () => {
      relinquished = true
      if (frame !== null) cancelAnimationFrame(frame)
      readiness?.disconnect()
      document.removeEventListener('focusin', onFocus, true)
      document.removeEventListener('pointerdown', relinquish, true)
      document.removeEventListener('keydown', relinquish, true)
      if (archiveReturnFocus.current === recover) archiveReturnFocus.current = null
    }
    const onFocus = (event: FocusEvent) => {
      const node = event.target
      if (node === original || node === scope || node === document.body || node instanceof Node && content?.contains(node)) return
      relinquish()
    }
    const recover = () => {
      if (frame !== null || relinquished) return
      frame = requestAnimationFrame(() => {
        frame = null
        if (!acknowledged || relinquished) return
        if (!original || original.isConnected) {
          if (!original || archived.current !== moteArchive.archived) relinquish()
          return
        }
        if (document.activeElement === document.body || document.activeElement === scope) {
          const next = moteArchive.returnFocus?.()
          if (next instanceof HTMLButtonElement && next.disabled) {
            if (!readiness) {
              readiness = new MutationObserver(recover)
              readiness.observe(next, { attributes: true, attributeFilter: ['disabled'] })
            }
            return
          }
          next?.focus({ preventScroll: true })
        }
        relinquish()
      })
    }
    archiveReturnFocus.current = recover
    document.addEventListener('focusin', onFocus, true)
    document.addEventListener('pointerdown', relinquish, true)
    document.addEventListener('keydown', relinquish, true)
    void moteArchive.onChange().then(confirmed => {
      if (!confirmed) { relinquish(); return }
      acknowledged = true; recover()
    }, relinquish)
  }
  return <ContextMenu.Root onOpenChange={open => { setOpen(open); if (open) onMenuOpen?.(); menu.onOpenChange(open) }}>
    <ContextMenu.Trigger asChild {...menu.triggerProps}>{children}</ContextMenu.Trigger>
    <DocumentOverlayPortal component={ContextMenu.Portal} container={container?.()}>
      <ContextMenu.Content className="tab-context-menu" collisionPadding={8} onCloseAutoFocus={event => {
        menu.onCloseAutoFocus(event); archiveReturnFocus.current?.()
      }}>
        {target?.kind === 'mote' ? <ContextMenu.Item className="tab-context-menu__item" onSelect={() => {
          void copyMoteAddress({ spaceId: target.key }, useAppStore.getState().reportError)
        }}><ThemeObjectLinkIcon size={14} /><span>{chinese ? '复制 Mote 链接' : 'Copy Mote link'}</span></ContextMenu.Item> : null}
        {moteActions?.onRename ? <ContextMenu.Item className="tab-context-menu__item" onSelect={() => menu.changeIcon(moteActions.onRename!)}><ThemeActionEditIcon size={14} /><span>{chinese ? '重命名…' : 'Rename Mote…'}</span></ContextMenu.Item> : null}
        {onChangeIcon && target ? <ContextMenu.Item className="tab-context-menu__item" onSelect={() => menu.changeIcon(() => target && onChangeIcon(target))}>
          <ThemeObjectShapesIcon size={14} /><span>{target.avatarTarget || target.imageTarget ? (chinese ? '更换头像…' : 'Change avatar…') : (chinese ? '更换图标…' : 'Change icon…')}</span>
        </ContextMenu.Item> : null}
        {moteActions ? <>
          <ContextMenu.Item className="tab-context-menu__item" onSelect={() => menu.changeIcon(moteActions.onEdit)}>
            <ThemeActionEditNoteIcon size={14} /><span>{chinese ? '编辑自我设定' : 'Edit persona'}</span>
          </ContextMenu.Item>
          {moteActions.onNewDiscussion || moteActions.onMaterials || moteActions.onOpenSpace ? <ContextMenu.Separator className="tab-context-menu__separator" /> : null}
          {moteActions.onNewDiscussion ? <ContextMenu.Item className="tab-context-menu__item" onSelect={() => menu.changeIcon(moteActions.onNewDiscussion!)}><ThemeActionCreateDiscussionIcon size={14} /><span>{chinese ? '新建讨论' : 'New discussion'}</span></ContextMenu.Item> : null}
          {moteActions.onMaterials ? <ContextMenu.Item className="tab-context-menu__item" onSelect={() => menu.changeIcon(moteActions.onMaterials!)}><ThemeObjectNoteIcon size={14} /><span>{chinese ? '打开资料' : 'Open materials'}</span></ContextMenu.Item> : null}
          {moteActions.onOpenSpace ? <ContextMenu.Item className="tab-context-menu__item" onSelect={() => menu.changeIcon(moteActions.onOpenSpace!)}><ThemeLayoutExpandIcon size={14} /><span>{chinese ? '在空间中打开' : 'Open in Space'}</span></ContextMenu.Item> : null}
          {moteActions.onTogglePin ? <><ContextMenu.Separator className="tab-context-menu__separator" />
            <ContextMenu.Item className="tab-context-menu__item" onSelect={moteActions.onTogglePin}>
            <ThemeActionPinIcon size={14} /><span>{moteActions.pinned ? (chinese ? '取消置顶' : 'Unpin Mote') : (chinese ? '置顶' : 'Pin Mote')}</span>
          </ContextMenu.Item></> : null}
        </> : null}
        {topicActions ? <ContextMenu.Item className="tab-context-menu__item" onSelect={topicActions.onTogglePin}>
          <ThemeActionPinIcon size={14} /><span>{topicActions.pinned ? (chinese ? '取消置顶' : 'Unpin Topic') : (chinese ? '置顶' : 'Pin Topic')}</span>
        </ContextMenu.Item> : null}
        {extraActions ? <>{moteActions || target ? <ContextMenu.Separator className="tab-context-menu__separator" /> : null}{extraActions}</> : null}
        {moteArchive ? <ContextMenu.Item className="tab-context-menu__item" disabled={moteArchive.disabled ?? false}
          {...(moteArchive.reason ? { title: moteArchive.reason } : {})} onSelect={() => {
            if (moteArchive.confirm) {
              setArchiveRequest(moteArchive.archived)
              return
            }
            applyArchive()
          }}>
          {moteArchive.archived ? <ThemeActionRestoreIcon size={14} /> : <ThemeActionArchiveIcon size={14} />}
          <span>{moteArchive.reason ?? (moteArchive.archived ? (chinese ? '恢复 Mote' : 'Restore Mote') : (chinese ? '归档 Mote' : 'Archive Mote'))}</span>
        </ContextMenu.Item> : null}
      </ContextMenu.Content>
    </DocumentOverlayPortal>
    {moteArchive ? <ConfirmationDialog open={archiveRequest !== null}
      title={archiveRequest ? 'Restore Mote?' : 'Archive Mote?'}
      subject={moteArchive.name}
      intent="danger"
      description={archiveRequest
        ? 'Restore this Mote to the active list. Its original files, identity, Zone and Sessions stay unchanged.'
        : 'Archive this Mote from the active list. Its original files, identity, Zone and Sessions stay unchanged.'}
      confirmLabel={archiveRequest ? 'Restore Mote' : 'Archive Mote'}
      onCancel={() => setArchiveRequest(null)}
      onConfirm={() => { setArchiveRequest(null); applyArchive() }} /> : null}
  </ContextMenu.Root>
}
