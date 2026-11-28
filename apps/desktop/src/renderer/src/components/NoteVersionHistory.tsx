import { noteHistoryCoreTarget, readNoteFileHistory, originalMainNoteHistory } from '../lib/note-history-source'
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { parseFileHistoryResult } from '@agentmux/core/files'
import type { NoteHistoryEntry, NoteHistorySnapshot } from '@agentmux/core/note-history'
import type { NotebookActor } from '@agentmux/core/notebook-catalog'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useAppStore } from '../store'
import { api } from '../lib/api'
import { MONACO_THEME_ID } from '../lib/monaco-theme'
import { summarizeNoteVersion, type NoteVersionSummary } from '../lib/note-version-summary'
import type { NoteHistoryTarget } from '../lib/note-history-target'
import type { NoteHistorySelection } from '../../../shared/note-file-editing'

const ReadonlyDiffEditor = lazy(() => import('./ReadonlyDiffEditor').then(module => ({ default: module.ReadonlyDiffEditor })))
const DisclosureIcon = semanticIconComponent('navigation.disclosure')
const PreviousIcon = semanticIconComponent('navigation.previous')
const NextIcon = semanticIconComponent('navigation.next')
const HistoryIcon = semanticIconComponent('object.history')
const RefreshIcon = semanticIconComponent('action.refresh')
type Timeline = { target: NoteHistoryTarget; entries: NoteHistoryEntry[]; saved?: { content: string; revision: string }; hasMore: boolean; reason?: string; readOnly?: true }
type Preview = { target: NoteHistoryTarget; entry: NoteHistoryEntry & { content: string | null; beforeContent: string | null }; summary: NoteVersionSummary; readOnly?: true }
const summaryBatchSize = 4
const statusLabel = { committed: 'Saved', prepared: 'Awaiting confirmation', unconfirmed: 'Unconfirmed', 'not-applied': 'Not applied' }
function operationLabel(entry: NoteHistoryEntry) {
  if (entry.operation === 'delete') return entry.status === 'committed' ? 'File deleted' : 'File deletion'
  if (entry.operation === 'edit') return entry.status === 'committed' && entry.baseRevision === null ? 'New note' : 'Edit'
  return entry.operation === 'restore' ? 'Full restore' : 'Activity undo'
}
function canUndoActivity(entries: NoteHistoryEntry[]) {
  return entries.every(entry => entry.status === 'committed' && entry.operation === 'edit')
}
function undoScope(timeline: Timeline, entries: NoteHistoryEntry[]) {
  const partial = timeline.reason || timeline.hasMore && entries[0]?.batchId === timeline.entries.at(-1)?.batchId
  const newest = entries[0]!.sequence, oldest = entries.at(-1)!.sequence
  const contiguous = entries.every((entry, index) => entry.sequence === newest - index)
  const versions = entries.length === 1 ? `version ${newest}` : contiguous ? `versions ${oldest}–${newest}` : `${entries.length} edits ending at version ${newest}`
  const scope = partial ? `Entire activity, including any outside this list. Loaded: ${versions}.` : `Undo ${versions}.`
  return entries.some(entry => entry.baseRevision === null) ? scope + ' Keep the file and title. Start from an empty body.' : scope
}
function describeVersion(entry: Preview['entry']): NoteVersionSummary {
  try { return summarizeNoteVersion(entry) }
  catch { return { headline: 'Text comparison unavailable', changes: [] } }
}
function EventTime({ at, timeOnly = false }: { at: number; timeOnly?: boolean }) {
  const date = new Date(at)
  return Number.isFinite(date.getTime()) ? <time dateTime={date.toISOString()}>{timeOnly ? date.toLocaleTimeString() : date.toLocaleString()}</time>
    : <span>Time unavailable</span>
}

