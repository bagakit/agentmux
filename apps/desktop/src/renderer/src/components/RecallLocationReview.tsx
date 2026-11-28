import { useEffect, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { NoteResource, NotebookPage, NotebookState } from '@agentmux/core/notebook-catalog'
import type { NoteFileIdentityReview } from '@agentmux/core/notebook-observation'
import { api } from '../lib/api'
import { prepareRecallAdoption } from '../lib/recall-file-copy'
import { NotebookOperationIssue, useNotebookOperation } from './NotebookOperation'
import { sameNoteResource, useNotebookLibrary } from '../lib/notebook-library'
import { confirmRecallLocation, confirmRecallLocations, observeRecallLocation, recallObservedLocation, rememberRecallLocation, type RecallLocation } from '../lib/recall-location-review'

function locationText(resource: NoteResource) {
  return `${resource.hostId} · ${resource.workspacePath}/${resource.path}`
}

function LocationDetails({ location }: { location: RecallLocation }) {
  return <dl className="recall-file-paths"><dt>Registered</dt><dd><code>{locationText(location.from)}</code></dd>
    <dt>Found</dt><dd><code>{locationText(location.to)}</code></dd></dl>
}

function IdentityConflict({ libraryId, page, group, onAdopted }: {
  libraryId: string; page: NotebookPage; group: NoteFileIdentityReview['conflicts'][number]; onAdopted?: () => void
}) {
  const adoption = useNotebookOperation()
  return <>
    <span className="recall-identity-hint">{group.possibleCopy ? 'Possible copy' : 'Duplicate ID'}</span>
    <ul>{group.files.map(file => {
      const registered = group.registered && sameNoteResource(group.registered, file.resource)
      return <li className="recall-identity-file" key={locationText(file.resource)}>
        <span>{registered ? 'Registered Note' : 'Conflicting file'}</span>
        <code>{locationText(file.resource)}</code>
        {registered ? null : <Button disabled={adoption.busy || Boolean(adoption.pending)}
          onClick={() => void adoption.run(prepareRecallAdoption(libraryId, page, { noteId: group.noteId, ...file }), onAdopted)}>Add as new Note</Button>}
      </li>
    })}</ul>
    <NotebookOperationIssue operation={adoption} />
  </>
}

export function RecallOpenLocation({ noteId, resource, active, automatic, onContinue }: {
  noteId: string; resource: NoteResource; active: boolean; automatic: boolean; onContinue?: () => void
}) {
  const page = useNotebookLibrary(state => state.state?.pages[noteId])
  const review = useNotebookLibrary(state => state.fileReview?.catalog === state.state ? state.fileReview : undefined)
  const conflict = active && page && review?.identities.conflicts.find(group => group.noteId === noteId)
  const original = page?.resource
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
  if (!visible && !conflict) return null
  async function confirm(location: RecallLocation) {
    setBusy(true)
    try { await confirmRecallLocation(location); onContinue?.() }
    catch (error) { setResult({ key, location, issue: presentError(error) }) }
    finally { setBusy(false) }
  }
  return <div className="note-knowledge-notice">
    {conflict && page && review ? <details className="recall-identity-conflicts">
      <summary>Another file uses this Note ID</summary>
      <IdentityConflict libraryId={review.libraryId} page={page} group={conflict} />
    </details> : null}
    {visible?.location ? <>
      <div className="recall-location-actions">
        <span role="status">Reading from the new location</span>
        <Button variant="primary" disabled={busy} onClick={() => void confirm(visible.location!)}>{onContinue ? 'Update location and save' : 'Update location'}</Button>
      </div>
      <details><summary>File locations</summary><LocationDetails location={visible.location} /></details>
    </> : null}
    {visible?.issue ? <span role="status">{visible.issue} <button type="button" className="note-text-button" onClick={() => setRetry(value => value + 1)}>Check again</button></span> : null}
  </div>
}

export function RecallLocationReview() {
  const [review, setReview] = useState<{ libraryId: string; catalog: NotebookState; identities: NoteFileIdentityReview }>()
  const [rows, setRows] = useState<{ title: string; location: RecallLocation }[]>([])
  const [selection, setSelection] = useState<string[]>([])
  const [outcomes, setOutcomes] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false), [ready, setReady] = useState(false), [issue, setIssue] = useState<string>()
  async function inspect() {
    setBusy(true); setIssue(undefined)
    try {
      const currentCatalog = useNotebookLibrary.getState().state
      const snapshot = await api.notebooks.graph({ reviewFileIdentities: true })
      const identities = snapshot.graph.fileIdentities, libraryId = identities?.libraryId
      if (!libraryId || !identities || useNotebookLibrary.getState().state !== currentCatalog)
        throw new Error('The original Recall library changed while checking file locations.')
      const rows = snapshot.graph.observations.flatMap(receipt => {
        const location = recallObservedLocation(libraryId, receipt)
        return location ? [{ location, title: snapshot.catalog.pages[location.noteId]?.title ?? location.noteId }] : []
      })
      const review = { libraryId, catalog: snapshot.catalog, identities }
      setReview(review)
      useNotebookLibrary.setState({ state: snapshot.catalog, fileReview: review })
      setRows(rows); setSelection(rows.map(row => row.location.noteId)); setOutcomes({}); setReady(true)
      if (snapshot.graph.observations.some(original => original.status !== 'read'))
        setIssue('Some original files could not be confirmed. Check those locations separately.')
    } catch (error) { setIssue(presentError(error)) }
    finally { setBusy(false) }
  }
  async function confirmChecked() {
    setBusy(true)
    const selected = rows.filter(row => selection.includes(row.location.noteId) && !outcomes[row.location.noteId]).map(row => row.location)
    try {
      await confirmRecallLocations(selected)
      setOutcomes(current => ({ ...current, ...Object.fromEntries(selected.map(location => [location.noteId, 'Updated'])) }))
      setIssue(undefined)
    } catch (error) { setIssue(presentError(error)) }
    finally { setBusy(false) }
  }
  const needsAttention = Boolean(issue || review?.identities.coverage === 'partial' || review?.identities.conflicts.length || rows.some(row => !outcomes[row.location.noteId]))
  return <details className="recall-file-review">
    <summary>Review files across Recall{needsAttention ? <span className="recall-file-review-attention" role="status">Needs attention</span> : null}</summary>
    <div className="recall-location-actions">
      {rows.length ? <Button variant="primary" disabled={busy || !selection.some(id => !outcomes[id])}
        onClick={() => void confirmChecked()}>Update selected locations</Button> : null}
      <Button disabled={busy} onClick={() => void inspect()}>{ready ? 'Check again' : 'Find moves and ID conflicts'}</Button>
    </div>
    {issue && <p role="status">{issue}</p>}
    {ready && !rows.length && !review?.identities.conflicts.length && <p role="status">No moves or ID conflicts found in the files checked.</p>}
    {review?.identities.coverage === 'partial' && <p role="status">Some directories could not be fully checked.</p>}
    {rows.length ? <>
      <ul className="recall-file-review__moves">{rows.map(({ location, title }) => <li key={location.noteId}>
        <label><input type="checkbox" checked={selection.includes(location.noteId)} disabled={busy || !!outcomes[location.noteId]}
          onChange={event => setSelection(ids => event.target.checked ? [...ids, location.noteId] : ids.filter(id => id !== location.noteId))} /> {title}</label>
        {outcomes[location.noteId] && <span role="status">{outcomes[location.noteId]}</span>}
        <details><summary>File locations</summary><LocationDetails location={location} /></details>
      </li>)}</ul>
    </> : null}
    {review?.identities.conflicts.length ? <ul className="recall-identity-conflicts">
      {review.identities.conflicts.map(group => {
        const page = review.catalog.pages[group.noteId]
        return page ? <li key={group.noteId}>
          <strong>{page.title}</strong>
          <IdentityConflict libraryId={review.libraryId} page={page} group={group} onAdopted={() => void inspect()} />
        </li> : null
      })}
    </ul> : null}
  </details>
}
