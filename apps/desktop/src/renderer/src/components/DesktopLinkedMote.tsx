import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import * as ContextMenu from '@radix-ui/react-context-menu'
import { TextInput } from '@agentmux/client-ui/input'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { MoteIcon } from '@agentmux/client-ui/components/MoteIcon'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { opensContextMenuFromKeyboard } from '../lib/context-menu-key'
import { api } from '../lib/api'
import { DocumentOverlayPortal } from './WindowOverlayHost'
import { HostIcon } from './HostBadge'
import { useWorkbenchNameTooltip, useWorkbenchTooltipFocus } from './WorkbenchNameTooltip'
import { linkedMoteConnection, linkedMoteKey, loadLinkedMote, openLinkedMote, parseLinkedMoteAddress, removeLinkedMote, saveLinkedMote, type LinkedMote } from '../lib/linked-motes'
import { readPmoTeamsTopicFloatingState } from '../lib/pmo-teams-topic-floating'
import { useAppStore } from '../store'
import '../styles/linked-mote.css'

const connectionText = {
  connecting: '正在连接',
  connected: '设备已连接',
  disconnected: '设备离线',
  unconfirmed: '设备状态待确认'
} as const

const railReads = new WeakMap<Document, AbortController>()
function currentSelection() {
  const panel = readPmoTeamsTopicFloatingState()
  return JSON.stringify([panel?.targetTopicId, panel?.targetTabId, panel?.groupSelection, useAppStore.getState().workbenchSpaceSelection])
}

type LinkedMoteAppearance = Pick<LinkedMote, 'reference' | 'name'> & Partial<Pick<LinkedMote, 'hostId' | 'baseName' | 'workspaceName' | 'avatar'>>
function useLinkedMoteBase(entry: LinkedMoteAppearance) {
  const host = useAppStore(state => state.config?.hosts.find(candidate => candidate.id === entry.hostId))
  const transport = useAppStore(state => entry.hostId ? state.hostTransports?.[entry.hostId] : undefined)
  const state = linkedMoteConnection(entry, host, transport)
  return { state, name: host?.kind === 'ssh' && (state !== 'unconfirmed' || host.runtimeId === entry.reference.runtimeId) ? host.label : entry.baseName ?? entry.reference.runtimeId }
}

/** Source badge and confirmed connection tint stay consistent in the rail and Group faces. */
export function LinkedMoteAvatar({ entry, children }: { entry: LinkedMoteAppearance; children?: ReactNode }) {
  const base = useLinkedMoteBase(entry)
  const [artwork, setArtwork] = useState<{ key: string; url?: string }>()
  const { hostId, avatar, reference } = entry
  const key = JSON.stringify([hostId, reference.runtimeId, reference.spaceId, avatar?.workspaceId, avatar?.topicId])
  useEffect(() => {
    if (!hostId || !avatar || children || base.state !== 'connected') return
    const controller = new AbortController()
    void api.spaceMounts.call('linkedMoteAvatar', { hostId, reference, avatar }, controller.signal).then(image => {
      if (!controller.signal.aborted) setArtwork(image ? { key, url: image.dataUrl } : { key })
    }, () => { if (!controller.signal.aborted) setArtwork(previous => previous?.key === key ? previous : { key }) })
    return () => controller.abort()
  }, [key, base.state, Boolean(children)])
  const original = artwork?.key === key ? artwork.url : undefined
  const detail = <>{entry.workspaceName ? <>{entry.workspaceName}<br /></> : null}{connectionText[base.state]}
    {artwork?.key === key && !artwork.url ? <><br />头像来源待确认</> : null}</>
  const tooltip = useWorkbenchNameTooltip(`Base · ${base.name}`, detail, false, { pointerPassThrough: true })
  const face = useRef<HTMLSpanElement>(null)
  const parent = useWorkbenchTooltipFocus(face, tooltip, false, linkedMoteKey(entry))
  return <><span ref={face} className="linked-mote-avatar" data-base-connection={base.state} {...tooltip.props}
    tabIndex={parent ? undefined : 0} aria-label={`${entry.name} · Base ${base.name} · ${connectionText[base.state]}`}>
    <span className="linked-mote-avatar__face">{children ?? (original ? <img src={original} alt="" draggable={false} /> : <MoteIcon size={22} />)}</span>
    <span className="linked-mote-avatar__base"><HostIcon kind="ssh" size={9} /></span>
  </span>{tooltip.content}</>
}

