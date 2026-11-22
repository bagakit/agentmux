import type { NoteContentMetadata } from '@agentmux/core/notebook-observation'
import { fileUploadRevision } from '@agentmux/core/files'
import { notebookFingerprint, type NoteResource, type NotebookState } from '@agentmux/core/notebook-catalog'
import { api } from './api'
import { sameNoteResource, useNotebookLibrary } from './notebook-library'
import { applyNoteResourceChanges, useAppStore } from '../store'
import { documentKey } from './workbench-tabs'

import type { RecallLocation } from '../../../shared/contracts'
export type { RecallLocation } from '../../../shared/contracts'

export function rememberRecallLocation(location: RecallLocation) {
  const key = documentKey(location.to.workspaceId, location.to.path)
  useAppStore.setState(state => {
    const document = state.documents[key]
    if (!document || document.revision !== location.revision || document.recallLocation) return state
    return { documents: { ...state.documents, [key]: { ...document, recallLocation: location } } }
  })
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
  const registered = state.pages[noteId]
  if (!registered) throw new Error('The original Note is no longer registered in this library.')
  let latestAddress: NotebookState['trail'][number] | undefined
  for (let index = state.trail.length - 1; index >= 0; index--) {
    const event = state.trail[index]!
    if (event.noteId === noteId && (event.action === 'created' || event.action === 'relocated')) { latestAddress = event; break }
  }
  const alreadyUpdated = sameNoteResource(registered.resource, to) && latestAddress?.action === 'relocated' &&
    latestAddress.before && sameNoteResource(latestAddress.before.resource, from) && sameNoteResource(latestAddress.after.resource, to)
  const current = useAppStore.getState()
  for (const resource of [from, to]) {
    const key = documentKey(resource.workspaceId, resource.path)
    if (current.savingDocuments[key] || current.documentIssues[key]?.kind === 'write-unknown' || current.documents[key]?.noteEditing?.attempt)
      throw new Error('A save is still unconfirmed. Check its original result before updating the location.')
  }
  const change = { kind: 'relocate' as const, noteId, resource: to, from, external: { libraryId, revision } }
  const operationId = 'recall-location:' + fileUploadRevision(new TextEncoder().encode(notebookFingerprint([latestAddress?.eventId ?? null, change])))
  const saved = alreadyUpdated ? state : await api.notebooks.apply({ expectedRevision: state.revision, operationId, change })
  if (!saved.pages[noteId] || !sameNoteResource(saved.pages[noteId]!.resource, to))
    throw new Error('The library did not confirm this Note at the selected location.')
  useNotebookLibrary.setState({ state: saved, issue: null })
  await applyNoteResourceChanges([{ noteId, from, to }])
  return saved
}
