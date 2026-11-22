import { useEffect, useState } from 'react'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { NoteResource } from '@agentmux/core/notebook-catalog'
import { api } from '../lib/api'
import { sameNoteResource, useNotebookLibrary } from '../lib/notebook-library'
import { confirmRecallLocation, observeRecallLocation, recallObservedLocation, rememberRecallLocation, type RecallLocation } from '../lib/recall-location-review'

function locationText(resource: NoteResource) {
  return `${resource.hostId} · ${resource.workspacePath}/${resource.path}`
}

function LocationDetails({ location }: { location: RecallLocation }) {
  return <dl style={{ overflowWrap: 'anywhere' }}><dt>Registered</dt><dd><code>{locationText(location.from)}</code></dd>
    <dt>Found</dt><dd><code>{locationText(location.to)}</code></dd></dl>
}

export function RecallOpenLocation({ noteId, resource, active, automatic, onContinue }: {
  noteId: string; resource: NoteResource; active: boolean; automatic: boolean; onContinue?: () => void
}) {
  const original = useNotebookLibrary(state => state.state?.pages[noteId]?.resource)
  const { hostId, workspaceId, workspacePath, path } = resource
  const [result, setResult] = useState<{ key: string; location?: RecallLocation; issue?: string }>()
  const [busy, setBusy] = useState(false), [retry, setRetry] = useState(0)
  const key = JSON.stringify([noteId, hostId, workspaceId, workspacePath, path, original])
  const pending = active && original && !sameNoteResource(original, resource)
  useEffect(() => {
    if (!pending) return
    const controller = new AbortController()
    void observeRecallLocation(noteId, { hostId, workspaceId, workspacePath, path }, controller.signal).then(async location => {
      if (controller.signal.aborted || !location) return
      rememberRecallLocation(location)
      setResult({ key, location })
      if (automatic) {
        try { await confirmRecallLocation(location) }
        catch (error) { if (!controller.signal.aborted) setResult({ key, location, issue: presentError(error) }) }
      }
    }).catch(error => { if (!controller.signal.aborted) setResult({ key, issue: presentError(error) }) })
    return () => controller.abort()
  }, [pending, key, noteId, hostId, workspaceId, workspacePath, path, retry, automatic])
  const visible = pending && result?.key === key ? result : undefined
  if (!visible) return null
  async function confirm(location: RecallLocation) {
    setBusy(true)
    try { await confirmRecallLocation(location); onContinue?.() }
    catch (error) { setResult({ key, location, issue: presentError(error) }) }
    finally { setBusy(false) }
  }
  return <div className="note-knowledge-notice">
    {visible.location ? <>
      <span role="status">File moved</span>{' '}
      <button type="button" className="note-text-button" disabled={busy} onClick={() => void confirm(visible.location!)}>{onContinue ? 'Update location and save' : 'Update location'}</button>
      <details><summary>File locations</summary><LocationDetails location={visible.location} /></details>
    </> : null}
    {visible.issue ? <span role="status">{visible.issue} <button type="button" className="note-text-button" onClick={() => setRetry(value => value + 1)}>Check again</button></span> : null}
  </div>
}

export function RecallLocationReview() {
  const [rows, setRows] = useState<{ title: string; location: RecallLocation }[]>([])
  const [selection, setSelection] = useState<string[]>([])
  const [outcomes, setOutcomes] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false), [ready, setReady] = useState(false), [issue, setIssue] = useState<string>()
  async function inspect() {
    setBusy(true); setIssue(undefined)
    try {
      const library = await api.notebooks.readLibrary()
      const snapshot = await api.notebooks.graph({})
      const current = await api.notebooks.readLibrary()
      if (!library.libraryId || current.libraryId !== library.libraryId || snapshot.catalog.revision !== current.state.revision)
        throw new Error('The original Recall library changed while checking file locations.')
      const rows = snapshot.graph.observations.flatMap(receipt => {
        const location = recallObservedLocation(library.libraryId, receipt)
        return location ? [{ location, title: snapshot.catalog.pages[location.noteId]?.title ?? location.noteId }] : []
      })
      setRows(rows); setSelection(rows.map(row => row.location.noteId)); setOutcomes({}); setReady(true)
      if (snapshot.graph.observations.some(original => original.status !== 'read'))
        setIssue('Some original files could not be confirmed. Check those locations separately.')
    } catch (error) { setIssue(presentError(error)) }
    finally { setBusy(false) }
  }
  async function confirmChecked() {
    setBusy(true)
    for (const { location } of rows.filter(row => selection.includes(row.location.noteId) && !outcomes[row.location.noteId])) {
      try { await confirmRecallLocation(location); setOutcomes(current => ({ ...current, [location.noteId]: 'Updated' })) }
      catch (error) { setOutcomes(current => ({ ...current, [location.noteId]: presentError(error) })) }
    }
    setBusy(false)
  }
  return <details className="survey-relation-notice">
    <summary>Review file locations</summary>
    <button type="button" className="note-text-button" disabled={busy} onClick={() => void inspect()}>{ready ? 'Check again' : 'Find moved notes'}</button>
    {issue && <p role="status">{issue}</p>}
    {ready && !rows.length && <p role="status">No file moves confirmed in this check.</p>}
    {rows.length ? <>
      <button type="button" className="note-text-button" disabled={busy || !selection.some(id => !outcomes[id])} onClick={() => void confirmChecked()}>Update selected locations</button>
      <ul style={{ overflowY: 'auto', maxHeight: 'min(22rem, 34vh)' }}>{rows.map(({ location, title }) => <li key={location.noteId}>
        <label><input type="checkbox" checked={selection.includes(location.noteId)} disabled={busy || !!outcomes[location.noteId]}
          onChange={event => setSelection(ids => event.target.checked ? [...ids, location.noteId] : ids.filter(id => id !== location.noteId))} /> {title}</label>
        {outcomes[location.noteId] && <span role="status">{outcomes[location.noteId]}</span>}
        <details><summary>File locations</summary><LocationDetails location={location} /></details>
      </li>)}</ul>
    </> : null}
  </details>
}
