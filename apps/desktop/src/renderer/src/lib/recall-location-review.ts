import type { NoteContentMetadata } from '@agentmux/core/notebook-observation'
import { fileUploadRevision } from '@agentmux/core/files'
import { notebookFingerprint, type NoteResource, type NotebookState } from '@agentmux/core/notebook-catalog'
import { api } from './api'
import { sameNoteResource, useNotebookLibrary } from './notebook-library'
import { applyNoteResourceChanges, useAppStore } from '../store'
import { documentKey } from './workbench-tabs'

export type RecallLocation = {
  libraryId: string
  noteId: string
  from: NoteResource
  to: NoteResource
  revision: string
}

export function recallObservedLocation(libraryId: string | null, receipt: NoteContentMetadata): RecallLocation | undefined {
  return libraryId && receipt.status === 'read' && receipt.relocatedFrom
    ? { libraryId, noteId: receipt.noteId, from: receipt.relocatedFrom, to: receipt.resource, revision: receipt.revision }
    : undefined
}

export async function observeRecallLocation(noteId: string, resource: NoteResource, signal?: AbortSignal): Promise<RecallLocation | undefined> {
  const { libraryId } = await api.notebooks.readLibrary()
  signal?.throwIfAborted()
  if (!libraryId) return undefined
  const observed = await api.notebooks.content(noteId, { libraryId, ...(signal ? { signal } : {}) })
  signal?.throwIfAborted()
  if (observed.status !== 'read') throw new Error(observed.message)
  return sameNoteResource(observed.resource, resource) ? recallObservedLocation(libraryId, observed) : undefined
}

export async function confirmRecallLocation(location: RecallLocation): Promise<NotebookState> {
  const { noteId, libraryId, from, to, revision } = location
  const { state, libraryId: originalLibrary } = await api.notebooks.readLibrary()
  if (libraryId !== originalLibrary) throw new Error('The selected Recall library changed.')
  const current = useAppStore.getState()
  for (const resource of [from, to]) {
    const key = documentKey(resource.workspaceId, resource.path)
    if (current.savingDocuments[key] || current.documentIssues[key]?.kind === 'write-unknown' || current.documents[key]?.noteEditing?.attempt)
      throw new Error('A save is still unconfirmed. Check its original result before updating the location.')
  }
  const change = { kind: 'relocate' as const, noteId, resource: to, from, external: { libraryId, revision } }
  const operationId = 'recall-location:' + fileUploadRevision(new TextEncoder().encode(notebookFingerprint(change)))
  const saved = await api.notebooks.apply({ expectedRevision: state.revision, operationId, change })
  useNotebookLibrary.setState({ state: saved, issue: null })
  if (saved.pages[noteId] && sameNoteResource(saved.pages[noteId]!.resource, to))
    await applyNoteResourceChanges([{ noteId, from, to }])
  return saved
}
