import { notebookFingerprint, type NotebookPage } from '@agentmux/core/notebook-catalog'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { useEffect, useRef, useState } from 'react'
import { api } from './api'
import { noteKnowledge } from './note-knowledge'
import { sameNoteResource } from './notebook-library'
import { documentKey } from './workbench-tabs'
import { useAppStore } from '../store'

type SavedNoteAddress = Pick<NotebookPage, 'noteId' | 'resource'>

async function readOriginalNote(page: SavedNoteAddress, signal: AbortSignal) {
  const read = await api.notebooks.content(page.noteId, { signal })
  signal.throwIfAborted()
  if (!sameNoteResource(read.resource, page.resource)) throw Error('The original Note location has changed. Reopen it from its Notebook to check the current location.')
  if (read.status !== 'read') throw Error(read.message)
  const { workspaceId, path } = read.resource
  const { noteProvenance, content, revision } = read
  const matches = noteProvenance && noteProvenance.noteId === read.noteId && noteProvenance.revision === revision &&
    sameNoteResource(noteProvenance.resource, read.resource)
  const knowledge = noteKnowledge([{ location: { workspaceId, path }, document: { path, content, revision, ...(matches ? { noteProvenance } : {}) } }])
  const note = knowledge.sources[0]?.note
  if (read.noteId !== page.noteId || read.actualNoteId !== page.noteId || note?.noteId !== page.noteId) throw Error('The saved content could not be confirmed in the original Note.')
  return { note, knowledge, revision: read.revision }
}

type NoteRead = { controller: AbortController; readers: number; result: ReturnType<typeof readOriginalNote>; refresh: object | undefined }
const pending = new Map<string, NoteRead>()

/** Share only concurrent reads of the same original resource. Never retain resolved bodies here. */
function observeSavedNote(page: SavedNoteAddress, key: string, refresh: object | undefined, renew: boolean) {
  let held = pending.get(key)
  if (!held || renew && held.refresh !== refresh) {
    const controller = new AbortController()
    const result = readOriginalNote(page, controller.signal).finally(() => {
      if (pending.get(key)?.controller === controller) pending.delete(key)
    })
    held = { controller, readers: 0, result, refresh }
    pending.set(key, held)
  }
  const note = held
  note.readers++
  return {
    result: note.result,
    release() {
      note.readers--
      if (note.readers === 0) {
        if (pending.get(key) === note) pending.delete(key)
        note.controller.abort()
      }
    }
  }
}

// One subscription for visible cards. The Files owner publishes the exact written
// attempt before settling the editor, whose current content can already be a later draft.
type Reader = { page: SavedNoteAddress; refresh(receipt: object): void }
const readers = new Map<string, Set<Reader>>()
let unsubscribe: (() => void) | undefined
function observeNoteSaves(page: SavedNoteAddress, refresh: Reader['refresh']) {
  const file = documentKey(page.resource.workspaceId, page.resource.path)
  const group = readers.get(file) ?? new Set<Reader>()
  const reader = { page, refresh }
  group.add(reader)
  readers.set(file, group)
  unsubscribe ??= useAppStore.subscribe((state, previous) => {
    if (state.documents === previous.documents) return
    for (const [key, visible] of readers) {
      const editing = state.documents[key]?.noteEditing
      const attempt = editing?.attempt
      if (attempt?.phase !== 'written' || !attempt.written || attempt.written !== editing?.receipt ||
        attempt.written === previous.documents[key]?.noteEditing?.receipt) continue
      for (const reader of visible) {
        if (attempt.noteId === reader.page.noteId && sameNoteResource(attempt.resource, reader.page.resource)) reader.refresh(attempt.written)
      }
    }
  })
  return () => {
    group.delete(reader)
    if (!group.size) readers.delete(file)
    if (!readers.size) { unsubscribe?.(); unsubscribe = undefined }
  }
}

export function useSavedNote(page: SavedNoteAddress | undefined, active = true, cardObservation?: object) {
  const key = page ? notebookFingerprint([page.noteId, page.resource]) : null
  const currentPage = useRef(page); currentPage.current = page
  const [attempt, setAttempt] = useState<object>()
  const live = Boolean(cardObservation)
  useEffect(() => {
    const page = currentPage.current
    if (active && live && page) return observeNoteSaves(page, setAttempt)
  }, [key, active, live])
  const previous = useRef({ attempt, cardObservation })
  const [observation, setObservation] = useState<{
    key: string; attempt: object | undefined; cardObservation: object | undefined; value: Awaited<NoteRead['result']> | { issue: string }
  }>()
  useEffect(() => {
    const page = currentPage.current
    if (!active || !page || !key) return
    let current = true
    // A newly added card and a retained card can join the same refresh in either
    // order. A request held by an older view must not satisfy a later refresh.
    const requested = previous.current.attempt !== attempt
    const read = observeSavedNote(page, key, requested ? attempt : cardObservation,
      requested || previous.current.cardObservation !== cardObservation)
    previous.current = { attempt, cardObservation }
    void read.result.then(value => {
      if (current) setObservation({ key, attempt, cardObservation, value })
    }).catch(error => {
      if (current) setObservation({ key, attempt, cardObservation, value: { issue: presentError(error) } })
    })
    return () => { current = false; read.release() }
  }, [key, attempt, active, cardObservation])
  const previousValue = observation?.key === key ? observation.value : undefined
  const refreshing = observation?.attempt !== attempt || observation?.cardObservation !== cardObservation
  const result = refreshing && (!live || !previousValue || 'issue' in previousValue) ? undefined : previousValue
  return { result, refreshing, retry: () => setAttempt({}) }
}
