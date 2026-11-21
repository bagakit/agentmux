import { formatAmuxObjectLink, type AmuxRecallLinkTarget } from '@agentmux/core/sharing'
import { DEFAULT_NOTEBOOK_ID, type NoteResource } from '@agentmux/core/notebook-catalog'
import { api } from './api'
import { copyTextToClipboard } from './clipboard-copy'
import { sameNoteResource, useNotebookLibrary } from './notebook-library'
import { openNotebookFile, resolveNotebookPageWorkface } from './recall-notebooks'
import { presentKnowledgeSurface } from './knowledge-surface-navigation'
import { useAppStore } from '../store'

async function readRecallLinkTarget(target: AmuxRecallLinkTarget, signal?: AbortSignal) {
  const observed = await api.notebooks.content(target.noteId, { ...(signal ? { signal } : {}),
    ...(target.libraryId === undefined ? {} : { libraryId: target.libraryId }) })
  signal?.throwIfAborted()
  if (observed.status !== 'read') throw new Error(observed.message)
  if (!observed.libraryId || target.libraryId !== undefined && target.libraryId !== observed.libraryId || observed.noteId !== target.noteId || observed.actualNoteId !== target.noteId)
    throw new Error('The original Notes library and Note could not be confirmed. Open the original library and retry.')
  if (target.blockId !== undefined && !observed.blockIds.includes(target.blockId) &&
      !observed.blockForwardings?.some(entry => entry.blockId === target.blockId))
    throw new Error('This saved Note has no block at the linked address.')
  return { ...observed, libraryId: observed.libraryId }
}

export async function locateRecallLink(target: AmuxRecallLinkTarget, signal?: AbortSignal) {
  if (target.libraryId === undefined)
    throw new Error('This older Recall link has no Notes library ID. Open the original Note in its own library and copy a new link.')
  const observed = await readRecallLinkTarget(target, signal)
  const { libraryId, state: catalog } = await api.notebooks.readLibrary()
  signal?.throwIfAborted()
  if (libraryId !== observed.libraryId) throw new Error('The selected Notes library changed. Reopen the original library and try this same link.')
  const page = catalog.pages[target.noteId]
  if (page && !sameNoteResource(page.resource, observed.resource) || !page && observed.fileIdentity !== 'confirmed')
    throw new Error('The original Note location could not be confirmed. Refresh its Notebook and reopen this link.')
  useNotebookLibrary.setState({ state: catalog, issue: null })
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

export async function copyRecallLink(noteId: string, blockId: string | undefined, original: NoteResource) {
  const report = useAppStore.getState().reportError
  try {
    const target: AmuxRecallLinkTarget = { kind: 'recall', noteId, ...(blockId === undefined ? {} : { blockId }) }
    const { libraryId, resource } = blockId === undefined ? await api.notebooks.readLibrary().then(library => ({
      libraryId: library.libraryId, resource: library.state.pages[noteId]?.resource
    })) : await readRecallLinkTarget(target)
    if (!libraryId) throw new Error('The original Notes library could not be confirmed. Open it and retry copying this link.')
    if (!resource || !sameNoteResource(original, resource))
      throw new Error('The saved address belongs to another Note resource. Reopen the original Note before copying the link.')
    return await copyTextToClipboard(formatAmuxObjectLink({ ...target, libraryId }), report)
  } catch (error) {
    report(error)
    return false
  }
}
