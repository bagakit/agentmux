import * as ContextMenu from '@radix-ui/react-context-menu'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { Button } from '@agentmux/client-ui/components/Button'
import { TextInput } from '@agentmux/client-ui/input'
import { isImeOwnedKeyboardEvent } from '@agentmux/client-ui/ime-keyboard-event'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { mintObjectId } from '@agentmux/core/object-id'
import { useId, useState } from 'react'
import { MOTE_INBOX_GROUP_NAME_LIMIT, moveMoteInboxItem, type MoteInboxGroups } from '../lib/mote-inbox-organization'
import { editMoteInboxGroups } from '../lib/pmo-teams-topic-floating'
import { DocumentOverlayPortal } from './WindowOverlayHost'

export type MoteInboxOrganizationIntent = { kind: 'manage' } | { kind: 'move'; item: { key: string; name: string } }
const Pin = semanticIconComponent('action.pin')
const Unpin = semanticIconComponent('action.unpin')
const Folder = semanticIconComponent('object.folder')
const Close = semanticIconComponent('action.close')
const Edit = semanticIconComponent('action.edit')
const Remove = semanticIconComponent('action.remove')
const Selected = semanticIconComponent('status.selected')

export function MoteInboxMenuActions({ pinned, groupPin, onPin, onMove }: {
  pinned: boolean; groupPin?: { pinned: boolean; toggle(): void }; onPin(): void; onMove(): void
}) {
  const PinIcon = pinned ? Unpin : Pin
  const GroupPinIcon = groupPin?.pinned ? Unpin : Pin
  return <>
    <ContextMenu.Item className="tab-context-menu__item" onSelect={onPin}><PinIcon size={14} /><span>{pinned ? '取消置顶' : '置顶'}</span></ContextMenu.Item>
    {groupPin ? <ContextMenu.Item className="tab-context-menu__item" onSelect={groupPin.toggle}>
      <GroupPinIcon size={14} /><span>{groupPin.pinned ? '取消组内置顶' : '组内置顶'}</span></ContextMenu.Item> : null}
    <ContextMenu.Item className="tab-context-menu__item" onSelect={onMove}><Folder size={14} /><span>移到分组…</span></ContextMenu.Item>
  </>
}

function GroupChoice({ name, selected, onSelect }: { name: string; selected: boolean; onSelect(): void }) {
  return <button type="button" className="mote-inbox-organizer__group-choice" aria-pressed={selected} onClick={onSelect}>
    <span>{name}</span>{selected ? <Selected size={15} aria-hidden="true" /> : null}
  </button>
}

export function MoteInboxOrganizer({ intent, preferences, container, onClose, onRestoreFocus }: {
  intent: MoteInboxOrganizationIntent
  preferences: MoteInboxGroups
  container(): HTMLElement | null
  onClose(): void
  onRestoreFocus(): void
}) {
  const [editor, setEditor] = useState<{ id: string | null; value: string } | null>(null)
  const labelId = useId()
  const item = intent.kind === 'move' ? intent.item : null
  const selectedGroup = item ? preferences.membership[item.key] : undefined
  const name = editor?.value.trim()
  const existing = name && preferences.groups.some(group => group.id !== editor?.id && group.name.toLocaleLowerCase() === name.toLocaleLowerCase())
  function place(groupId?: string) {
    if (!item) return
    editMoteInboxGroups(current => {
      if (groupId && !current.groups.some(group => group.id === groupId)) return current
      return moveMoteInboxItem(current, item.key, groupId)
    })
    onClose()
  }
  function saveName() {
    if (!editor || !name || existing) return
    const id = editor.id ?? mintObjectId()
    editMoteInboxGroups(current => {
      const next = { ...current, groups: editor.id ? current.groups.map(group => group.id === id ? { ...group, name } : group)
        : [...current.groups, { id, name }] }
      return item && !editor.id ? moveMoteInboxItem(next, item.key, id) : next
    })
    if (item) onClose()
    else setEditor(null)
  }
  function remove(id: string) {
    editMoteInboxGroups(current => ({
      groups: current.groups.filter(group => group.id !== id),
      membership: Object.fromEntries(Object.entries(current.membership).filter(([, groupId]) => groupId !== id))
    }))
  }
  return <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}>
    <DocumentOverlayPortal component={Dialog.Portal} container={container()}>
      <Dialog.Overlay className="confirmation-dialog__overlay dialog-scrim" />
      <Dialog.Content className="confirmation-dialog dialog-surface mote-inbox-organizer"
        onCloseAutoFocus={event => { event.preventDefault(); requestAnimationFrame(onRestoreFocus) }}>
        <header className="confirmation-dialog__heading"><Dialog.Title className="confirmation-dialog__title">
          {item ? '移到分组' : '会话分组'}
        </Dialog.Title><Dialog.Close className="icon-button" aria-label="关闭会话分组"><Close size={15} /></Dialog.Close></header>
        <Dialog.Description className="confirmation-dialog__description">{item?.name ?? '移除分组后，其中的会话会回到未分组。'}</Dialog.Description>
        {editor ? <form className="mote-inbox-organizer__editor" onSubmit={event => { event.preventDefault(); saveName() }}>
          <label htmlFor={labelId}>分组名称</label>
          <TextInput id={labelId} autoFocus autoComplete="off" value={editor.value} maxLength={MOTE_INBOX_GROUP_NAME_LIMIT}
            onChange={event => setEditor({ ...editor, value: event.target.value })}
            onKeyDown={event => { if (event.key === 'Enter' && isImeOwnedKeyboardEvent(event.nativeEvent)) event.preventDefault() }} />
          {existing ? <p role="status" className="surface-inline-error">已有同名分组。</p> : null}
          <footer><Button onClick={() => setEditor(null)}>返回</Button><Button type="submit" variant="primary" disabled={!name || Boolean(existing)}>
            {editor.id ? '保存名称' : item ? '创建并移动' : '创建分组'}
          </Button></footer>
        </form> : <>
          <ul className="mote-inbox-organizer__groups">
            {item ? <li><GroupChoice name="未分组" selected={!selectedGroup} onSelect={() => place()} /></li> : null}
            {preferences.groups.map(group => <li key={group.id}>
              {item ? <GroupChoice name={group.name} selected={selectedGroup === group.id} onSelect={() => place(group.id)} />
                : <><span>{group.name}</span><button type="button" className="icon-button" aria-label={'重命名 ' + group.name} onClick={() => setEditor({ id: group.id, value: group.name })}><Edit size={15} /></button>
                  <button type="button" className="icon-button" aria-label={'移除分组 ' + group.name} onClick={() => remove(group.id)}><Remove size={15} /></button></>}
            </li>)}
          </ul>
          <footer><Button onClick={() => setEditor({ id: null, value: '' })}>新建分组</Button></footer>
        </>}
      </Dialog.Content>
    </DocumentOverlayPortal>
  </Dialog.Root>
}
