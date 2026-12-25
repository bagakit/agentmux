import type { MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { useAppStore } from '../store'

type RecallView = { kind: 'trajectory'; target: MotePreferencesTarget | null } | { kind: 'directory'; notebookId: string } | { kind: 'note'; noteId: string }
type OpenRecallView = (view: RecallView) => void

let consumer: OpenRecallView | undefined
let pending: RecallView | undefined

export function selectRecallDirectoryNotebook(notebookId: string | null) {
  const state = useAppStore.getState()
  if (notebookId === state.recallNotebookId) return
  state.setRecallNotebook(notebookId)
  state.setRecallZoneSelection(null)
}

/** The Note editor can live in a separate portal and Recall can still be loading. */
export function requestRecallView(view: RecallView) {
  if (consumer) { consumer(view); return }
  if (view.kind === 'directory') selectRecallDirectoryNotebook(view.notebookId)
  pending = view
}

export function receiveRecallView(open: OpenRecallView) {
  consumer = open
  if (pending) {
    const view = pending
    pending = undefined
    const state = useAppStore.getState()
    if (view.kind === 'trajectory' || (view.kind === 'directory' ? view.notebookId === state.recallNotebookId : view.noteId === state.recallNoteId)) open(view)
  }
  return () => { if (consumer === open) consumer = undefined }
}
