import { DEFAULT_NOTEBOOK_ID, NOTEBOOK_JOURNAL_SLOT_OCCUPIED, notebookJournalCandidates, notebookPageArchiveRoot, type NotebookPage, type NotebookState, type NoteResource } from '@agentmux/core/notebook-catalog'
import { readNoteMarkdownHeader } from '@agentmux/core/note-format'
import { noteJournalDay } from '@agentmux/core/note-format-metadata'
import { recallDailyDate } from '@agentmux/core/notebook-observation'
import { mintObjectId } from '@agentmux/core/object-id'
import { NOTE_FILE_EXTENSION } from '@agentmux/core/note-format-metadata'
import { newNoteDocument, readNoteDocument, serializeNoteDocument } from '@agentmux/client-ui/note/note-document'
import { NOTES_WORKSPACE_ID } from '@agentmux/host/notes-library'
import { useEffect, useReducer } from 'react'
import { useAppStore } from '../store'
import { api } from './api'
import { noteResourceReadParams } from './note-history-target'
import { changeNotebook, refreshNotebookLibrary, sameNoteResource } from './notebook-library'
import { scratchTopicsForConfig } from './scratch-topic-snapshots'

export function recallDailyAddress(now = new Date()) {
  const day = recallDailyDate(now)
  return { day, path: 'Daily-' + day + NOTE_FILE_EXTENSION }
}

const dailyTitle = (day: string) => 'Daily · ' + day
export const DAILY_JOURNAL_CONFLICT = 'Several Notes claim this journal day. The original files and links are kept. Choose the intended Note explicitly.'

export function findRecallDaily(catalog: NotebookState, day: string): NotebookPage | undefined {
  const candidates = notebookJournalCandidates(catalog, day)
  if (candidates.length > 1) throw new Error(DAILY_JOURNAL_CONFLICT)
  return candidates[0]
}

export function newRecallDailyNote(day: string, noteId: string, blockId: string) {
  return { ...newNoteDocument('', noteId, blockId, dailyTitle(day)), journalDay: day }
}

export function useRecallDailyAddress(active: boolean, ownerDocument: Document) {
  const [, refresh] = useReducer((count: number) => count + 1, 0)
  useEffect(() => {
    if (!active) return
    let timeout: ReturnType<typeof setTimeout>
    const update = () => {
      clearTimeout(timeout)
      refresh()
      const now = new Date(), nextDay = new Date(now)
      nextDay.setHours(24, 0, 0, 0)
      timeout = setTimeout(update, nextDay.getTime() - now.getTime())
    }
    update()
    ownerDocument.addEventListener('visibilitychange', update)
    return () => {
      clearTimeout(timeout)
      ownerDocument.removeEventListener('visibilitychange', update)
    }
  }, [active, ownerDocument])
  return recallDailyAddress()
}

export function recallDailyPages(catalog: NotebookState | null, today: string) {
  if (!catalog) return []
  return Object.values(catalog.pages).flatMap(page => {
    const date = noteJournalDay(page)
    return page.notebookId === DEFAULT_NOTEBOOK_ID && date && date <= today && !notebookPageArchiveRoot(catalog.pages, page.noteId)
      ? [{ date, page }] : []
  }).sort((a, b) => b.date.localeCompare(a.date))
}

export function newRecallDailyResource(path: string): NoteResource {
  const workspace = useAppStore.getState().config?.workspaces.find(item => item.id === NOTES_WORKSPACE_ID)
  if (!workspace) throw new Error('The default Notes library is unavailable. Reconnect it to create today’s Daily.')
  return { hostId: workspace.hostId, workspaceId: workspace.id, workspacePath: workspace.path, path }
}

