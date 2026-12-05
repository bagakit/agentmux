import { deviceFolderPath } from '../lib/device-home-feedback'
import type { SourceFolderRequest } from '../lib/source-files-workbench'
import { TextInput } from '@agentmux/client-ui/input'
import { Button } from '@agentmux/client-ui/components/Button'
import { useWorkbenchDocument } from '../lib/workbench-document'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useRef, useState } from 'react'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { isImeOwnedKeyboardEvent } from '@agentmux/client-ui/ime-keyboard-event'
import { api } from '../lib/api'
import { useAppStore } from '../store'
import { DocumentOverlayPortal } from './WindowOverlayHost'

const ThemeObjectFolderOpenIcon = semanticIconComponent('object.folder-open')
const ThemeActionCloseIcon = semanticIconComponent('action.close')


/** Registration uses the selected original Host; it never starts an Agent. */
export function HostFolderDialog({ hostId, label, onClose, openDirectory, pending }: {
  hostId: string; label: string; onClose(): void
  openDirectory?(path: string, confirm?: SourceFolderRequest): Promise<SourceFolderRequest | undefined>
  pending?: SourceFolderRequest | undefined
}) {
  const ownerDocument = useWorkbenchDocument()
  const opener = useRef(ownerDocument.activeElement as HTMLElement | null), content = useRef<HTMLDivElement>(null), input = useRef<HTMLInputElement>(null)
  const [path, setPath] = useState(pending?.packet.directory.workspacePath ?? '')
  const [confirm, setConfirm] = useState(pending)
  const [host] = useState(() => useAppStore.getState().config?.hosts.find(item => item.id === hostId))
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState<string | null>(null)
  async function open() {
    if (busy) return
    setBusy(true); setIssue(null); setConfirm(undefined)
    try {
      if (openDirectory) {
        const check = await openDirectory(path.trim(), confirm)
        if (check) {
          setPath(check.packet.directory.workspacePath)
          setConfirm(check)
          return
        }
      } else {
        const directory = await deviceFolderPath(path.trim(), async () => {
          if (!host || host.id !== hostId) throw Error('Check the selected device before expanding its home directory.')
          const value = await api.hosts.home(host)
          if (value.routeHostId !== hostId) throw Error('The home directory belongs to another device.')
          return value.homeDirectory
        })
        const workspace = await api.workspaces.add({ hostId, path: directory, ...(host ? { expectedHost: host } : {}) })
        useAppStore.setState(current => current.config && !current.config.workspaces.some(item => item.id === workspace.id)
          ? { config: { ...current.config, workspaces: [...current.config.workspaces, workspace] } } : current)
        await useAppStore.getState().selectWorkspace(workspace.id)
      }
      onClose()
    } catch (error) { setIssue(presentError(error)) }
    finally { setBusy(false) }
  }
  const locked = busy && !openDirectory
  return <Dialog.Root recoveryCloseDisabled={locked} open onOpenChange={open => { if (!open && !locked) onClose() }}>
    <DocumentOverlayPortal component={Dialog.Portal}>
      <Dialog.Overlay className="confirmation-dialog__overlay dialog-scrim" />
      <Dialog.Content ref={content} className="confirmation-dialog dialog-surface host-folder-dialog" aria-busy={busy}
        onOpenAutoFocus={event => { event.preventDefault(); input.current?.focus() }}
        onCloseAutoFocus={event => { event.preventDefault(); const original = opener.current, active = ownerDocument.activeElement
          if (original?.isConnected && (active === ownerDocument.body || active === original || !active?.isConnected || content.current?.contains(active))) original.focus({ preventScroll: true }) }}
        onEscapeKeyDown={event => { if (locked) event.preventDefault() }} onInteractOutside={event => { if (locked) event.preventDefault() }}>
        <header className="confirmation-dialog__heading"><ThemeObjectFolderOpenIcon size={15} /><Dialog.Title className="confirmation-dialog__title">Open Folder · {label}</Dialog.Title>
          <Dialog.Close className="icon-button" disabled={locked} aria-label="Close folder editor" title="Close folder editor"><ThemeActionCloseIcon size={14} /></Dialog.Close></header>
        <Dialog.Description className="confirmation-dialog__description">Open a directory on {label}.</Dialog.Description>
        <form onSubmit={event => { event.preventDefault(); void open() }} onKeyDown={event => { if (event.key === 'Enter' && isImeOwnedKeyboardEvent(event)) event.preventDefault() }}>
          <label className="confirmation-dialog__field host-folder-dialog__path">Folder path<TextInput ref={input} value={path} disabled={busy} onChange={event => { setPath(event.target.value); setConfirm(undefined) }} placeholder="Project directory" /></label>
          {confirm ? <p role="status">No registration was found. Register this directory again on {label}?</p> : null}
          {issue ? <p role="alert" className="surface-inline-error">{issue}</p> : null}
          <footer><Button className="confirmation-dialog__cancel" disabled={locked} onClick={onClose}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={busy || !path.trim()}>{busy ? 'Opening…' : confirm ? 'Register folder' : 'Open Folder'}</Button></footer>
        </form>
      </Dialog.Content>
    </DocumentOverlayPortal>
  </Dialog.Root>
}
