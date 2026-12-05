import { SettingsDisclosure } from './SettingsDisclosure'
import { mintObjectId } from '@agentmux/core/object-id'
import { TextInput } from '@agentmux/client-ui/input'
import { useEffect, useId, useRef, useState } from 'react'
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

export const recallGuides = [
  { id: 'daily', title: 'Daily', keywords: 'journal today 日记 每日 随手记',
    text: 'Read saved days in Recall. Open a day’s Note to edit it. Browsing the journal creates no files.' },
  { id: 'thought-card', title: 'ThoughtCard', keywords: 'thought card reading point knowledge card 阅读点 知识卡 思想卡片',
    text: 'Save a reading point from a conversation to keep a card in today’s Daily. Follow the source back to the original message.' },
  { id: 'bilink', title: 'BiLink', keywords: 'bi link backlink reference 双链 双向链接 反向链接 引用',
    text: 'Link to a Note or block from another Note. Backlinks show which saved Notes refer to it.' }
] as const

const sameSetting = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

export function NotesSettingsPane({ preferences, onSave, onOpenNotes }: {
  preferences: NotesPreferences | undefined
  onSave(value: Required<NotesPreferences>, expected: Required<NotesPreferences>): Promise<void>
  onOpenNotes(): void
}) {
  const [storage, setStorage] = useState<NotesStorageInspection | null>(null), [directoryIssue, setDirectoryIssue] = useState<string | null>(null), [moving, setMoving] = useState(false)
  const [intent, setIntent] = useState<import('@agentmux/core/notebook-store').NotesStorageChange | null>(null)
  const [proposed, setProposed] = useState<string | null>(null)
  const directory = intent?.directory ?? proposed ?? storage?.directory ?? ''
  const inspection = useRef(0)
  const workspaces = useAppStore(state => state.config?.workspaces)?.filter(workspace => workspace.id !== NOTES_WORKSPACE_ID)
  const [library, setLibrary] = useState<{ id?: string; issue?: string }>({})
  const [libraryAttempt, setLibraryAttempt] = useState(0)
  useEffect(() => {
    let current = true
    void api.notebooks.readLibrary().then(({ libraryId }) => {
      if (current) setLibrary(libraryId ? { id: libraryId } : { issue: 'The original library is not yet confirmed.' })
    }).catch(error => { if (current) setLibrary({ issue: String(error) }) })
    return () => { current = false }
  }, [libraryAttempt])
  async function inspectDirectory(refresh: boolean) {
    const request = ++inspection.current
    try {
      if (refresh) await useAppStore.getState().refreshNotesStorage()
      const value = await api.notesStorage.inspect()
      if (request !== inspection.current) return
      setStorage(value)
      setDirectoryIssue(null)
      if (value.operation) setIntent(original => original ?? value.operation)
    } catch (error) {
      if (request === inspection.current) setDirectoryIssue(String(error))
    }
  }
  useEffect(() => {
    void inspectDirectory(false)
    return () => { inspection.current++ }
  }, [])
  async function moveDirectory() {
    if (!storage || moving) return
    return changeStorage(intent ?? { operationId: mintObjectId(), expectedDirectory: storage.directory, directory: directory.trim() })
  }
  async function changeStorage(original: import('@agentmux/core/notebook-store').NotesStorageChange) {
    inspection.current++
    setIntent(original); setMoving(true); setDirectoryIssue(null)
    try { const confirmed = await api.notesStorage.change(original); setStorage(confirmed); setProposed(null); setIntent(null); await useAppStore.getState().refreshNotesStorage() } catch (error) { setDirectoryIssue(error instanceof Error ? error.message : String(error)); try { const actual = await api.notesStorage.inspect(original.operationId); setStorage(actual); if (!actual.operation) setIntent(null) } catch { /* Keep the same move intent until its original result can be inspected. */ } } finally { setMoving(false) }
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
    <div className="settings-workflows__inline-action">
      <p className="settings-workflows__note">Continue where you left off.</p>
      <Button type="button" data-settings-field="notes-open" onClick={onOpenNotes}>Open Recall</Button>
    </div>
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
          <p>Keep the source next to each finding. A short quote can bring the whole conversation back into focus.</p>
        </div>
      </div></div>
    </section>
    <section className="settings-group">
      <header><span>Find moved notes</span></header>
      <label className="settings-recall__choice" data-settings-field="notes-confirm-moves">
        <input type="checkbox" checked={draft.value.autoConfirmMoves} onChange={event => draft.setField('autoConfirmMoves', event.target.checked)} />
        <span><strong>Automatically confirm moved notes on this device</strong>
          <small>{draft.value.autoConfirmMoves
            ? 'When only one file matches, Recall updates the saved location without asking.'
            : 'Review matches in Recall before updating saved locations.'}</small></span>
      </label>
      <fieldset className="settings-recall__roots" data-settings-field="notes-recovery-roots">
        <legend>Extra folders for this library</legend>
        <p className="settings-workflows__note">Recall already checks the original workspace and notebook folder.</p>
        {library.issue ? <div className="settings-recall__missing" role="status">
          <span>Couldn’t load the library. {library.issue}</span>
          <Button type="button" onClick={() => { setLibrary({}); setLibraryAttempt(value => value + 1) }}>Retry</Button>
        </div> : !library.id ? <p className="settings-workflows__note" role="status">Checking the library…</p>
          : !workspaces?.length && <p className="settings-workflows__note">No other workspaces available.</p>}
        {library.id && draft.value.recoveryRoots.filter(root => root.libraryId === library.id && !workspaces?.some(workspace =>
          workspace.id === root.workspaceId && workspace.hostId === root.hostId && workspace.path === root.workspacePath)).map(root =>
          <div className="settings-recall__missing" key={JSON.stringify(root)}>
            <span><strong>Unavailable · {root.hostId}</strong><small>{root.workspacePath}</small></span>
            <Button type="button" onClick={() => draft.setField('recoveryRoots', draft.value.recoveryRoots.filter(item => item !== root))}>Remove from search</Button>
          </div>
        )}
        {library.id && workspaces?.map(workspace => {
          const selected = { libraryId: library.id!, workspaceId: workspace.id, workspacePath: workspace.path, hostId: workspace.hostId }
          const pin = (root: typeof selected) => root.libraryId === selected.libraryId && root.workspaceId === selected.workspaceId
          const exact = draft.value.recoveryRoots.find(pin)
          return <label className="settings-recall__choice" key={workspace.id}><input type="checkbox" checked={exact?.workspacePath === workspace.path && exact.hostId === workspace.hostId} onChange={event => {
            const other = draft.value.recoveryRoots.filter(root => !pin(root))
            draft.setField('recoveryRoots', event.target.checked ? [...other, selected] : other)
          }} /><span><strong>{workspace.name} · {workspace.hostId}</strong><small>{workspace.path}</small></span></label>
        })}
      </fieldset>
    </section>
    <SettingsSaveBar label="Save reading and recovery" scopeLabel="Reading and recovery" save={saveState} dirty={draft.dirty} resolution={draft} onSave={() => void save()} />
    <section className="settings-group" data-settings-field="notes-storage">
      <header><span>Notebook storage</span><small>Move notes applies immediately</small></header>
      <div className="settings-recall__location">
        <strong>Current folder</strong>
        <span role="status">{storage?.directory ?? (directoryIssue ? 'Directory unavailable' : 'Reading the saved directory…')}</span>
      </div>
      <label className="settings-reading-size settings-notes-directory"><span><strong>Move to</strong>
        <small>Enter an absolute path. “Move notes” starts the transfer immediately. External files stay in place.</small></span>
        <TextInput aria-label="Notes directory" value={directory} placeholder="Enter an absolute path" disabled={moving || !!intent} onChange={event => setProposed(event.target.value)} /></label>
      <div className="settings-recall__storage-actions"><Button type="button" disabled={!storage || moving || (!intent && (!directory.trim() || directory.trim() === storage.directory))} onClick={() => void moveDirectory()}>{moving ? 'Moving…' : intent ? 'Retry original move' : 'Move notes'}</Button>
      <Button type="button" disabled={moving} onClick={() => void inspectDirectory(true)}>Refresh directory</Button></div>
      {directoryIssue && <p role="alert" className="settings-workflows__note">{directoryIssue}</p>}
      {!!storage?.conversionIssues?.length && <div className="settings-workflows__note" role="status"><p>Some original Notes still need conversion. Other local Notes remain available.</p>
        <ul>{storage.conversionIssues.map((issue, index) => <li key={index}><strong>{issue.noteId ?? 'Original resource not confirmed'}</strong>{issue.resource ? <code>{issue.resource.hostId} · {issue.resource.workspaceId} / {issue.resource.path}</code> : null}<p>{issue.message}</p></li>)}</ul>
        <Button type="button" disabled={moving} onClick={() => void changeStorage(storage.operation ?? { operationId: mintObjectId(), expectedDirectory: storage.directory, directory: storage.directory })}>Retry original Note conversion</Button>
      </div>}
    </section>
    <SettingsDisclosure title="Recall guide" description="Daily, ThoughtCard &amp; BiLink">
      {recallGuides.map(guide => <p key={guide.id} className="settings-workflows__note" data-settings-field={guide.id}>
        <strong>{guide.title}</strong> · {guide.text}
      </p>)}
    </SettingsDisclosure>
  </div>
}
