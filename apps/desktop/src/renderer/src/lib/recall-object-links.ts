import { formatAmuxObjectLink, type AmuxRecallLinkTarget } from '@agentmux/core/sharing'
import { DEFAULT_NOTEBOOK_ID, type NoteResource } from '@agentmux/core/notebook-catalog'
import { noteHasRecallCard, readNoteDocument } from '@agentmux/client-ui/note/note-document'
import { api } from './api'
import { copyTextToClipboard } from './clipboard-copy'
import { refreshNotebookLibrary, sameNoteResource } from './notebook-library'
import { openNotebookFile, resolveNotebookPageWorkface } from './recall-notebooks'
import { presentKnowledgeSurface } from './knowledge-surface-navigation'
import { useAppStore } from '../store'

async function readRecallLinkTarget(target: AmuxRecallLinkTarget, signal?: AbortSignal) {
  const observed = await api.notebooks.content(target.noteId, signal ? { signal } : undefined)
  signal?.throwIfAborted()
  if (observed.status !== 'read') throw new Error(observed.message)
  const read = readNoteDocument(observed.content)
  if (read.status !== 'valid' || read.note.noteId !== target.noteId || observed.actualNoteId !== target.noteId)
    throw new Error('The original Note identity could not be confirmed.')
  if (target.blockId !== undefined && !noteHasRecallCard(read.note, target.blockId))
    throw new Error('This saved Note has no card at the linked address.')
  return observed
}

export async function locateRecallLink(target: AmuxRecallLinkTarget, signal?: AbortSignal) {
  const [observed, catalog] = await Promise.all([readRecallLinkTarget(target, signal), refreshNotebookLibrary()])
  const page = catalog.pages[target.noteId]
  if (page && !sameNoteResource(page.resource, observed.resource) || !page && observed.fileIdentity !== 'confirmed')
    throw new Error('The original Note location could not be confirmed. Refresh its Notebook and reopen this link.')
  return resolveNotebookPageWorkface({ noteId: target.noteId, resource: observed.resource,
    notebookId: page?.notebookId ?? DEFAULT_NOTEBOOK_ID, ...(page?.workface ? { workface: page.workface } : {}) })
}

export async function openLocatedRecallLink(target: AmuxRecallLinkTarget, page: Awaited<ReturnType<typeof locateRecallLink>>, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const state = useAppStore.getState()
  state.setRecallNotebook(page.notebookId, page.noteId)
  await presentKnowledgeSurface('recall', state.setMainSurface)
  const block = target.blockId === undefined ? undefined : { noteId: target.noteId, blockId: target.blockId }
  if (!await openNotebookFile(page, undefined, undefined, block, undefined, signal))
    throw new Error('The original Recall reading position was not opened.')
}

export async function copyRecallLink(noteId: string, blockId?: string, original?: NoteResource) {
  const report = useAppStore.getState().reportError
  try {
    const target: AmuxRecallLinkTarget = { kind: 'recall', noteId, ...(blockId === undefined ? {} : { blockId }) }
    if (original) {
      const observed = await readRecallLinkTarget(target)
      if (!sameNoteResource(original, observed.resource))
        throw new Error('The original card is saved at another location. Reopen its current Note before copying the link.')
    }
    return await copyTextToClipboard(formatAmuxObjectLink(target), report)
  } catch (error) {
    report(error)
    return false
  }
}
