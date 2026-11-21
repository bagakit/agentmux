import * as ContextMenu from '@radix-ui/react-context-menu'
import * as Menu from '@agentmux/client-ui/components/DropdownMenu'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { Button } from '@agentmux/client-ui/components/Button'
import { TextInput } from '@agentmux/client-ui/input'
import { isImeOwnedKeyboardEvent } from '@agentmux/client-ui/ime-keyboard-event'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { mintObjectId } from '@agentmux/core/object-id'
import { useId, useState } from 'react'
import { MOTE_INBOX_GROUP_COLORS, MOTE_INBOX_GROUP_NAME_LIMIT, moveMoteInboxItem, type MoteInboxGroup, type MoteInboxGroupColor, type MoteInboxGroups } from '../lib/mote-inbox-organization'
import { editMoteInboxGroups } from '../lib/pmo-teams-topic-floating'
import { DocumentOverlayPortal } from './WindowOverlayHost'
import { WorkbenchMenuSubmenu } from './WorkbenchMenuSubmenu'
import { useSpaceObjectActionsMenu } from './SpaceObjectContextMenu'

export type MoteInboxGroupEditorIntent = { kind: 'create'; item?: { key: string; name: string } } | { kind: 'rename'; group: MoteInboxGroup }
const Pin = semanticIconComponent('action.pin')
const Unpin = semanticIconComponent('action.unpin')
const Folder = semanticIconComponent('object.folder')
const Close = semanticIconComponent('action.close')
const Edit = semanticIconComponent('action.edit')
const Remove = semanticIconComponent('action.remove')
const Selected = semanticIconComponent('status.selected')
const Add = semanticIconComponent('action.add-item')
const More = semanticIconComponent('action.more')
const Colors = semanticIconComponent('object.shapes')
const colorNames = { default: '默认', blue: '蓝色', green: '绿色', amber: '琥珀色', rose: '玫瑰色', violet: '紫色' } as const

export function MoteInboxGroupDot({ color }: { color?: MoteInboxGroupColor | undefined }) {
  return <i className="mote-inbox-tint" data-mote-inbox-tint={color ?? 'default'} aria-hidden="true" />
}

export function MoteInboxMenuActions({ pinned, groupPin, groups, groupId, onPin, onMove, onCreate }: {
  pinned: boolean; groupPin?: { pinned: boolean; toggle(): void }; groups: readonly MoteInboxGroup[]; groupId?: string | undefined
  onPin(): void; onMove(groupId?: string): void; onCreate(): void
}) {
  const PinIcon = pinned ? Unpin : Pin
  const GroupPinIcon = groupPin?.pinned ? Unpin : Pin
  return <>
    <ContextMenu.Item className="tab-context-menu__item" onSelect={onPin}><PinIcon size={14} /><span>{pinned ? '取消置顶' : '置顶'}</span></ContextMenu.Item>
    {groupPin ? <ContextMenu.Item className="tab-context-menu__item" onSelect={groupPin.toggle}>
      <GroupPinIcon size={14} /><span>{groupPin.pinned ? '取消组内置顶' : '组内置顶'}</span></ContextMenu.Item> : null}
    <WorkbenchMenuSubmenu label="移到分组" icon={<Folder size={14} />} className="mote-inbox-submenu">
      <ContextMenu.RadioGroup value={groupId ?? ''} onValueChange={value => onMove(value || undefined)}>
        <ContextMenu.RadioItem className="tab-context-menu__item" value="" textValue="未分组">
          <MoteInboxGroupDot /><span>未分组</span><ContextMenu.ItemIndicator asChild><Selected size={13} /></ContextMenu.ItemIndicator>
        </ContextMenu.RadioItem>
        {groups.map(group => <ContextMenu.RadioItem key={group.id} className="tab-context-menu__item" value={group.id} textValue={group.name} title={group.name}>
          <MoteInboxGroupDot color={group.color} /><span>{group.name}</span><ContextMenu.ItemIndicator asChild><Selected size={13} /></ContextMenu.ItemIndicator>
        </ContextMenu.RadioItem>)}
      </ContextMenu.RadioGroup>
      <ContextMenu.Separator className="tab-context-menu__separator" />
      <ContextMenu.Item className="tab-context-menu__item" onSelect={onCreate}><Add size={14} /><span>新建分组…</span></ContextMenu.Item>
    </WorkbenchMenuSubmenu>
  </>
}

