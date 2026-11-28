import { Button } from '@agentmux/client-ui/components/Button'
import { presentKnowledgeSurface, sameKnowledgeSelections } from '../lib/knowledge-surface-navigation'
import { useWorkbenchDocument } from '../lib/workbench-document'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useIconFeedback } from '../lib/use-icon-feedback'
import { useWorkbenchPresentationActive } from '../lib/workbench-presentation'
import { requestRecallView } from '../lib/recall-view-navigation'
import { ComposerTextarea, NativeSelect } from '@agentmux/client-ui/input'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { DEFAULT_NOTEBOOK_ID } from '@agentmux/core/notebook-catalog'
import { useEffect, useRef, useState } from 'react'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { fileNavigationSelection, useAppStore } from '../store'
import { EMPTY_LAUNCHER_DRAFT, useLauncherState } from '../lib/launcher-state'
import { noteCreationTitle } from '../lib/note-creation'
import { refreshNotebookLibrary, useNotebookLibrary } from '../lib/notebook-library'
import { openNotebookPage } from '../lib/recall-notebooks'
import { saveSurveyToRecall, type SurveyRecallCapture as CaptureTarget } from '../lib/survey-recall-capture'
import { DocumentOverlayPortal } from './WindowOverlayHost'
import './SurveyRecallCapture.css'

const DisclosureIcon = semanticIconComponent('navigation.disclosure')
const ThemeObjectSurveyIcon = semanticIconComponent('object.survey')

