import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { Switch, TextInput } from '@agentmux/client-ui/input'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { ContextSource, UserContextParamsMap, UserContextResultMap } from '@agentmux/core'
import { SettingsRefreshButton, useSettingsObservation, useSettingsObservationActive } from '../SettingsObservation'
import { api } from '../../../lib/api'
import { sourceKey } from '../../../lib/context-source'

type Status = UserContextResultMap['context.media-archive']
type Draft = { enabled: boolean; quota: string; revision: number }
const MiB = 1024 * 1024
const labels = { off: 'Off', running: 'Archiving…', idle: 'Idle', full: 'Space limit reached', error: 'Archive interrupted' }

function size(bytes: number) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < MiB) return +(bytes / 1024).toFixed(1) + ' KiB'
  return +(bytes / MiB).toFixed(1) + ' MiB'
}

export function SourceMediaArchive({ source, available, close }: {
  source: ContextSource; available: boolean; close(): void
}) {
  const panel = useRef<HTMLDivElement>(null)
  const [inView, setInView] = useState(true)
  const [saved, show] = useState<Status>()
  const [draft, edit] = useState<Draft>()
  const [readError, failRead] = useState<string>()
  const [actionError, failAction] = useState<string>()
  const [pending, setPending] = useState<'save' | 'rescan'>()
  const writing = useRef(false)
  const version = useRef(0)
  const key = sourceKey(source)
  useEffect(() => {
    if (!panel.current || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(entries => setInView(!!entries.at(-1)?.isIntersecting))
    observer.observe(panel.current)
    return () => observer.disconnect()
  }, [])

  // Read only while the panel is visible. A fresh source projection must not
  // restart this timer or discard edits. A late read cannot undo a write.
  const observe = useCallback(async (signal: AbortSignal) => {
    if (writing.current) return
    const current = version.current
    try {
      const status = await api.userContext.call('context.media-archive', { source })
      if (signal.aborted || current !== version.current) return
      show(status)
      failRead(undefined)
    } catch (error) {
      if (!signal.aborted && current === version.current) failRead(presentError(error) || 'Could not read archive status.')
    }
  }, [key, available])
  const { reading, refresh } = useSettingsObservation(useSettingsObservationActive(inView), observe)

  const enabled = draft?.enabled ?? saved?.enabled ?? false
  const quota = draft?.quota ?? (saved ? String(saved.quotaBytes / MiB) : '')
  const quotaBytes = Math.round(Number(quota) * MiB)
  const invalid = !Number.isSafeInteger(quotaBytes) || Number(quota) < 1
  const changed = !!draft && draft.revision !== saved?.revision
  const dirty = !!draft && (enabled !== saved?.enabled || quotaBytes !== saved?.quotaBytes)
  const busy = !!pending
  function update(next: Partial<Pick<Draft, 'enabled' | 'quota'>>) {
    if (!saved || busy) return
    const value = { enabled, quota, revision: saved.revision, ...next }
    edit(value.enabled === saved.enabled && value.quota === String(saved.quotaBytes / MiB) ? undefined : value)
    failAction(undefined)
  }
  async function apply(operation: 'save' | 'rescan') {
    if (!saved || !available || writing.current || changed) return
    const request: UserContextParamsMap['context.media-archive'] = operation === 'save'
      ? { source, update: { enabled, quotaBytes, expectedRevision: saved.revision } }
      : { source, rescan: true }
    version.current++
    writing.current = true
    setPending(operation)
    failAction(undefined)
    try {
      const status = await api.userContext.call('context.media-archive', request)
      show(status)
      failRead(undefined)
      edit(undefined)
    } catch (error) {
      failAction(presentError(error) || 'Could not confirm the change. Refresh status to check.')
    } finally {
      writing.current = false
      setPending(undefined)
    }
  }

  return <div className="context-detail" data-media-archive ref={panel}>
    <div className="context-line">
      <h3>Archive original images and videos</h3>
      {saved && <Switch checked={enabled} disabled={!available || busy || changed} aria-label="Archive original images and videos"
        onChange={() => update({ enabled: !enabled })} />}
    </div>
    <p>Save originals from past and newly collected messages on this Host. Pausing the source turns off archiving.
      Turning off archiving keeps your files. Switching to details only or withdrawing a message removes its archived media.</p>
    {!available && <p>Enable this source and keep full messages to turn on archiving.</p>}
    {saved ? <div className="context-line">
      <div role="status">
        <strong>{readError ? 'Status unavailable' : labels[saved.state]}</strong>
        <div>{readError && 'Last known usage · '}{saved.count} {saved.count === 1 ? 'file' : 'files'} · {size(saved.usedBytes)} of {size(saved.quotaBytes)} used</div>
      </div>
      <label>Space limit (MiB)
        <TextInput type="number" min={1} step="any" aria-label="Space limit (MiB)" disabled={busy || changed || !available}
          aria-invalid={invalid} value={quota} onChange={event => update({ quota: event.target.value })} />
      </label>
    </div> : !readError && <p role="status">Reading archive status…</p>}
    {saved && invalid && <p role="alert">Enter a space limit of at least 1 MiB within the supported range.</p>}
    {saved && !invalid && !saved.issue && quotaBytes < saved.usedBytes
      ? <p>The limit is below current usage. Existing files stay on this Host. Raise the limit to archive more.</p>
      : saved?.state === 'full' && !saved.issue && !readError && <p>Raise the limit to archive more files.</p>}
    {!readError && saved?.issue && <p role="alert">{saved.issue}</p>}
    {readError && <p role="alert">{readError}</p>}
    {actionError && <p role="alert">{actionError}</p>}
    {pending && <p role="status">{pending === 'save' ? 'Saving archive settings…' : 'Requesting a rescan…'}</p>}
    {changed && <p role="alert">Archive settings changed elsewhere. Review the latest settings before editing again.</p>}
    <div className="context-actions">
      {saved && available && <Button variant="primary" disabled={busy || invalid || !dirty || changed}
        onClick={() => void apply('save')}>Save archive settings</Button>}
      {changed && <Button onClick={() => { edit(undefined); failAction(undefined) }}>Use saved settings</Button>}
      {saved?.enabled && available && <Button disabled={busy || changed || dirty || saved.state === 'running'}
        onClick={() => void apply('rescan')}>Rescan history</Button>}
      <SettingsRefreshButton label="Refresh status" reading={reading || busy} onRefresh={refresh} />
      <Button disabled={busy} onClick={close}>Close</Button>
    </div>
  </div>
}
