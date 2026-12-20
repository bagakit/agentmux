import * as ContextMenu from '@radix-ui/react-context-menu'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import * as DropdownMenu from './HoverDropdownMenu'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useRailDirectoryEditor } from './RailDirectoryEditor'
import type { DirectoryAddress } from '../lib/rail-directories'
import { copyTextToClipboard } from '../lib/clipboard-copy'
import { useAppStore } from '../store'
import type { ReactNode } from 'react'
import { isSpaceObjectIdentityKey, type SpaceIconTarget } from '../lib/space-object-appearance'
import { useSpaceObjectActionsMenu, useSpaceObjectMenu } from './SpaceObjectContextMenu'
import { DocumentOverlayPortal } from './WindowOverlayHost'

const ThemeObjectShapesIcon = semanticIconComponent('object.shapes')
const ThemeActionEditIcon = semanticIconComponent('action.edit')
const ThemeObjectLinkIcon = semanticIconComponent('object.link')
const DirectoryIcon = semanticIconComponent('object.folder')
const CopyIcon = semanticIconComponent('action.copy')
const ThemeActionMoreIcon = semanticIconComponent('action.more')


export type ProjectMenuActions = {
  target: SpaceIconTarget
  actionLabel?: string
  directory?: DirectoryAddress
  onEditDirectory?(): void
  copyPath?: string
  onChangeIcon?(target: SpaceIconTarget): void
  onRename?(): void
  onCopyLink?(): void
  directoryItems?(Item: typeof ContextMenu.Item, Separator: typeof ContextMenu.Separator): ReactNode
}

/** Both menus use the same project identity and the same available directory actions. */
export function projectMenuItems(Item: typeof ContextMenu.Item, Separator: typeof ContextMenu.Separator,
  actions: ProjectMenuActions, openDialog: (callback: () => void) => void) {
  return <>
    {actions.onChangeIcon ? <Item className="tab-context-menu__item" onSelect={() => openDialog(() => actions.onChangeIcon?.(actions.target))}><ThemeObjectShapesIcon size={14} /><span>{actions.target.kind === 'folder' ? 'Change icon…' : 'Change avatar…'}</span></Item> : null}
    {actions.onEditDirectory ? <Item className="tab-context-menu__item" onSelect={() => openDialog(actions.onEditDirectory!)}><DirectoryIcon size={14} /><span>Directory settings…</span></Item> : null}
    {actions.onRename ? <Item className="tab-context-menu__item" onSelect={() => openDialog(actions.onRename!)}><ThemeActionEditIcon size={14} /><span>Rename project…</span></Item> : null}
    {actions.onCopyLink && (actions.onChangeIcon || actions.onRename) ? <Separator className="tab-context-menu__separator" /> : null}
    {actions.onCopyLink ? <Item className="tab-context-menu__item" onSelect={actions.onCopyLink}><ThemeObjectLinkIcon size={14} /><span>Copy project link</span></Item> : null}
    {actions.copyPath ? <Item className="tab-context-menu__item" onSelect={() => void copyTextToClipboard(actions.copyPath!, useAppStore.getState().reportError)}><CopyIcon size={14} /><span>Copy Path</span></Item> : null}
    {actions.directoryItems?.(Item, Separator)}
  </>
}

export function ProjectMenuEntry({ children, directory, ...items }: ProjectMenuActions & { children: ReactNode }) {
  const edit = useRailDirectoryEditor()
  const actions = edit && directory && isSpaceObjectIdentityKey(items.target.key) ? { ...items, onEditDirectory: () => edit(directory) } : items
  return <ProjectContextMenu {...actions}>
    <div className="project-rail-entry" data-space-entry>
      {children}
      <ProjectActionsMenu {...actions} />
    </div>
  </ProjectContextMenu>
}

export function ProjectContextMenu({ children, ...actions }: ProjectMenuActions & { children: ReactNode }) {
  const menu = useSpaceObjectMenu()
  return <ContextMenu.Root onOpenChange={menu.onOpenChange}>
    <ContextMenu.Trigger asChild {...menu.triggerProps}>{children}</ContextMenu.Trigger>
    <DocumentOverlayPortal component={ContextMenu.Portal}>
      <ContextMenu.Content className="tab-context-menu project-rail-context-menu" collisionPadding={8} onCloseAutoFocus={menu.onCloseAutoFocus}>
        {projectMenuItems(ContextMenu.Item, ContextMenu.Separator, actions, menu.changeIcon)}
      </ContextMenu.Content>
    </DocumentOverlayPortal>
  </ContextMenu.Root>
}

export function ProjectActionsMenu(actions: ProjectMenuActions) {
  const name = actions.actionLabel ?? `Actions for project ${actions.target.name}`
  const menu = useSpaceObjectActionsMenu()
  return <DropdownMenu.Root onOpenChange={menu.onOpenChange}>
    <DropdownMenu.Trigger asChild><IconButton ref={menu.trigger} type="button" className="space-row-action"
      aria-label={name} title={name}
      onClick={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()}
      onKeyDown={event => { if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) event.stopPropagation() }}><ThemeActionMoreIcon size={13} /></IconButton></DropdownMenu.Trigger>
    <DocumentOverlayPortal component={DropdownMenu.Portal}>
      <DropdownMenu.Content className="tab-context-menu" align="end" collisionPadding={8}
        onClick={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}
        onCloseAutoFocus={menu.onCloseAutoFocus}>
        {projectMenuItems(DropdownMenu.Item, DropdownMenu.Separator, actions, menu.openDialog)}
      </DropdownMenu.Content>
    </DocumentOverlayPortal>
  </DropdownMenu.Root>
}
