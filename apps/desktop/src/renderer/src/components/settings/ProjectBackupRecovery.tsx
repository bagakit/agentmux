import { Button } from '@agentmux/client-ui/components/Button'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useEffect, useRef, useState } from 'react'
import type { SshHostConfig } from '../../../../shared/contracts'
import type { ProjectBackupItem, ProjectBackupPreview, ProjectBackupSummary } from '../../../../shared/project-backup'
import { api } from '../../lib/api'
import { recoverBackupItem, recoveryAction, type RecoveryAction } from '../../lib/project-backup-recovery'
import { fileNavigationSelection, useAppStore } from '../../store'
import { awaitDesktopPresentation, readDesktopOverlays } from '../../lib/desktop-presentation'
import './host-project-migration.css'
import './project-backup-recovery.css'

const Disclosure = semanticIconComponent('navigation.disclosure')
const Down = semanticIconComponent('navigation.down')
type Props = {
  target: SshHostConfig
  active: boolean
  onClose?: (() => void) | undefined
}

export function ProjectBackupRecovery({ target, active, onClose }: Props) {
  const [expanded, setExpanded] = useState(false)
  return (
    <section className="host-migration">
      <button
        type="button"
        className="host-migration__toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        {expanded ? <Down size={13} /> : <Disclosure size={13} />}Workface backups
      </button>
      {active && expanded && (
        <BackupBrowser key={JSON.stringify([target.id, target.runtimeId])} target={target} onClose={onClose} />
      )}
    </section>
  )
}