export async function registerRecallDaily(catalog: NotebookState, day: string, original: { noteId: string; title?: string; journalDay?: string },
  resource: NoteResource, zoneId: string): Promise<NotebookState> {
  const retained = findRecallDaily(catalog, day)
  if (retained && (retained.noteId !== original.noteId || !sameNoteResource(retained.resource, resource))) throw new Error(DAILY_JOURNAL_CONFLICT)
  if (retained) return catalog
  const { noteId, journalDay, title = dailyTitle(day) } = original
  try {
    return await changeNotebook({ kind: 'register', noteId, title, notebookId: DEFAULT_NOTEBOOK_ID, resource,
      ...(journalDay === undefined ? {} : { journalDay }), workface: { zoneId, workspaceId: resource.workspaceId } }, 'recall-daily:' + noteId)
  } catch (error) {
    const current = await refreshNotebookLibrary().catch(() => null)
    if (current) {
      const winner = findRecallDaily(current, day)
      if (winner?.noteId === noteId && sameNoteResource(winner.resource, resource)) return current
    }
    throw error
  }
}

/** A check can finish registering the original file. It never issues a second create. */
export async function createRecallDaily(now = new Date(), action: 'create' | 'check' = 'create', requestedNoteId?: string): Promise<NotebookPage | null> {
  const daily = recallDailyAddress(now), catalog = await refreshNotebookLibrary()
  const confirmChecked = (noteId: string) => {
    if (action === 'check' && requestedNoteId !== undefined && noteId !== requestedNoteId)
      throw new Error('Another Note occupies the journal day. The original creation remains unconfirmed. Open the available Note explicitly.')
  }
  const existing = findRecallDaily(catalog, daily.day)
  if (existing) { confirmChecked(existing.noteId); return existing }

  const resource = newRecallDailyResource(daily.path), state = useAppStore.getState()
  const topics = scratchTopicsForConfig(state.config, state.scratchTopicSnapshots) ?? []
  const scope = noteResourceReadParams(state, topics, resource)
  let original = await api.files.readPublic(scope)
  if (!original.resource || !sameNoteResource(resource, original.resource)) throw new Error('The original Daily file location could not be confirmed.')
  let content: string | undefined
  if (original.result.status === 'deleted') {
    if (action === 'check') return null
    const note = newRecallDailyNote(daily.day, requestedNoteId ?? mintObjectId(), mintObjectId())
    const proposed = serializeNoteDocument(note)
    const saved = await api.files.createPublic({ ...scope, expectedResource: original.resource, expectedRevision: null, content: proposed })
    if (saved.result.status === 'error') {
      if (saved.result.code === NOTEBOOK_JOURNAL_SLOT_OCCUPIED) {
        const winner = findRecallDaily(await refreshNotebookLibrary(), daily.day)
        if (winner) return winner
      }
      throw new Error(saved.result.message)
    }
    if (saved.result.status === 'written' && saved.resource && sameNoteResource(resource, saved.resource)) {
      content = saved.result.content ?? proposed
      const parsed = readNoteMarkdownHeader(content)
      if (parsed.status !== 'valid' || parsed.noteId !== note.noteId || parsed.journalDay !== daily.day) throw new Error('The original Daily could not be confirmed.')
    } else if (saved.result.status === 'conflict') {
      original = await api.files.readPublic(scope)
    } else {
      throw new Error('The original Daily could not be confirmed. Check the same day to see what was saved.')
    }
  }
  if (content === undefined && original.result.status === 'read' && original.resource && sameNoteResource(resource, original.resource)) content = original.result.document.content
  if (content === undefined) throw new Error(original.result.status === 'error' || original.result.status === 'unknown'
    ? original.result.message : 'The original Daily file could not be confirmed.')
  const parsed = readNoteDocument(content)
  if (parsed.status !== 'valid' || noteJournalDay(parsed.note) !== daily.day) throw new Error('The Daily address is occupied by another document.')
  confirmChecked(parsed.note.noteId)
  const confirmed = await registerRecallDaily(await refreshNotebookLibrary(), daily.day, parsed.note, resource, scope.zoneId)
  const page = confirmed.pages[parsed.note.noteId]
  if (!page || noteJournalDay(page) !== daily.day || !sameNoteResource(page.resource, resource)) throw new Error('The original Daily’s Notebook entry could not be confirmed.')
  return page
}
