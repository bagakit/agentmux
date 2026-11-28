import { formatAmuxObjectLink, type AmuxRecallLinkTarget, type ScopedAmuxRecallLinkTarget } from '@agentmux/core/sharing'
import { DEFAULT_NOTEBOOK_ID, type NoteResource } from '@agentmux/core/notebook-catalog'
import { noteContentInCatalogScope } from '@agentmux/core/notebook-observation'
import { api } from './api'
import { recallObservedLocation, rememberRecallLocation } from './recall-location-review'
import { copyTextToClipboard } from './clipboard-copy'
import { sameNoteResource, useNotebookLibrary } from './notebook-library'
import { openNotebookFile, resolveNotebookPageWorkface } from './recall-notebooks'
import { presentKnowledgeSurface } from './knowledge-surface-navigation'
import { requestRecallView } from './recall-view-navigation'
import { useAppStore } from '../store'

async function readRecallLinkTarget(target: AmuxRecallLinkTarget, signal?: AbortSignal) {
  const observed = await api.notebooks.content(target.noteId, { ...(signal ? { signal } : {}),
    ...(target.libraryId === undefined ? {} : { libraryId: target.libraryId }) })
  signal?.throwIfAborted()
  if (observed.status !== 'read' && !(observed.status === 'invalid' && target.blockId === undefined)) throw new Error(observed.message)
  if (!observed.libraryId || target.libraryId !== undefined && target.libraryId !== observed.libraryId || observed.noteId !== target.noteId || observed.actualNoteId !== target.noteId)
    throw new Error('The original Notes library and Note could not be confirmed. Open the original library and retry.')
  if (target.blockId !== undefined && (observed.status !== 'read' || !observed.blockIds.includes(target.blockId) &&
      !observed.blockForwardings?.some(entry => entry.blockId === target.blockId)))
    throw new Error('This saved Note has no block at the linked address.')
  return { ...observed, libraryId: observed.libraryId }
}

export async function locateRecallLink(target: ScopedAmuxRecallLinkTarget, signal?: AbortSignal) {
  const observed = await readRecallLinkTarget(target, signal)
  const { libraryId, state: catalog } = await api.notebooks.readLibrary()
  signal?.throwIfAborted()
  if (libraryId !== observed.libraryId) throw new Error('The selected Notes library changed. Reopen the original library and try this same link.')
  const page = catalog.pages[target.noteId]
  if (!noteContentInCatalogScope(catalog, observed) || !page && observed.fileIdentity !== 'confirmed')
    throw new Error('The original Note location could not be confirmed. Refresh its Notebook and reopen this link.')
  useNotebookLibrary.setState({ state: catalog, issue: null })
  return resolveNotebookPageWorkface({ noteId: target.noteId, resource: observed.resource,
    recallLocation: recallObservedLocation(libraryId, observed), notebookId: page?.notebookId ?? DEFAULT_NOTEBOOK_ID, ...(page?.workface ? { workface: page.workface } : {}) })
}

export async function openLocatedRecallLink(target: ScopedAmuxRecallLinkTarget, page: Awaited<ReturnType<typeof locateRecallLink>>, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const state = useAppStore.getState()
  state.setRecallNotebook(page.notebookId, page.noteId)
  requestRecallView({ kind: 'note', noteId: page.noteId })
  await presentKnowledgeSurface('recall', state.setMainSurface)
  const block = target.blockId === undefined ? undefined : { noteId: target.noteId, blockId: target.blockId }
  if (!await openNotebookFile(page, undefined, undefined, block, undefined, signal))
    throw new Error('The original Recall reading position was not opened.')
  if (page.recallLocation) rememberRecallLocation(page.recallLocation)
}

export async function copyRecallLink(noteId: string, blockId: string | undefined, original: NoteResource) {
  const report = useAppStore.getState().reportError
  try {
    const target: AmuxRecallLinkTarget = { kind: 'recall', noteId, ...(blockId === undefined ? {} : { blockId }) }
    const library = blockId === undefined ? await api.notebooks.readLibrary() : undefined
    if (library && !library.libraryId) throw new Error('The original Notes library could not be confirmed. Open it and retry copying this link.')
    const registered = library?.state.pages[noteId]?.resource
    const { libraryId, resource } = library?.libraryId && registered && sameNoteResource(original, registered)
      ? { libraryId: library.libraryId, resource: registered }
      : await readRecallLinkTarget({ ...target, ...(library?.libraryId ? { libraryId: library.libraryId } : {}) })
    if (!resource || !sameNoteResource(original, resource))
      throw new Error('The saved address belongs to another Note resource. Reopen the original Note before copying the link.')
    return await copyTextToClipboard(formatAmuxObjectLink({ ...target, libraryId }), report)
  } catch (error) {
    report(error)
    return false
  }
}
