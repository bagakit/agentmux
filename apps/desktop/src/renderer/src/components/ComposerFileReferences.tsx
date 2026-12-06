import * as Dialog from '@agentmux/client-ui/components/Modal'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useEffect, useState } from 'react'
import type { WorkspaceDirectoryEntry, WorkspaceRecord } from '../../../shared/contracts'
import { readComposerDirectory } from '../lib/source-files-discovery'
import type { SpaceMountRecord } from '../../../shared/space-mount'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { DocumentOverlayPortal } from './WindowOverlayHost'

const ThemeActionCloseIcon = semanticIconComponent('action.close')
const ThemeNavigationBackIcon = semanticIconComponent('navigation.back')
const ThemeStatusLoadingIcon = semanticIconComponent('status.loading')
const ThemeActionRefreshIcon = semanticIconComponent('action.refresh')
const ThemeObjectFolderIcon = semanticIconComponent('object.folder')
const ThemeObjectFileIcon = semanticIconComponent('object.file')


/** Reads this selected Workspace's existing file owner; no local picker or attachment transfer. */
export function ComposerFileReferences({ workspace, initialDirectory = '', mount, hostLabel, onSelect, onClose }: {
  workspace: WorkspaceRecord
  initialDirectory?: string | undefined
  mount?: SpaceMountRecord | null | undefined
  hostLabel?: string | undefined
  onSelect(path: string): void
  onClose(): void
}) {
  const [directory, setDirectory] = useState(initialDirectory)
  const resourceKey = JSON.stringify([workspace.id, workspace.hostId, workspace.path, mount, directory])
  const [observation, setObservation] = useState<{
    resourceKey: string; entries: WorkspaceDirectoryEntry[] | null; issue: string | null; loading: boolean
  } | null>(null)
  const currentObservation = observation?.resourceKey === resourceKey ? observation : null
  const entries = currentObservation?.entries ?? null
  const issue = currentObservation?.issue ?? null
  const loading = currentObservation?.loading ?? true
  const [revision, setRevision] = useState(0)
  const fullPath = (relativePath: string) => relativePath ? `${workspace.path.replace(/\/+$/, '')}/${relativePath}` : workspace.path
  useEffect(() => {
    const controller = new AbortController()
    setObservation(previous => ({ resourceKey,
      entries: previous?.resourceKey === resourceKey ? previous.entries : null, issue: null, loading: true }))
    void readComposerDirectory(workspace, directory, mount, controller.signal).then(value => {
      if (!controller.signal.aborted) setObservation({ resourceKey, entries: value, issue: null, loading: false })
    }, error => {
      if (!controller.signal.aborted) setObservation(previous => ({ resourceKey,
        entries: previous?.resourceKey === resourceKey ? previous.entries : null,
        issue: presentError(error), loading: false }))
    })
    return () => controller.abort()
  }, [workspace.id, directory, resourceKey, revision])
  return <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}>
    <DocumentOverlayPortal component={Dialog.Portal}>
      <Dialog.Overlay className="confirmation-dialog__overlay dialog-scrim" />
      <Dialog.Content className="confirmation-dialog dialog-surface launcher-file-references">
        <header className="confirmation-dialog__heading"><Dialog.Title className="confirmation-dialog__title">Reference a project file</Dialog.Title>
          <Dialog.Close className="icon-button" aria-label="Close project file picker"><ThemeActionCloseIcon size={14} /></Dialog.Close></header>
        <Dialog.Description className="confirmation-dialog__description">{workspace.name} · {hostLabel ?? workspace.hostId}</Dialog.Description>
        <div className="launcher-file-references__directory"><button type="button" className="icon-button" disabled={!directory || directory === initialDirectory}
          aria-label="Parent directory" onClick={() => setDirectory(directory.split('/').slice(0, -1).join('/'))}><ThemeNavigationBackIcon size={14} /></button>
          <span title={fullPath(directory)}>{directory || workspace.path}</span>
          <button type="button" className="icon-button" aria-label="Refresh project files" onClick={() => setRevision(value => value + 1)}>
            {loading ? <ThemeStatusLoadingIcon size={14} animation="spin" /> : <ThemeActionRefreshIcon size={14} />}</button></div>
        <div className="launcher-file-references__list" aria-busy={loading}>
          {entries?.map(entry => <button type="button" key={entry.path} className="launcher-file-references__entry" data-reference-path={entry.path}
            title={`${entry.name}\n${fullPath(entry.path)}`}
            onClick={() => { if (entry.isDirectory) setDirectory(entry.path); else { onSelect(entry.path); onClose() } }}>
            {entry.isDirectory ? <ThemeObjectFolderIcon size={14} /> : <ThemeObjectFileIcon size={14} />}<span><strong>{entry.name}</strong></span>
          </button>)}
          {entries?.length === 0 ? <p>No files in this directory.</p> : null}
          {loading ? <p role="status">{entries ? 'Refreshing this directory…' : 'Reading this project…'}</p> : null}
          {issue ? <div className="composer-feedback" role="alert"><span>{issue}</span><button type="button" onClick={() => setRevision(value => value + 1)}>Retry</button></div> : null}
        </div>
      </Dialog.Content>
    </DocumentOverlayPortal>
  </Dialog.Root>
}
