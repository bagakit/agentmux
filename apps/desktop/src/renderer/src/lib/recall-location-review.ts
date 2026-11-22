import type { NoteContentMetadata } from '@agentmux/core/notebook-observation'
import { fileUploadRevision } from '@agentmux/core/files'
import { notebookFingerprint, type NoteResource, type NotebookState } from '@agentmux/core/notebook-catalog'
import { api } from './api'
import { sameNoteResource, useNotebookLibrary } from './notebook-library'
import { applyNoteResourceChanges, useAppStore } from '../store'
import { confirmedExternalNoteMoves } from './notes-storage-reconciliation'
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
  return libraryId && (receipt.status === 'read' || receipt.status === 'invalid') && receipt.relocatedFrom && receipt.revision
    ? { libraryId, noteId: receipt.noteId, from: receipt.relocatedFrom, to: receipt.resource, revision: receipt.revision }
    : undefined
}

export async function observeRecallLocation(noteId: string, resource: NoteResource, signal?: AbortSignal): Promise<RecallLocation | undefined> {
  const { libraryId } = await api.notebooks.readLibrary()
  signal?.throwIfAborted()
  if (!libraryId) return undefined
  const observed = await api.notebooks.content(noteId, { libraryId, ...(signal ? { signal } : {}) })
  signal?.throwIfAborted()
  if (observed.status !== 'read' && !(observed.status === 'invalid' && observed.relocatedFrom)) throw new Error(observed.message)
  return sameNoteResource(observed.resource, resource) ? recallObservedLocation(libraryId, observed) : undefined
}

export function confirmRecallLocation(location: RecallLocation): Promise<NotebookState> {
  return confirmRecallLocations([location])
}

export async function confirmRecallLocations(locations: readonly RecallLocation[]): Promise<NotebookState> {
  const { state, libraryId } = await api.notebooks.readLibrary()
  const pending = [], addresses = []
  const lastAddress = new Map<string, NotebookState['trail'][number]>()
  const selectedNotes = new Set(locations.map(location => location.noteId))
  for (let index = state.trail.length - 1; index >= 0 && lastAddress.size < selectedNotes.size; index--) {
    const event = state.trail[index]!
    if (selectedNotes.has(event.noteId) && !lastAddress.has(event.noteId) && (event.action === 'created' || event.action === 'relocated'))
      lastAddress.set(event.noteId, event)
  }
  const current = useAppStore.getState()
  for (const { noteId, from, to, revision, libraryId: originalLibrary } of locations) {
    if (!libraryId || libraryId !== originalLibrary) throw new Error('The selected Recall library changed.')
    const registered = state.pages[noteId]
    if (!registered) throw new Error('The original Note is no longer registered in this library.')
    const latest = lastAddress.get(noteId)
    const alreadyUpdated = sameNoteResource(registered.resource, to) && latest?.action === 'relocated' &&
      latest.before && sameNoteResource(latest.before.resource, from) && sameNoteResource(latest.after.resource, to)
    for (const resource of [from, to]) {
      const key = documentKey(resource.workspaceId, resource.path)
      if (current.savingDocuments[key] || current.documentIssues[key]?.kind === 'write-unknown' || current.documents[key]?.noteEditing?.attempt)
        throw new Error('A save is still unconfirmed. Check its original result before updating the location.')
    }
    if (!alreadyUpdated) {
      pending.push({ noteId, from, resource: to, revision })
      addresses.push(latest?.eventId ?? null)
    }
  }
  let saved = state
  if (pending.length && libraryId) {
    const change = { kind: 'relocate-many' as const, libraryId, moves: pending }
    const operationId = 'recall-location:' + fileUploadRevision(new TextEncoder().encode(notebookFingerprint([addresses, change])))
    saved = await api.notebooks.apply({ expectedRevision: state.revision, operationId, change })
  }
  for (const { noteId, to } of locations) {
    if (!saved.pages[noteId] || !sameNoteResource(saved.pages[noteId]!.resource, to))
      throw new Error('The library did not confirm this Note at the selected location.')
  }
  useNotebookLibrary.setState({ state: saved, issue: null })
  const workbench = useAppStore.getState()
  await applyNoteResourceChanges(confirmedExternalNoteMoves(workbench, saved, workbench.config?.workspaces ?? []))
  return saved
}