function BackupBrowser({ target, onClose }: Omit<Props, 'active'>) {
  const [list, setList] = useState<ProjectBackupSummary[]>([])
  const [preview, setPreview] = useState<ProjectBackupPreview>()
  const [pending, setPending] = useState(true)
  const [issue, setIssue] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const [row, setRow] = useState<string>()
  const sequence = useRef(0)
  const reading = useRef(false)
  const hostId = target.id,
    runtimeId = target.runtimeId!
  async function read(digest?: string) {
    const token = ++sequence.current
    setRow(digest)
    setPending(true)
    setIssue(undefined)
    setNotice(undefined)
    try {
      const result = await api.workspaces.projectBackups({ hostId, runtimeId, ...(digest ? { digest } : {}) })
      if (token !== sequence.current) return
      if (Array.isArray(result)) {
        setList(result)
        setPreview(undefined)
      } else if (result.digest === digest) {
        setPreview(result)
        setRow(undefined)
      } else throw Error('Backup changed. Check again.')
    } catch (e) {
      if (token === sequence.current) setIssue(presentError(e))
    } finally {
      if (token === sequence.current) setPending(false)
    }
  }
  useEffect(() => {
    void read()
    return () => {
      sequence.current++
    }
  }, [hostId, runtimeId])
  async function restore(item: ProjectBackupItem, action: RecoveryAction) {
    if (reading.current || pending || !preview) return
    reading.current = true
    const token = ++sequence.current
    let handedOff = false
    setRow(item.id)
    setPending(true)
    setIssue(undefined)
    setNotice(undefined)
    try {
      // Recheck the selected immutable backup before revealing any view.
      const result = await api.workspaces.projectBackups({ hostId, runtimeId, digest: preview.digest })
      if (token !== sequence.current) return
      if (Array.isArray(result) || result.digest !== preview.digest) throw Error('Backup changed. Check again.')
      const selected = result.items.find((row) => row.id === item.id)
      if (!selected) throw Error('This view is no longer available in the selected backup.')
      // Settings owns navigation until the overlay closes. The verified action
      // then belongs to the workbench, even when closing unmounts this panel.
      if (onClose) {
        const before = fileNavigationSelection(useAppStore.getState())
        handedOff = true
        onClose()
        await awaitDesktopPresentation(() => !readDesktopOverlays().settings)
        if (readDesktopOverlays().settings || before !== fileNavigationSelection(useAppStore.getState()))
          throw new Error('The destination changed. Open Workface backups to try again.')
      }
      await recoverBackupItem(target, result.source, selected, action, () => handedOff || token === sequence.current)
      if (!handedOff && token === sequence.current) setNotice('Opened in the workbench. The backup is unchanged.')
    } catch (e) {
      if (handedOff) useAppStore.getState().reportError(e, { kind: 'indeterminate' })
      else if (token === sequence.current) setIssue(presentError(e))
    } finally {
      reading.current = false
      if (token === sequence.current) setPending(false)
    }
  }
  const version = preview && list.find((entry) => entry.digest === preview.digest)
  const feedback = issue ? (
    <p role="alert">{issue}</p>
  ) : pending ? (
    <p role="status">{preview && row ? 'Opening selection…' : 'Checking backups…'}</p>
  ) : (
    notice && <p role="status">{notice}</p>
  )
  return (
    <div className="host-migration__content project-backups">
      <div className="project-backups__header">
        <strong>{preview ? preview.source.label : 'Saved on this Mac'}</strong>
        <Button disabled={pending} onClick={() => void read()}>
          {preview ? 'All backups' : 'Refresh'}
        </Button>
      </div>
      {version && (
        <small>
          {new Date(version.savedAt).toLocaleString()} · {version.digest.slice(0, 8)}
        </small>
      )}
      {!row && feedback}
      {preview ? (
        <BackupSelection
          preview={preview}
          target={target}
          disabled={pending}
          restore={restore}
          row={row}
          feedback={feedback}
        />
      ) : !list.length ? (
        !pending && !issue && <p>No backups yet. Migrating a project saves its original views here.</p>
      ) : (
        <ul>
          {list.map((item) => (
            <li key={item.digest}>
              <div>
                <strong>{new Date(item.savedAt).toLocaleString()}</strong>
                <Button disabled={pending} onClick={() => void read(item.digest)}>
                  Preview
                </Button>
              </div>
              <small>
                {Math.ceil(item.bytes / 1024)} KB · {item.digest.slice(0, 8)}
              </small>
              {row === item.digest && feedback}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function BackupSelection({
  preview,
  target,
  disabled,
  restore,
  row,
  feedback
}: {
  preview: ProjectBackupPreview
  target: SshHostConfig
  row: string | undefined
  feedback: React.ReactNode
  disabled: boolean
  restore: (item: ProjectBackupItem, action: RecoveryAction) => Promise<void>
}) {
  const config = useAppStore((s) => s.config),
    sessions = useAppStore((s) => s.sessions)
  const tabs = useAppStore((s) => s.tabs),
    layouts = useAppStore((s) => s.layouts)
  return (
    <>
      <small>
        {preview.source.id} · {preview.projectCount} {preview.projectCount === 1 ? 'project' : 'projects'} ·{' '}
        {preview.tabCount} {preview.tabCount === 1 ? 'tab' : 'tabs'}
      </small>
      <p>
        Current tabs and edits stay open. Copies go to <strong>{target.label}</strong> ({target.id}). Sessions stay on the
        original device. Drafts remain unsent.
      </p>
      {preview.queuedCount > 0 && <small>Queued input stays in the backup.</small>}
      {!preview.items.length ? (
        <p>No saved views or drafts in this backup.</p>
      ) : (
        <ul>
          {preview.items.map((item) => {
            const action = recoveryAction({ config, sessions, tabs, layouts }, target, preview.source, item)
            return (
              <li key={item.id}>
                <div>
                  <strong>{item.title}</strong>
                  {action && (
                    <Button disabled={disabled} onClick={() => void restore(item, action)}>
                      {action.label}
                    </Button>
                  )}
                </div>
                <small>
                  {item.kind} · {item.workspacePath}
                </small>
                {row === item.id && feedback}
                {item.content !== undefined && (
                  <details>
                    <summary>Preview draft</summary>
                    <pre>{item.content}</pre>
                  </details>
                )}
                {!action && (
                  <small>
                    {item.kind === 'terminal' || item.kind === 'agent' || item.kind === 'view'
                      ? 'Original view unavailable. No new session will start.'
                      : 'Open or migrate the matching folder to use this copy.'}
                  </small>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </>
  )
}