export function MoteInboxGroupActions({ group, container, onRename, onRemove }: {
  group: MoteInboxGroup; container(): HTMLElement | null; onRename(): void; onRemove(): void
}) {
  const menu = useSpaceObjectActionsMenu()
  return <Menu.Root modal={false} onOpenChange={menu.onOpenChange}>
    <Menu.Trigger asChild><button ref={menu.trigger} type="button" className="mote-inbox-group-actions" data-mote-inbox-group-actions={group.id}
      aria-label={`分组操作 ${group.name}`} title={`分组操作 ${group.name}`}><More size={14} /></button></Menu.Trigger>
    <DocumentOverlayPortal component={Menu.Portal} container={container()}>
      <Menu.Content className="tab-context-menu mote-inbox-group-menu" align="start" sideOffset={4} collisionPadding={8} onCloseAutoFocus={menu.onCloseAutoFocus}>
        <Menu.Item className="tab-context-menu__item" onSelect={() => menu.openDialog(onRename)}><Edit size={14} /><span>重命名…</span></Menu.Item>
        <WorkbenchMenuSubmenu label="分组颜色" icon={<Colors size={14} />} className="mote-inbox-submenu"
          Sub={Menu.Sub} SubTrigger={Menu.SubTrigger} SubContent={Menu.SubContent} Portal={Menu.Portal}>
          <Menu.RadioGroup value={group.color ?? 'default'} onValueChange={value => {
            const color = MOTE_INBOX_GROUP_COLORS.find(candidate => candidate === value)
            editMoteInboxGroups(current => ({ ...current, groups: current.groups.map(candidate => candidate.id === group.id ? { ...candidate, color } : candidate) }))
          }}>
            {(['default', ...MOTE_INBOX_GROUP_COLORS] as const).map(color => <Menu.RadioItem key={color} className="tab-context-menu__item" value={color} textValue={colorNames[color]}>
              <MoteInboxGroupDot color={color === 'default' ? undefined : color} /><span>{colorNames[color]}</span><Menu.ItemIndicator asChild><Selected size={13} /></Menu.ItemIndicator>
            </Menu.RadioItem>)}
          </Menu.RadioGroup>
        </WorkbenchMenuSubmenu>
        <Menu.Separator className="tab-context-menu__separator" />
        <Menu.Item className="tab-context-menu__item" onSelect={() => menu.openDialog(onRemove)}><Remove size={14} /><span>移除分组</span></Menu.Item>
      </Menu.Content>
    </DocumentOverlayPortal>
  </Menu.Root>
}

export function MoteInboxGroupEditor({ intent, preferences, container, onClose, onRestoreFocus }: {
  intent: MoteInboxGroupEditorIntent; preferences: MoteInboxGroups; container(): HTMLElement | null; onClose(): void; onRestoreFocus(): void
}) {
  const group = intent.kind === 'rename' ? intent.group : null
  const item = intent.kind === 'create' ? intent.item : undefined
  const [value, setValue] = useState(group?.name ?? '')
  const labelId = useId(), name = value.trim()
  const existing = name && preferences.groups.some(candidate => candidate.id !== group?.id && candidate.name.toLocaleLowerCase() === name.toLocaleLowerCase())
  function saveName() {
    if (!name || existing) return
    const id = group?.id ?? mintObjectId()
    editMoteInboxGroups(current => {
      const next = { ...current, groups: group ? current.groups.map(candidate => candidate.id === id ? { ...candidate, name } : candidate)
        : [...current.groups, { id, name }] }
      return item ? moveMoteInboxItem(next, item.key, id) : next
    })
    onClose()
  }
  return <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}>
    <DocumentOverlayPortal component={Dialog.Portal} container={container()}>
      <Dialog.Overlay className="confirmation-dialog__overlay dialog-scrim" />
      <Dialog.Content className="confirmation-dialog dialog-surface mote-inbox-organizer" {...(item ? {} : { 'aria-describedby': undefined })}
        onCloseAutoFocus={event => { event.preventDefault(); requestAnimationFrame(onRestoreFocus) }}>
        <header className="confirmation-dialog__heading"><Dialog.Title className="confirmation-dialog__title">{group ? '重命名分组' : '新建分组'}</Dialog.Title>
          <Dialog.Close className="icon-button" aria-label="关闭分组编辑"><Close size={15} /></Dialog.Close></header>
        {item ? <Dialog.Description className="confirmation-dialog__description">{item.name}</Dialog.Description> : null}
        <form className="mote-inbox-organizer__editor" onSubmit={event => { event.preventDefault(); saveName() }}>
          <label htmlFor={labelId}>分组名称</label>
          <TextInput id={labelId} autoFocus autoComplete="off" value={value} maxLength={MOTE_INBOX_GROUP_NAME_LIMIT}
            onChange={event => setValue(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter' && isImeOwnedKeyboardEvent(event.nativeEvent)) event.preventDefault() }} />
          {existing ? <p role="status" className="surface-inline-error">已有同名分组。</p> : null}
          <footer><Dialog.Close asChild><Button type="button">取消</Button></Dialog.Close><Button type="submit" variant="primary" disabled={!name || Boolean(existing)}>
            {group ? '保存名称' : item ? '创建并移动' : '创建分组'}
          </Button></footer>
        </form>
      </Dialog.Content>
    </DocumentOverlayPortal>
  </Dialog.Root>
}