function positionKey(state: ReturnType<typeof useAppStore.getState>, tabId: string, regionId: string): string {
  const tab = state.tabs[tabId], file = tab?.regions[regionId]
  const workspace = file?.kind === 'file' ? state.config?.workspaces.find(item => item.id === file.workspaceId) : undefined
  return JSON.stringify([tab?.space, file?.kind, file?.kind === 'file' ? [file.workspaceId, file.path] : null, workspace?.hostId, workspace?.path, file?.kind === 'file' ? state.documents[file.workspaceId + '\0' + file.path]?.readSource : null])
}

/** A readonly history window. All writes remain in the original document/save owner. */
export function NoteVersionHistory({ tabId, regionId, noteId, active }: { tabId: string; regionId: string; noteId: string; active: boolean }) {
  const position = useAppStore(state => positionKey(state, tabId, regionId)), agentNames = useAppStore(state => state.agentNames)
  const file = useAppStore(state => state.tabs[tabId]?.regions[regionId])
  const document = useAppStore(state => file?.kind === 'file' ? state.documents[file.workspaceId + '\0' + file.path] : undefined)
  const legacy = useAppStore(state => file?.kind === 'file' ? document?.legacyMainNote ?? state.legacyMainNoteReferences[file.workspaceId + '\0' + file.path] : undefined)
  const [origin, setOrigin] = useState<'source' | 'main'>('source')
  const originalMain = Boolean(document?.readSource && origin === 'main')
  const [refresh, setRefresh] = useState(0)
  const [timeline, setTimeline] = useState<Timeline | null>(null), [preview, setPreview] = useState<Preview | null>(null)
  const [selected, setSelected] = useState<NoteHistoryEntry | null>(null)
  const [summaries, setSummaries] = useState(new Map<string, Pick<NoteVersionSummary, 'headline'> & Pick<NoteHistoryEntry, 'status'>>())
  const [compareSaved, setCompareSaved] = useState(false)
  const [summarizing, setSummarizing] = useState(false)
  const [loading, setLoading] = useState(false), [previewing, setPreviewing] = useState<string | null>(null)
  const [issue, setIssue] = useState<string | null>(null), [previewIssue, setPreviewIssue] = useState<string | null>(null)
  const [action, setAction] = useState<NoteHistorySelection | null>(null), [working, setWorking] = useState(false)
  const epoch = useRef(0), readRequest = useRef(0), previewRequest = useRef(0), running = useRef<number | null>(null)
  const activityOpener = useRef<HTMLButtonElement | null>(null), backButton = useRef<HTMLButtonElement | null>(null), restoreActivityFocus = useRef(false)
  const confirmationPanel = useRef<HTMLElement | null>(null)
  const actionOpener = useRef<HTMLButtonElement | null>(null)
  const shown = useRef(false); shown.current = active
  const current = (ticket: number) => epoch.current === ticket && shown.current && positionKey(useAppStore.getState(), tabId, regionId) === position
  function checkedHistory(target: NoteHistoryTarget, value: Awaited<ReturnType<typeof api.files.historyPublic>>, params: { before?: number; eventId?: string; includeContent?: boolean } = {}): NoteHistorySnapshot {
    const read = parseFileHistoryResult(value, { ...noteHistoryCoreTarget(target), ...params, limit: 50 }).result
    if (read.status === 'unknown') throw Error(read.message)
    return read
  }
  useEffect(() => {
    const ticket = ++epoch.current
    ++readRequest.current; ++previewRequest.current
    running.current = null; setWorking(false)
    setSummaries(new Map()); setSummarizing(false)
    restoreActivityFocus.current = false; activityOpener.current = null
    setLoading(false); setPreviewing(null); setPreview(null); setSelected(null); setAction(null); setIssue(null); setPreviewIssue(null); setTimeline(null)
    if (active) {
      setLoading(true)
      void (async () => {
        try {
          if (originalMain && !legacy) throw Error('No original Main reference is available for this Source document.')
          const original = originalMain
            ? { target: await originalMainNoteHistory(useAppStore.getState(), legacy!), readOnly: true as const }
            : await useAppStore.getState().inspectNoteHistory(tabId, regionId, noteId)
          if (!current(ticket)) return
          const value = await readNoteFileHistory(original.target, { limit: 50 })
          if (!current(ticket)) return
          const result = checkedHistory(original.target, value)
          setTimeline({ target: original.target, entries: result.entries, hasMore: result.hasMore, ...('document' in original ? { saved: { content: original.document.content, revision: original.document.revision } } : { readOnly: true }), ...(result.status === 'unconfirmed' ? { reason: result.reason } : {}) })
        } catch (error) { if (current(ticket)) setIssue(presentError(error)) }
        finally { if (current(ticket)) setLoading(false) }
      })()
    }
    return () => { ++epoch.current; ++previewRequest.current }
  }, [tabId, regionId, noteId, position, active, refresh, originalMain, legacy])
  useEffect(() => {
    if (!active) { restoreActivityFocus.current = false; return }
    if (selected) {
      const nav = backButton.current?.parentElement
      if (!nav?.contains(nav.ownerDocument.activeElement)) backButton.current?.focus()
    }
    else if (restoreActivityFocus.current) {
      restoreActivityFocus.current = false
      const row = activityOpener.current
      if (row?.isConnected) {
        const group = row.closest('details')
        if (group) group.open = true
        row.focus()
      }
    }
  }, [selected, active])
  useEffect(() => { if (active && action) confirmationPanel.current?.focus() }, [action, active])
  const activities = useMemo(() => {
    const groups = new Map<string, NoteHistoryEntry[]>()
    for (const row of timeline?.entries ?? []) {
      const status = summaries.get(row.eventId)?.status
      const entry = status && status !== row.status ? { ...row, status } : row
      const group = groups.get(entry.batchId) ?? []; group.push(entry); groups.set(entry.batchId, group)
    }
    return [...groups.entries()]
  }, [timeline, summaries])
  function author(actor: NotebookActor | null) {
    if (!actor) return <span className="note-version-history__author">Unknown author</span>
    return <span className="note-version-history__author" title={`${actor.kind} · ${actor.id}`}>{actor.kind === 'agent' ? agentNames[actor.id] ? `Agent · ${agentNames[actor.id]}` : 'Agent' : actor.kind === 'device' ? 'Person on device' : 'Person'}</span>
  }
  async function older() {
    if (!timeline || loading || !active) return
    const ticket = epoch.current, request = ++readRequest.current, held = timeline
    const before = held.entries.at(-1)?.sequence
    if (before === undefined) return
    setLoading(true); setIssue(null)
    try {
      const value = await readNoteFileHistory(held.target, { before, limit: 50 })
      if (!current(ticket) || readRequest.current !== request) return
      const result = checkedHistory(held.target, value, { before })
      const existing = new Set(held.entries.map(entry => entry.eventId))
      setTimeline({ ...held, entries: [...held.entries, ...result.entries.filter(entry => !existing.has(entry.eventId))], hasMore: result.hasMore,
        ...(result.status === 'unconfirmed' ? { reason: result.reason } : held.reason ? { reason: held.reason } : {}) })
    } catch (error) { if (current(ticket) && readRequest.current === request) setIssue(presentError(error)) }
    finally { if (current(ticket) && readRequest.current === request) setLoading(false) }
  }
  async function readVersion(target: NoteHistoryTarget, entry: NoteHistoryEntry) {
    const params = { eventId: entry.eventId, includeContent: true }
    const value = await readNoteFileHistory(target, { ...params, limit: 50 })
    const result = checkedHistory(target, value, params), original = result.entries.find(item => item.eventId === entry.eventId)
    if (result.status !== 'read' || !original || original.content === undefined || original.beforeContent === undefined) throw Error(result.status === 'unconfirmed' ? result.reason : 'This original saved version is unavailable. Its history and your current draft are kept.')
    if (original.batchId !== entry.batchId || original.sequence !== entry.sequence || original.operation !== entry.operation ||
        original.baseRevision !== entry.baseRevision || original.revision !== entry.revision) {
      throw Error('This version no longer matches the history list. Refresh history to review it again.')
    }
    return { ...original, content: original.content, beforeContent: original.beforeContent }
  }
  // The index is metadata only. Keep excerpts out of storage and retain just
  // a headline per requested row, even when paging through long histories.
  const next = useMemo(() => {
    const rows: NoteHistoryEntry[] = []
    for (const entry of timeline?.entries ?? []) {
      if (!summaries.has(entry.eventId)) rows.push(entry)
      if (rows.length === summaryBatchSize) break
    }
    return rows
  }, [timeline, summaries])
  async function summarizeNext() {
    if (!timeline || summarizing || !active || working) return
    const ticket = epoch.current, request = ++previewRequest.current
    setSummarizing(true)
    for (const entry of next) {
      let headline: string, status = entry.status
      try {
        const original = await readVersion(timeline.target, entry)
        if (!current(ticket) || previewRequest.current !== request) return
        headline = describeVersion(original).headline
        status = original.status
      } catch {
        if (!current(ticket) || previewRequest.current !== request) return
        headline = 'Summary unavailable · Open to retry'
      }
      setSummaries(previous => new Map(previous).set(entry.eventId, { headline, status }))
    }
    setSummarizing(false)
  }
  async function showVersion(entry: NoteHistoryEntry) {
    if (!timeline || !active || working || running.current !== null) return
    const ticket = epoch.current, request = ++previewRequest.current, target = timeline.target
    restoreActivityFocus.current = false
    setSummarizing(false)
    if (!selected) setCompareSaved(false)
    setSelected(entry); setPreview(null); setPreviewIssue(null); setPreviewing(entry.eventId); setAction(null)
    try {
      const original = await readVersion(target, entry)
      if (!current(ticket) || previewRequest.current !== request) return
      const summary = describeVersion(original)
      setSummaries(previous => new Map(previous).set(entry.eventId, { headline: summary.headline, status: original.status }))
      setPreview({ target, entry: original, summary, ...(timeline.readOnly ? { readOnly: true } : {}) })
    } catch (error) { if (current(ticket) && previewRequest.current === request) setPreviewIssue(presentError(error)) }
    finally { if (current(ticket) && previewRequest.current === request) setPreviewing(null) }
  }
  function backToActivities() {
    if (!active || working || running.current !== null) return
    ++previewRequest.current
    restoreActivityFocus.current = true
    setSelected(null); setPreview(null); setPreviewIssue(null); setPreviewing(null); setAction(null)
  }
  function confirmSelection(selection: NoteHistorySelection, opener: HTMLButtonElement) {
    ++previewRequest.current; setSummarizing(false)
    actionOpener.current = opener
    setAction(selection)
  }
  async function applySelection() {
    if (!action || !active || running.current !== null) return
    const ticket = epoch.current, selected = action
    running.current = ticket; setWorking(true); setIssue(null)
    try {
      await useAppStore.getState().applyNoteHistory(tabId, regionId, selected)
      if (current(ticket)) { setAction(null); setRefresh(value => value + 1) }
    } catch (error) { if (current(ticket)) setIssue(presentError(error)) }
    finally { if (running.current === ticket) { running.current = null; setWorking(false) } }
  }
  // Only the original inspection has a verified saved file. The editor buffer
  // may contain a draft, and the newest listed event need not be on disk.
  const saved = preview?.entry.status === 'committed' && preview.entry.content !== null ? timeline?.saved : undefined
  const reference = compareSaved && saved ? saved.content : undefined
  const summary = useMemo(() => preview && reference !== undefined
    ? describeVersion({ ...preview.entry, beforeContent: reference })
    : preview?.summary, [preview, reference])
  if (!active) return null
  const detailEntry = preview?.entry ?? selected
  const selectedIndex = selected && timeline ? timeline.entries.findIndex(row => row.eventId === selected.eventId) : -1
  const newerEntry = timeline && selectedIndex > 0 ? timeline.entries[selectedIndex - 1] : undefined
  const olderEntry = timeline && selectedIndex >= 0 ? timeline.entries[selectedIndex + 1] : undefined
  const activity = activities.find(([id]) => id === detailEntry?.batchId)?.[1]
  const undoEntries = action && 'batchId' in action ? activities.find(([id]) => id === action.batchId)?.[1] : undefined
  const confirmation = action ? <section ref={confirmationPanel} tabIndex={-1} className="note-version-history__confirm" aria-label="Confirm history change">
    {undoEntries && timeline ? <strong>{undoScope(timeline, undoEntries)}</strong> : detailEntry ? <strong>Restore version {detailEntry.sequence} · <EventTime at={detailEntry.at} /></strong> : null}
    <p>{'eventId' in action ? 'Replace the saved document with this entire version? Your current local draft will be kept.' : 'Undo all edits in this saved activity while keeping later nonconflicting changes. Overlapping edits are kept for review.'}</p>
    <button type="button" className="note-text-button" disabled={!active || working} onClick={() => void applySelection()}>{working ? 'Applying…' : 'eventId' in action ? 'Replace saved document' : 'Undo selected activity'}</button>
    <button type="button" className="note-text-button" disabled={working} onClick={() => { setAction(null); actionOpener.current?.focus() }}>Cancel</button>
  </section> : null
  return <section className="note-version-history" aria-label="Saved versions">
    <div className="note-version-history__body">
      {document?.readSource ? <div className="note-version-history__tools" aria-label="History owner">
        <button className={`small-button${!originalMain ? ' small-button--active' : ''}`} aria-pressed={!originalMain} onClick={() => setOrigin('source')}>Source history</button>
        {legacy ? <button className={`small-button${originalMain ? ' small-button--active' : ''}`} aria-pressed={originalMain} onClick={() => setOrigin('main')}>Original Main history</button> : null}
      </div> : null}
      {legacy && document?.readSource ? <details className="note-version-history__scope"><summary>Original Main reference</summary>
        <p>The original Main metadata is kept at its recorded resource. This history is read-only in the Source workface.</p>
        <code>{JSON.stringify({ noteId: legacy.noteId, resource: legacy.resource, ...(legacy.target ? { target: noteHistoryCoreTarget(legacy.target) } : {}) })}</code>
        {legacy.provenance ? <p>Original saved authorship: {[...new Set(Object.values(legacy.provenance.blocks).flatMap(block => block.created ? [block.created.actor.kind + ' · ' + block.created.actor.id] : []))].join(', ') || 'Unconfirmed'}</p> : null}
      </details> : null}
      {issue ? <p className="note-version-history__issue" role="status">{issue}</p> : null}
      <div hidden={selected !== null} inert={selected !== null}>
      <div className="note-version-history__tools">
        {next.length ? <button type="button" className="note-text-button note-version-history__summarize" disabled={summarizing || working} onClick={() => void summarizeNext()}>
          {summarizing ? 'Reading changes…' : `Summarize ${summaries.size ? 'next ' : ''}${next.length} ${next.length === 1 ? 'version' : 'versions'}`}
        </button> : <span role="status">{summaries.size ? `${summaries.size} ${summaries.size === 1 ? 'version' : 'versions'} shown` : 'Editing activities'}</span>}
        <button type="button" className="note-text-button" aria-label="Refresh history" disabled={!active || loading || working} onClick={() => setRefresh(value => value + 1)}><RefreshIcon size={13} />Refresh</button></div>
      {timeline?.reason ? <p className="note-version-history__issue" role="status">History is partly unconfirmed. {timeline.reason}</p> : null}
      {loading && !timeline ? <p role="status">Reading saved history…</p> : null}
      {timeline && !timeline.entries.length && !timeline.reason ? <div className="note-version-history__empty"><HistoryIcon size={24} /><h3>No saved versions yet</h3><p>Recorded edits will appear here.</p></div> : null}
      {timeline ? <>
        <div className="note-version-history__activities">{activities.map(([batchId, entries], index) => {
          const latest = entries[0]!, canUndo = !timeline.readOnly && canUndoActivity(entries)
          return <details className="note-version-history__activity" key={batchId} open={index === 0 || summaries.has(latest.eventId)}>
            <summary><DisclosureIcon size={12} /><span className="note-version-history__activity-label"><EventTime at={latest.at} />
              <span className="note-version-history__activity-meta">{author(latest.actor)}<span>{entries.length} loaded {entries.length === 1 ? 'revision' : 'revisions'}</span></span>
              {latest.status !== 'committed' ? <small>{statusLabel[latest.status]}</small> : null}</span></summary>
            <div className="note-version-history__revisions">{entries.map(entry => <button type="button" className="note-version-history__revision" key={entry.eventId}
              disabled={working || previewing === entry.eventId} aria-label={`Preview version ${entry.sequence}`} aria-describedby={`history-${regionId}-${entry.sequence}`} onClick={() => void showVersion(entry)}
              ref={node => { if (node && selected?.eventId === entry.eventId) activityOpener.current = node }}>
              <span id={`history-${regionId}-${entry.sequence}`}>
                <span className="note-version-history__version">Version {entry.sequence}</span> · <EventTime at={entry.at} timeOnly />
                {entry.status === 'committed' && entry.revision === timeline.saved?.revision ? ' · Matches saved copy' : null}
                {entry.status !== 'committed' ? ` · ${statusLabel[entry.status]}` : null}
                {entry.operation !== 'edit' || entry.baseRevision === null ? ` · ${operationLabel(entry)}` : null}
                {summaries.has(entry.eventId) ? <span className="note-version-history__headline">{entry.status !== 'committed' ? 'Proposed · ' : null}{summaries.get(entry.eventId)?.headline}</span> : ' · View changes'}
              </span>
              <DisclosureIcon size={12} />
            </button>)}</div>
            {canUndo ? <button type="button" className="note-text-button" disabled={working} onClick={event => confirmSelection({ target: timeline.target, batchId, batchLastEventId: latest.eventId }, event.currentTarget)}>Undo this activity…</button> : null}
            {!selected && action && 'batchId' in action && action.batchId === batchId ? confirmation : null}
            <details className="note-version-history__identity">
              <summary>Activity details</summary>
              <dl><div><dt>Activity ID</dt><dd><code>{batchId}</code></dd></div>
                {entries.map(entry => <div key={entry.eventId}><dt>Version ID</dt><dd><code>{entry.eventId}</code></dd><dt>Author identity</dt><dd>{entry.actor ? <code>{entry.actor.kind} · {entry.actor.id}</code> : 'Unknown author'}</dd></div>)}
              </dl>
            </details>
          </details>
        })}</div>
        {timeline.hasMore ? <button type="button" className="note-text-button" disabled={!active || loading || working} onClick={() => void older()}>{loading ? 'Reading…' : 'Load older changes'}</button> : null}
        {timeline.entries.length ? <details className="note-version-history__scope"><summary>About this history</summary><p>Versions are grouped by editing activity. Only loaded revisions are shown. An activity may continue beyond this window. Previewing does not change your Note.</p></details> : null}
      </> : null}
      </div>
      {selected && detailEntry ? <section className="note-version-history__preview" aria-label="Version preview">
        <nav className="note-version-history__browse" aria-label="Browse versions">
          <button ref={backButton} type="button" className="note-text-button" disabled={working} onClick={backToActivities}>Back to activities</button>
          <button type="button" className="note-text-button" disabled={working || !newerEntry}
            onClick={() => newerEntry && void showVersion(newerEntry)}><PreviousIcon size={12} />Newer</button>
          {olderEntry || !timeline?.hasMore
            ? <button type="button" className="note-text-button" disabled={working || !olderEntry}
                onClick={() => olderEntry && void showVersion(olderEntry)}>Older<NextIcon size={12} /></button>
            : <button type="button" className="note-text-button" disabled={working || loading}
                onClick={() => void older()}>{loading ? 'Reading…' : 'Load older'}</button>}
        </nav>
        <div className="note-version-history__heading" aria-live="polite"><h3>Version {detailEntry.sequence} · {operationLabel(detailEntry)} · {statusLabel[detailEntry.status]}</h3><div className="note-version-history__activity-meta">{author(detailEntry.actor)}<EventTime at={detailEntry.at} /><span>Viewing only</span></div></div>
        {previewing ? <p role="status">Reading saved version…</p> : null}
        {previewIssue ? <p className="note-version-history__issue" role="status">{previewIssue}</p> : null}
        {preview && summary ? <>
          {saved ? <div className="note-version-history__modes" role="group" aria-label="Compare versions">
            <button type="button" aria-pressed={!compareSaved} disabled={working} onClick={() => { if (compareSaved) { setAction(null); setCompareSaved(false) } }}>This edit</button>
            <button type="button" aria-pressed={compareSaved} disabled={working} onClick={() => { if (!compareSaved) { setAction(null); setCompareSaved(true) } }}>Compare with saved copy</button>
          </div> : null}
          {reference !== undefined ? <small className="note-version-history__baseline">Saved copy at last refresh → Version {preview.entry.sequence}. Excludes unsaved edits.</small> : null}
          {summary.changes.length ? <details className="note-version-history__excerpts" key={compareSaved ? 'saved' : 'edit'}>
            <summary><DisclosureIcon size={12} /><span>{preview.entry.status !== 'committed' ? 'Proposed · ' : null}{summary.headline}</span></summary>
            {summary.changes.map((change, index) => <div key={index}>
              <small>{preview.entry.status === 'committed' ? change.label : `Proposed ${change.label.toLowerCase()}`} excerpt</small>
              {change.before ? <div><span>{reference === undefined ? 'Before' : 'Saved'}</span><bdi>{change.before}</bdi></div> : null}
              {change.after ? <div><span>{reference !== undefined ? `Version ${preview.entry.sequence}` : preview.entry.status === 'committed' ? 'After' : 'Proposed'}</span><bdi>{change.after}</bdi></div> : null}
            </div>)}
          </details> : <p>{summary.headline}</p>}
          {preview.entry.status === 'committed' && preview.entry.content !== null && !preview.readOnly ? <>
            <div className="note-version-history__choices">
              <div><button type="button" className="note-text-button" disabled={working} onClick={event => confirmSelection({ target: preview.target, eventId: preview.entry.eventId }, event.currentTarget)}>Restore this entire version…</button>
                <small>Reset the whole note to version {preview.entry.sequence}. Replace later edits.</small></div>
              {timeline && activity && canUndoActivity(activity) ? <div><button type="button" className="note-text-button" disabled={working} onClick={event => confirmSelection({ target: preview.target, batchId: preview.entry.batchId, batchLastEventId: activity[0]!.eventId }, event.currentTarget)}>Undo this activity…</button>
                <small>{undoScope(timeline, activity)} Keep later nonconflicting changes.</small></div> : null}
            </div>
            {confirmation}
          </> : null}
          {reference !== undefined ? <p>Saved copy → Version {preview.entry.sequence}</p> : <p>Version {preview.entry.sequence} only · {preview.entry.beforeContent === null ? 'No prior text available' : 'Before'} → {preview.entry.status !== 'committed' ? 'Proposed change' : preview.entry.content === null ? 'File deleted' : 'After'}</p>}
          {preview.entry.content === null ? <p role="status">{preview.entry.status === 'committed' ? 'This event records removal of the file. It has no saved document after the change.' : 'This event proposed removing the file.'}</p> : <div className="note-version-history__diff"><Suspense fallback={<p role="status">Opening version comparison…</p>}><ReadonlyDiffEditor original={reference ?? preview.entry.beforeContent ?? ''} modified={preview.entry.content} wordWrap language="markdown" theme={MONACO_THEME_ID} /></Suspense></div>}
        </> : null}
      </section> : null}
    </div>
  </section>
}
