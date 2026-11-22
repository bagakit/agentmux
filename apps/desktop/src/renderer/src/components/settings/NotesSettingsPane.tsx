import { mintObjectId } from '@agentmux/core/object-id'
import { TextInput } from '@agentmux/client-ui/input'
import { useEffect, useId, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { NOTE_CONTENT_WIDTHS, NOTE_FONT_SIZE_MIN, NOTE_FONT_SIZE_MAX, resolveNotesPreferences, validNoteFontSize, type NotesPreferences } from '../../../../shared/notes-preferences'
import { SettingsSaveBar, useSettingsSave } from './SettingsSaveBar'
import { RecallIntroduction } from './SettingsConceptIntro'
import { useSettingDraftRecord } from './use-setting-draft'
import '../../styles/settings-workflows.css'
import { useAppStore } from '../../store'
import { api } from '../../lib/api'
import type { NotesStorageInspection } from '@agentmux/core/notebook-store'
import { NOTES_WORKSPACE_ID } from '@agentmux/host/notes-library'

const sameSetting = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

export function NotesSettingsPane({ preferences, onSave, onOpenNotes }: {
  preferences: NotesPreferences | undefined
  onSave(value: Required<NotesPreferences>, expected: Required<NotesPreferences>): Promise<void>
  onOpenNotes(): void
}) {
  const [storage, setStorage] = useState<NotesStorageInspection | null>(null), [directory, setDirectory] = useState(''), [directoryIssue, setDirectoryIssue] = useState<string | null>(null), [moving, setMoving] = useState(false)
  const [intent, setIntent] = useState<import('@agentmux/core/notebook-store').NotesStorageChange | null>(null)
  const workspaces = useAppStore(state => state.config?.workspaces)
  const [library, setLibrary] = useState<{ id?: string; issue?: string }>({})
  useEffect(() => {
    let current = true
    void api.notebooks.readLibrary().then(({ libraryId }) => {
      if (current) setLibrary(libraryId ? { id: libraryId } : { issue: 'The original library is not yet confirmed.' })
    }).catch(error => { if (current) setLibrary({ issue: String(error) }) })
    return () => { current = false }
  }, [])
  useEffect(() => { let active = true; void api.notesStorage.inspect().then(value => { if (active) { setStorage(value); setDirectory(value.operation?.phase === 'prepared' ? value.operation.directory : value.directory); if (value.operation) setIntent(value.operation) } }).catch(error => { if (active) setDirectoryIssue(String(error)) }); return () => { active = false } }, [])
  async function moveDirectory() {
    if (!storage || moving) return
    return changeStorage(intent ?? { operationId: mintObjectId(), expectedDirectory: storage.directory, directory: directory.trim() })
  }
  async function changeStorage(original: import('@agentmux/core/notebook-store').NotesStorageChange) {
    setIntent(original); setMoving(true); setDirectoryIssue(null)
    try { const confirmed = await api.notesStorage.change(original); setStorage(confirmed); setDirectory(confirmed.directory); setIntent(null); await useAppStore.getState().refreshNotesStorage() } catch (error) { setDirectoryIssue(error instanceof Error ? error.message : String(error)); try { const actual = await api.notesStorage.inspect(original.operationId); setStorage(actual); if (!actual.operation) setIntent(null) } catch { /* Keep the same move intent until its original result can be inspected. */ } } finally { setMoving(false) }
  }
  const saved = resolveNotesPreferences(preferences)
  const draft = useSettingDraftRecord({ ...saved, fontSize: String(saved.fontSize) }, sameSetting)
  const saveState = useSettingsSave(), widthGroup = useId(), fontId = useId()
  const fontSize = Number(draft.value.fontSize)
  const valid = /^\d+$/.test(draft.value.fontSize) && validNoteFontSize(fontSize)
  const fontSizeHint = `Choose a whole-number font size from ${NOTE_FONT_SIZE_MIN} to ${NOTE_FONT_SIZE_MAX} px.`
  async function save(): Promise<void> {
    const submitted = draft.beginSave()
    submitted.finish(await saveState.run(async () => {
      if (!valid) throw new Error(fontSizeHint)
      await onSave({ ...submitted.value, fontSize }, { ...submitted.expected, fontSize: Number(submitted.expected.fontSize) })
    }))
  }
  return <div className="settings-pane-stack settings-recall">
    <RecallIntroduction />
    <section className="settings-group">
      <header><span>Reading</span><small>Saved: {saved.fontSize} px · {saved.contentWidth === 'wide' ? 'Wide' : 'Standard'}</small></header>
      <div className="settings-recall__reading"><div className="settings-recall__controls">
      <div className="settings-reading-size" data-settings-field="notes-font-size">
        <label htmlFor={fontId}><strong>Body text size</strong><small id={`${fontId}-hint`} className={valid ? undefined : 'settings-inline-error'}>{valid ? 'Applies to Notes and embedded note text.' : fontSizeHint}</small></label>
        <div><TextInput id={fontId} type="text" inputMode="numeric" aria-label="Notes body text size" aria-describedby={`${fontId}-hint`} value={draft.value.fontSize}
          onChange={event => draft.setField('fontSize', event.target.value)} aria-invalid={!valid} /><span>px</span></div>
      </div>
      <input className="settings-reading-slider" type="range" min={NOTE_FONT_SIZE_MIN} max={NOTE_FONT_SIZE_MAX} step={1}
        aria-label="Adjust Notes body text size" value={valid ? fontSize : saved.fontSize} onChange={event => draft.setField('fontSize', event.target.value)} />
      <fieldset className="settings-reading-width" data-settings-field="notes-width"><legend>Reading width</legend>
        {NOTE_CONTENT_WIDTHS.map(width => <label key={width} data-selected={draft.value.contentWidth === width}>
          <input type="radio" name={widthGroup} checked={draft.value.contentWidth === width} onChange={() => draft.setField('contentWidth', width)} />
          <span><strong>{width === 'standard' ? 'Standard' : 'Wide'}</strong><small>{width === 'standard' ? 'A focused reading column' : 'Use the available space'}</small></span>
        </label>)}
      </fieldset>
      </div>
      <div className="settings-reading-preview" data-width={draft.value.contentWidth} aria-label="Notes reading preview">
        <div style={{ fontSize: valid ? fontSize : saved.fontSize }}><span>Reading preview</span><h3>Keep the useful details</h3>
          <p>Capture a finding, add its source, and return to it when the work needs it. Reading preferences change the presentation; your original note stays editable.</p>
        </div>
      </div></div>
    </section>
    <div className="settings-workflows__inline-action"><p className="settings-workflows__note">Organize notebooks, pages and sources in Recall.</p>
      <Button type="button" onClick={onOpenNotes}>Open Recall</Button>
    </div>
    <section className="settings-group">
      <header><span>External file moves</span></header>
      <label><input type="checkbox" checked={draft.value.autoConfirmMoves} onChange={event => draft.setField('autoConfirmMoves', event.target.checked)} /> Automatically confirm moved Notes on this device</label>
      <fieldset><legend>Additional directories for this library</legend>
        {library.issue && <p role="status">{library.issue}</p>}
        {library.id && draft.value.recoveryRoots.filter(root => root.libraryId === library.id && !workspaces?.some(workspace =>
          workspace.id === root.workspaceId && workspace.hostId === root.hostId && workspace.path === root.workspacePath)).map(root =>
          <div key={JSON.stringify(root)}><span>{root.hostId} · {root.workspacePath} · Unavailable</span>{' '}
            <Button type="button" onClick={() => draft.setField('recoveryRoots', draft.value.recoveryRoots.filter(item => item !== root))}>Remove directory</Button></div>
        )}
        {library.id && workspaces?.filter(workspace => workspace.id !== NOTES_WORKSPACE_ID).map(workspace => {
          const selected = { libraryId: library.id!, workspaceId: workspace.id, workspacePath: workspace.path, hostId: workspace.hostId }
          const pin = (root: typeof selected) => root.libraryId === selected.libraryId && root.workspaceId === selected.workspaceId
          const exact = draft.value.recoveryRoots.find(pin)
          return <label key={workspace.id}><input type="checkbox" checked={exact?.workspacePath === workspace.path && exact.hostId === workspace.hostId} onChange={event => {
            const other = draft.value.recoveryRoots.filter(root => !pin(root))
            draft.setField('recoveryRoots', event.target.checked ? [...other, selected] : other)
          }} /> {workspace.name} · {workspace.hostId} · {workspace.path}</label>
        })}
      </fieldset>
    </section>
    <section className="settings-group" data-settings-field="notes-storage"><header><span>Notebook storage</span><small>{storage?.directory ?? (directoryIssue ? 'Directory unavailable' : 'Reading the saved directory…')}</small></header>
      <label className="settings-reading-size settings-notes-directory"><span><strong>Notes directory</strong><small>Move your notebook directory and stored notes together.</small></span>
        <TextInput aria-label="Notes directory" value={directory} disabled={moving || !!intent} onChange={event => setDirectory(event.target.value)} /></label>
      <div className="settings-recall__storage-actions"><Button type="button" disabled={!storage || moving || (!intent && directory.trim() === storage.directory)} onClick={() => void moveDirectory()}>{moving ? 'Moving…' : intent ? 'Retry original move' : 'Move notes'}</Button>
      <Button type="button" disabled={moving} onClick={() => { void useAppStore.getState().refreshNotesStorage().then(() => api.notesStorage.inspect()).then(value => { setStorage(value); setDirectoryIssue(null); if (!directory) setDirectory(value.directory) }).catch(error => setDirectoryIssue(String(error))) }}>Refresh directory</Button></div>
      {directoryIssue && <p role="alert" className="settings-workflows__note">{directoryIssue}</p>}
      {!!storage?.conversionIssues?.length && <div className="settings-workflows__note" role="status"><p>Some original Notes still need conversion. Other local Notes remain available.</p>
        <ul>{storage.conversionIssues.map((issue, index) => <li key={index}><strong>{issue.noteId ?? 'Original resource not confirmed'}</strong>{issue.resource ? <code>{issue.resource.hostId} · {issue.resource.workspaceId} / {issue.resource.path}</code> : null}<p>{issue.message}</p></li>)}</ul>
        <Button type="button" disabled={moving} onClick={() => void changeStorage(storage.operation ?? { operationId: mintObjectId(), expectedDirectory: storage.directory, directory: storage.directory })}>Retry original Note conversion</Button>
      </div>}
    </section>
    <SettingsSaveBar save={saveState} dirty={draft.dirty} resolution={draft} onSave={() => void save()} />
  </div>
}
