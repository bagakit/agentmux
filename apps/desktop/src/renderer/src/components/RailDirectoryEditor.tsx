import { createContext, useContext, useState, type ReactNode } from 'react'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { Button } from '@agentmux/client-ui/components/Button'
import { TextInput } from '@agentmux/client-ui/input'
import { isImeOwnedKeyboardEvent } from '@agentmux/client-ui/ime-keyboard-event'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { railDirectoryKey } from '@agentmux/client-ui/project-rail-tree'
import { api } from '../lib/api'
import { directoryChoices, editRailDirectory, type DirectoryAddress } from '../lib/rail-directories'
import { useAppStore } from '../store'
import { SelectionField } from './SelectionField'

const Editor = createContext<((directory: DirectoryAddress) => void) | null>(null)
export const useRailDirectoryEditor = () => useContext(Editor)

/** Keep the editor above the tree so promoting its own row cannot discard the draft. */
export function RailDirectoryEditor({ children }: { children: ReactNode }) {
  const [target, edit] = useState<DirectoryAddress>()
  return <Editor.Provider value={edit}>
    {children}
    {target && <DirectoryDialog target={target} close={() => edit(undefined)} />}
  </Editor.Provider>
}

function DirectoryDialog({ target, close }: { target: DirectoryAddress; close(): void }) {
  const [before] = useState(() => useAppStore.getState().config)
  const [options] = useState(() => directoryChoices(target).map(path => ({ value: path, label: path })))
  const [path, setPath] = useState(options[0]?.value ?? target.repoPath)
  const key = railDirectoryKey(target.hostId, path)
  const original = before?.appearance.projectDirectories?.[key]
  const [label, setLabel] = useState(original?.label ?? '')
  const [pinned, setPinned] = useState(!!original?.topLevel)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const changed = label !== (original?.label ?? '') || pinned !== !!original?.topLevel
  function select(value: string) {
    const saved = before?.appearance.projectDirectories?.[railDirectoryKey(target.hostId, value)]
    setPath(value); setLabel(saved?.label ?? ''); setPinned(!!saved?.topLevel); setError('')
  }
  async function save() {
    if (busy || !before) return
    setBusy(true); setError('')
    try {
      const next = editRailDirectory(before, key, label, pinned)
      const live = useAppStore.getState().config
      const saved = await api.config.save(next, before)
      const store = useAppStore.getState()
      const matches = (value: typeof before | null) => {
        const actual = value?.appearance.projectDirectories?.[key]
        return (actual?.label ?? '') === label.trim() && !!actual?.topLevel === pinned
      }
      // A concurrent publication may already include this write. Never roll it back.
      if (store.config === live && matches(saved)) store.setConfig(saved)
      else if (!matches(store.config)) {
        const current = await api.config.get()
        if (store.config === useAppStore.getState().config && matches(current)) store.setConfig(current)
        else if (!matches(useAppStore.getState().config)) {
          setError('The directory settings changed during saving. Your edits are still here.')
          return
        }
      }
      close()
    } catch (cause) { setError(presentError(cause)) } finally { setBusy(false) }
  }
  return <Dialog.Root open recoveryCloseDisabled={busy} onOpenChange={open => { if (!open && !busy) close() }}>
    <Dialog.Portal><Dialog.Overlay className="confirmation-dialog__overlay dialog-scrim" />
      <Dialog.Content className="confirmation-dialog dialog-surface rail-directory-dialog" aria-busy={busy}
        onInteractOutside={event => { if (busy || changed) event.preventDefault() }}>
        <header className="confirmation-dialog__heading"><Dialog.Title className="confirmation-dialog__title">Directory in sidebar</Dialog.Title></header>
        <Dialog.Description className="confirmation-dialog__description">Choose a folder to display. Files and working directories stay in place.</Dialog.Description>
        <form onSubmit={event => { event.preventDefault(); void save() }}
          onKeyDown={event => { if (event.key === 'Enter' && isImeOwnedKeyboardEvent(event.nativeEvent)) event.preventDefault() }}>
          <SelectionField label="Directory" options={options} value={path} onValueChange={select} disabled={busy || changed} />
          <label className="confirmation-dialog__field">Display name
            <TextInput value={label} disabled={busy} maxLength={120} autoComplete="off" placeholder={path.split(/[\\/]/).at(-1)}
              onChange={event => setLabel(event.currentTarget.value)} /></label>
          <label className="rail-directory-pin"><input type="checkbox" checked={pinned} disabled={busy}
            onChange={event => setPinned(event.currentTarget.checked)} />Show at the top of this device</label>
          {error && <p role="alert" className="surface-inline-error">{error}</p>}
          <footer>
            <Button type="button" disabled={busy} onClick={() => { setLabel(''); setPinned(false) }}>Reset</Button>
            <Button type="button" className="confirmation-dialog__cancel" disabled={busy} onClick={close}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={busy || !changed}>{busy ? 'Saving…' : 'Save'}</Button>
          </footer>
        </form>
      </Dialog.Content></Dialog.Portal>
  </Dialog.Root>
}
