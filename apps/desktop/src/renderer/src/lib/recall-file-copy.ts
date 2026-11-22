import type { NotebookCopy, NotebookPage } from '@agentmux/core/notebook-catalog'
import { NOTE_FILE_EXTENSION } from '@agentmux/core/note-format'
import { mintObjectId } from '@agentmux/core/object-id'
import { api } from './api'
import { sameNoteResource } from './notebook-library'

export async function prepareRecallDuplicate(page: NotebookPage): Promise<NotebookCopy> {
  const { libraryId } = await api.notebooks.readLibrary()
  if (!libraryId) throw new Error('The original Recall library is unavailable.')
  const observed = await api.notebooks.content(page.noteId, { libraryId })
  if (observed.status !== 'read') throw new Error(observed.message)
  const noteId = mintObjectId(), folder = observed.resource.path.slice(0, observed.resource.path.lastIndexOf('/') + 1)
  return {
    kind: 'copy', mode: 'duplicate', libraryId, noteId, notebookId: page.notebookId, title: page.title + ' (copy)',
    resource: { ...observed.resource, path: folder + noteId + NOTE_FILE_EXTENSION },
    source: { noteId: page.noteId, resource: observed.resource, revision: observed.revision }
  }
}

export function prepareRecallAdoption(libraryId: string, page: NotebookPage, selected: NotebookCopy['source']): NotebookCopy {
  if (sameNoteResource(page.resource, selected.resource)) throw new Error('Choose a file other than the registered original.')
  return {
    kind: 'copy', mode: 'adopt', libraryId, noteId: mintObjectId(), notebookId: page.notebookId, title: page.title + ' (copy)',
    resource: selected.resource, source: selected
  }
}