export function LinkedMotePresence({ entry }: { entry: LinkedMoteAppearance }) {
  const base = useLinkedMoteBase(entry)
  return base.state === 'disconnected' ? <> · {connectionText.disconnected}</> : null
}

export function DesktopLinkedMoteRow({ entry, avatars, container, inboxActions, onOpened }: {
  entry: LinkedMote; avatars: boolean; container(): HTMLElement | null; inboxActions?: ReactNode; onOpened?: () => void
}) {
  const base = useLinkedMoteBase(entry)
  const [error, setError] = useState(''), [opening, setOpening] = useState(false)
  const request = useRef<AbortController | null>(null), button = useRef<HTMLButtonElement>(null)
  useEffect(() => () => request.current?.abort(), [])
  async function open() {
    const doc = button.current?.ownerDocument
    if (!doc || request.current) return
    const controller = new AbortController(), selection = currentSelection()
    railReads.get(doc)?.abort()
    railReads.set(doc, controller)
    request.current = controller
    setOpening(true); setError('')
    try {
      const source = await loadLinkedMote(entry, entry, controller.signal)
      if (controller.signal.aborted || selection !== currentSelection()) return
      openLinkedMote(source)
      onOpened?.()
    } catch (cause) {
      if (!controller.signal.aborted) setError(presentError(cause))
    } finally {
      if (railReads.get(doc) === controller) railReads.delete(doc)
      if (request.current === controller) { request.current = null; if (button.current?.isConnected) setOpening(false) }
    }
  }
  return <ContextMenu.Root modal={false}>
    <ContextMenu.Trigger asChild onKeyDown={event => {
      if (!opensContextMenuFromKeyboard(event) || !button.current) return
      event.preventDefault()
      const bounds = button.current.getBoundingClientRect()
      button.current.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: bounds.left + 8, clientY: bounds.bottom }))
    }}>
      <div className="mote-chooser__row linked-mote-row" data-linked-mote={linkedMoteKey(entry)}>
        <button ref={button} type="button" className="mote-chooser__choice linked-mote-row__open" aria-busy={opening}
          aria-label={`打开 ${entry.name} · Base ${base.name} · ${connectionText[base.state]}`} onClick={() => void open()}>
          <LinkedMoteAvatar entry={entry} />
          {avatars ? null : <span className="linked-mote-row__copy">
            <span className="mote-chooser__name"><strong>{entry.name}</strong></span>
            <span className="mote-chooser__preview">{opening ? '正在读取原对话…' : base.state === 'connected' ? base.name : connectionText[base.state]}</span>
          </span>}
        </button>
        {error ? <p className="linked-mote-row__issue" role="status">{error}</p> : null}
      </div>
    </ContextMenu.Trigger>
    <DocumentOverlayPortal component={ContextMenu.Portal} container={container()}>
      <ContextMenu.Content className="tab-context-menu" collisionPadding={8} onCloseAutoFocus={event => { event.preventDefault(); button.current?.focus({ preventScroll: true }) }}>
        {inboxActions}
        <ContextMenu.Item onSelect={() => removeLinkedMote(entry)}><SemanticIcon name="action.unlink" size={14} /><span>从收件箱取消链接</span></ContextMenu.Item>
      </ContextMenu.Content>
    </DocumentOverlayPortal>
  </ContextMenu.Root>
}