/** A result destination, separate from Survey's browser navigation and Recall's directory. */
export function SurveyRecallCapture({ target, onClose }: { target: CaptureTarget | null; onClose(): void }) {
  const sourceDocument = useWorkbenchDocument()
  const library = useNotebookLibrary(state => state.state)
  const libraryIssue = useNotebookLibrary(state => state.issue)
  const draft = useLauncherState(state => target ? state.drafts[target.draftId] ?? EMPTY_LAUNCHER_DRAFT : EMPTY_LAUNCHER_DRAFT)
  const persistenceIssue = useLauncherState(state => state.persistenceIssue)
  const receipt = draft.noteCreation
  const active = useWorkbenchPresentationActive()
  const content = useRef<HTMLDivElement>(null)
  const cue = useIconFeedback(target?.draftId ?? 'closed', active, content)
  const [notebookId, setNotebookId] = useState(DEFAULT_NOTEBOOK_ID)
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null)
  const current = useRef(target); current.current = target
  const source = receipt?.notebook?.source ?? target?.source
  useEffect(() => {
    if (!target) return
    setError(null); cue.stop()
    const original = useLauncherState.getState().drafts[target.draftId]
    setNotebookId(original?.noteCreation?.notebook?.notebookId ?? DEFAULT_NOTEBOOK_ID)
    if (!original) useLauncherState.getState().setDraft(target.draftId, 'note', target.source.title ?? '')
    void refreshNotebookLibrary().catch(() => {})
  }, [target])

  async function save() {
    if (!target || busy) return
    const captured = target
    const before = useLauncherState.getState().drafts[captured.draftId]?.noteCreation
    const alreadySaved = before?.status === 'written' && before.notebookRegistered
    setBusy(true); setError(null)
    try {
      const result = await saveSurveyToRecall(captured, notebookId, draft.note)
      if (current.current === captured && result.issue) setError(result.issue)
      const original = useLauncherState.getState().drafts[captured.draftId]?.noteCreation
      if (!alreadySaved && current.current === captured && !result.issue && result.status === 'written' && result.notebookRegistered &&
        original?.intentId === result.intentId && original.noteId === result.noteId && original.path === result.path) {
        cue.play(captured.draftId, result.intentId)
      }
    } catch (cause) { if (current.current === captured) setError(presentError(cause)) }
    finally { setBusy(false) }
  }
  async function openSaved() {
    if (!target || !receipt?.notebookRegistered || busy) return
    const captured = target, before = useAppStore.getState(), navigation = fileNavigationSelection(before)
    const sameReceipt = () => useLauncherState.getState().drafts[captured.draftId]?.noteCreation?.intentId === receipt.intentId
    setBusy(true); setError(null)
    try {
      const saved = await refreshNotebookLibrary(), page = saved.pages[receipt.noteId]
      if (!page) throw new Error('Recall could not locate this saved note. Try opening it again.')
      const observed = useAppStore.getState()
      if (current.current !== captured || !sameReceipt() || !sameKnowledgeSelections(before, observed) || fileNavigationSelection(observed) !== navigation) return
      // The attached surface switches synchronously and hides the Survey dialog.
      // A detached window must confirm focus before we change its selection.
      const presenting = presentKnowledgeSurface('recall', observed.setMainSurface, { inputPolicy: 'target', sourceDocument })
      const presented = fileNavigationSelection(useAppStore.getState())
      if (!await presenting) throw new Error('Could not bring Recall forward. Your note is saved. Try opening it again.')
      const state = useAppStore.getState()
      if (!sameReceipt() || !sameKnowledgeSelections(observed, state) || fileNavigationSelection(state) !== presented ||
        (current.current !== captured && (current.current || state.mainSurface !== 'recall'))) return
      state.setRecallNotebook(page.notebookId, page.noteId)
      requestRecallView({ kind: 'note', noteId: page.noteId })
      if (!await openNotebookPage(page)) throw new Error('The saved note did not open. Try again from Save to Recall in Survey.')
      if (sameReceipt() && (!current.current || current.current === captured)) onClose()
    } catch (cause) {
      if (sameReceipt() && current.current === captured) setError(presentError(cause))
      else if (sameReceipt() && !current.current && useAppStore.getState().mainSurface === 'recall') useAppStore.getState().reportError(cause)
    } finally { setBusy(false) }
  }
  function anotherFinding() {
    if (!target || !saved || !receipt) return
    try {
      useLauncherState.setState(state => {
        const original = state.drafts[target.draftId] ?? EMPTY_LAUNCHER_DRAFT
        const { noteCreation: _saved, ...retained } = original
        return { drafts: { ...state.drafts, [target.draftId]: { ...retained, note: original.note === receipt.draft ? '' : original.note } } }
      })
      setError(null); cue.stop()
    } catch (cause) { setError(presentError(cause) + ' The saved page and current draft are kept.') }
  }
  const saved = receipt?.status === 'written' && receipt.notebookRegistered
  const changed = receipt && receipt.draft !== draft.note
  const destination = receipt?.notebook?.notebookId ?? notebookId
  const issue = error ?? receipt?.issue ?? receipt?.notebookIssue ?? libraryIssue ?? persistenceIssue
  return <Dialog.Root recoveryCloseDisabled={busy} open={Boolean(target)} onOpenChange={open => { if (!open && !busy) onClose() }}>
    <DocumentOverlayPortal component={Dialog.Portal}><Dialog.Overlay className="confirmation-dialog__overlay dialog-scrim" />
      <Dialog.Content ref={content} className="confirmation-dialog dialog-surface topic-dialog survey-recall-capture"
        onEscapeKeyDown={event => { if (busy) event.preventDefault() }}
        onInteractOutside={event => { if (busy) event.preventDefault() }}>
        <Dialog.Title className="confirmation-dialog__title">{saved ? noteCreationTitle(receipt.draft) : 'Save to Recall'}</Dialog.Title>
        {saved ? <Dialog.Description role="status" className="survey-relation-notice">
          <ThemeObjectSurveyIcon key={cue.key} size={14} aria-hidden="true" animation={cue.animation} onAnimationEnd={cue.stop} />
          {' '}Saved to {library?.notebooks[destination]?.name ?? 'Recall'}.
        </Dialog.Description> : <Dialog.Description className="confirmation-dialog__description">Keep this page as the source of your note.</Dialog.Description>}
        {source ? <details className="topic-knowledge-sources">
          <summary><DisclosureIcon size={12} aria-hidden="true" /><span>Source</span><bdi>{source.title || source.url}</bdi></summary><p>{source.url}</p>
        </details> : null}
        {!saved ? <label>Notebook<NativeSelect aria-label="Recall destination notebook" value={destination} disabled={busy || Boolean(receipt)} onChange={event => setNotebookId(event.target.value)}>
          {!library?.notebooks[destination] ? <option value={destination}>{receipt ? 'Original notebook' : libraryIssue ? 'Notebooks unavailable' : 'Loading notebooks…'}</option> : null}
          {Object.values(library?.notebooks ?? {}).map(book => <option key={book.notebookId} value={book.notebookId}>{book.name}</option>)}
        </NativeSelect></label> : null}
        {!saved || changed ? <label>{changed ? 'Your newer input is still kept as a draft.' : 'Finding'}<ComposerTextarea aria-label="Recall finding" value={draft.note} rows={5} placeholder="What do you want to remember?"
          onValueChange={value => { if (target) useLauncherState.getState().setDraft(target.draftId, 'note', value) }} /></label> : null}
        {issue ? <p role="status" className="surface-inline-error">{issue}</p> : null}
        <footer><Button type="button" disabled={busy} onClick={onClose}>{saved ? 'Done' : 'Cancel'}</Button>
          {saved ? <Button type="button" disabled={busy} onClick={anotherFinding}>{changed ? 'Continue draft' : 'Another finding'}</Button> : null}
          {saved ? <Button type="button" variant="primary" disabled={busy} onClick={() => void openSaved()}>Open in Recall</Button>
            : !receipt && !library && libraryIssue ? <Button type="button" onClick={() => void refreshNotebookLibrary().catch(() => {})}>Retry notebooks</Button>
              : <Button type="button" variant="primary" disabled={busy || (!receipt && (!library || !notebookId || !draft.note.trim()))} onClick={() => void save()}>
                {busy ? 'Saving…' : receipt?.status === 'unknown' || receipt?.status === 'pending' ? 'Check this save' : receipt ? 'Continue this save' : 'Save finding'}</Button>}
        </footer>
      </Dialog.Content>
    </DocumentOverlayPortal>
  </Dialog.Root>
}
