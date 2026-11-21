import { notebookFingerprint, type NotebookPage } from '@agentmux/core/notebook-catalog'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { useEffect, useRef, useState } from 'react'
import { api } from './api'
import { noteKnowledge } from './note-knowledge'
import { sameNoteResource } from './notebook-library'

type SavedNoteAddress = Pick<NotebookPage, 'noteId' | 'resource'>

async function readOriginalNote(page: SavedNoteAddress, signal: AbortSignal) {
  const read = await api.notebooks.content(page.noteId, { signal })
  signal.throwIfAborted()
  if (!sameNoteResource(read.resource, page.resource)) throw Error('The original Note location has changed. Reopen it from its Notebook to check the current location.')
  if (read.status !== 'read') throw Error(read.message)
  const { workspaceId, path } = read.resource
  const knowledge = noteKnowledge([{ location: { workspaceId, path }, document: { path, content: read.content, revision: read.revision, ...(read.noteProvenance ? { noteProvenance: read.noteProvenance } : {}) } }])
  const note = knowledge.sources[0]?.note
  if (note?.noteId !== page.noteId) throw Error('The saved content could not be confirmed in the original Note.')
  return { note, knowledge }
}

type NoteRead = { controller: AbortController; readers: number; result: ReturnType<typeof readOriginalNote> }
const pending = new Map<string, NoteRead>()

/** Share only concurrent reads of the same original resource. Never retain resolved bodies here. */
function observeSavedNote(page: SavedNoteAddress, key: string) {
  let held = pending.get(key)
  if (!held) {
    const controller = new AbortController()
    const result = readOriginalNote(page, controller.signal).finally(() => {
      if (pending.get(key)?.controller === controller) pending.delete(key)
    })
    held = { controller, readers: 0, result }
    pending.set(key, held)
  }
  const note = held
  note.readers++
  return {
    result: note.result,
    release() {
      note.readers--
      if (note.readers === 0 && pending.get(key) === note) {
        pending.delete(key)
        note.controller.abort()
      }
    }
  }
}

export function useSavedNote(page: SavedNoteAddress | undefined, active = true) {
  const key = page ? notebookFingerprint([page.noteId, page.resource]) : null
  const currentPage = useRef(page); currentPage.current = page
  const [attempt, setAttempt] = useState(0)
  const [observation, setObservation] = useState<{
    key: string; attempt: number; value: Awaited<NoteRead['result']> | { issue: string }
  }>()
  useEffect(() => {
    const page = currentPage.current
    if (!active || !page || !key) return
    let current = true
    const read = observeSavedNote(page, key)
    void read.result.then(value => {
      if (current) setObservation({ key, attempt, value })
    }).catch(error => {
      if (current) setObservation({ key, attempt, value: { issue: presentError(error) } })
    })
    return () => { current = false; read.release() }
  }, [key, attempt, active])
  const result = observation?.key === key && observation.attempt === attempt ? observation.value : undefined
  return { result, retry: () => setAttempt(previous => previous + 1) }
}