export function LinkMoteAction({ container, label = '链接其他设备上的 Mote' }: { container(): HTMLElement | null; label?: string }) {
  const hosts = useAppStore(state => state.config?.hosts)
  const [open, setOpen] = useState(false), [link, setLink] = useState(''), [chosen, setChosen] = useState('')
  const [issue, setIssue] = useState(''), [busy, setBusy] = useState(false)
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])
  let runtimeId: string | undefined
  try { runtimeId = parseLinkedMoteAddress(link).runtimeId } catch { /* Form remains editable until explicit submit. */ }
  const eligible = (hosts ?? []).filter(host => host.kind === 'ssh' && (!runtimeId || host.runtimeId === undefined || host.runtimeId === runtimeId))
  const exact = runtimeId ? eligible.filter(host => host.kind === 'ssh' && host.runtimeId === runtimeId) : []
  const selected = eligible.some(host => host.id === chosen) ? chosen : exact.length === 1 ? exact[0]!.id : ''
  function changeOpen(next: boolean) {
    if (!next && request.current) { request.current.abort(); request.current = null; setBusy(false) }
    setOpen(next)
  }
  async function submit() {
    const controller = new AbortController()
    request.current = controller
    setBusy(true); setIssue('')
    try {
      const address = parseLinkedMoteAddress(link)
      if (!selected) throw Error('请选择该链接的原设备连接。')
      const source = await loadLinkedMote({ hostId: selected, address }, undefined, controller.signal)
      saveLinkedMote(source.entry)
      setLink(''); setChosen(''); setOpen(false)
    } catch (cause) {
      if (!controller.signal.aborted) setIssue(presentError(cause))
    } finally {
      if (request.current === controller) { request.current = null; setBusy(false) }
    }
  }
  return <Dialog.Root open={open} onOpenChange={changeOpen}>
    <Dialog.Trigger asChild><button type="button" aria-label={label} title={label}><SemanticIcon name="object.link" size={15} /></button></Dialog.Trigger>
    <DocumentOverlayPortal component={Dialog.Portal} container={container()}>
      <Dialog.Overlay className="confirmation-dialog__overlay dialog-scrim" />
      <Dialog.Content className="confirmation-dialog dialog-surface linked-mote-dialog" aria-busy={busy}>
        <header className="confirmation-dialog__heading"><Dialog.Title className="confirmation-dialog__title">{label}</Dialog.Title>
          <Dialog.Close className="icon-button" aria-label="关闭链接面板"><SemanticIcon name="action.close" size={14} /></Dialog.Close></header>
        <Dialog.Description className="confirmation-dialog__description">粘贴从那台设备复制的 Mote 链接。</Dialog.Description>
        <form onSubmit={event => { event.preventDefault(); if (!busy) void submit() }}>
          <label className="confirmation-dialog__field">Mote 链接<TextInput autoComplete="off" value={link}
            placeholder="amux://mote/…" onChange={event => { setLink(event.target.value); setIssue('') }} disabled={busy}
            onKeyDown={event => { if (event.key === 'Enter' && event.nativeEvent.isComposing) event.preventDefault() }} /></label>
          <label className="confirmation-dialog__field">Base<select value={selected} onChange={event => setChosen(event.target.value)} disabled={busy}>
            <option value="">选择已连接的设备</option>{eligible.map(host => <option key={host.id} value={host.id}>{host.label}</option>)}
          </select></label>
          {!eligible.length ? <p className="confirmation-dialog__description">请先在设备设置中连接对应的 Base。</p> : null}
          {issue ? <p className="surface-inline-error" role="alert">{issue}</p> : null}
          <footer><Dialog.Close asChild><Button className="confirmation-dialog__cancel">取消</Button></Dialog.Close>
            <Button type="submit" variant="primary" disabled={!link.trim() || busy}>{busy ? '正在核对…' : '添加链接'}</Button></footer>
        </form>
      </Dialog.Content>
    </DocumentOverlayPortal>
  </Dialog.Root>
}
