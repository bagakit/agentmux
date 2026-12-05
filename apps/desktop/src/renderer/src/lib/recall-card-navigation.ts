import { DEFAULT_NOTEBOOK_ID, type NotebookPage } from '@agentmux/core/notebook-catalog'
import { recallCardHref, type RecallCard } from '@agentmux/core/notebook-observation'
import type { ConversationRef } from '@agentmux/core/conversation'
import type { NotebookGraphSnapshot } from '../../../shared/notebook-observation'
import { useAppStore } from '../store'
import { presentKnowledgeSurface } from './knowledge-surface-navigation'
import { requestRecallView } from './recall-view-navigation'
import { openNotebookFile, openNotebookPage, resolveNotebookPageWorkface } from './recall-notebooks'
import { canvasSharedObservation } from './note-canvas-model'

type CardNoteAddress = Pick<NotebookPage, 'noteId' | 'resource' | 'title' | 'workface'> & Partial<Pick<NotebookPage, 'notebookId'>>
export type SavedReference = { href: string; destination: RecallDestination }
export type RecallDestination = { page: CardNoteAddress; blockId: string; title?: string }
export type RecallBacklinks = {
  complete: boolean
  byCard: ReadonlyMap<string, readonly RecallDestination[]>
}

/** Project each graph observation once for the visible conversation. */
export function recallBacklinks(snapshot: NotebookGraphSnapshot, conversation: ConversationRef): RecallBacklinks {
  const byCard = new Map<string, RecallDestination[]>()
  let complete = snapshot.graph.completeness === 'complete'
  for (const entry of snapshot.graph.recallCards ?? []) {
    if (entry.card.routeHostId !== conversation.hostId || entry.card.reference.agentSessionId !== conversation.agentSessionId) continue
    const registered = snapshot.catalog.pages[entry.source.noteId]
    const shared = registered ? undefined : canvasSharedObservation(snapshot, entry.source.noteId)
    const page = registered ?? (shared ? { noteId: shared.noteId, resource: shared.resource, title: 'Shared Note' } : undefined)
    if (!page) { complete = false; continue }
    const key = recallCardHref(entry.card), links = byCard.get(key) ?? []
    links.push({ page, blockId: entry.source.blockId, title: entry.card.title })
    byCard.set(key, links)
  }
  return { complete, byCard }
}

export async function openRecallCardNote(page: CardNoteAddress, blockId: string | undefined, sourceDocument: Document): Promise<void> {
  const state = useAppStore.getState()
  const original = resolveNotebookPageWorkface(page)
  const open = page.notebookId === undefined ? openNotebookFile : openNotebookPage
  state.setRecallNotebook(page.notebookId ?? state.recallNotebookId ?? DEFAULT_NOTEBOOK_ID, page.noteId)
  requestRecallView({ kind: 'note', noteId: page.noteId })
  if (!await presentKnowledgeSurface('recall', state.setMainSurface, { inputPolicy: 'target', sourceDocument }) ||
    !await open(original, undefined, undefined, blockId === undefined ? undefined : { noteId: page.noteId, blockId })) {
    throw new Error('The original Note is kept. Its card position is not currently visible.')
  }
}

export async function openRecallCardRecord(card: RecallCard): Promise<boolean> {
  const state = useAppStore.getState()
  let openedWorkface = false
  const result = await state.revealConversationItem(card.reference, card.routeHostId, (presentationSessionId, location) => {
    if (!state.focusExecutionSession(presentationSessionId, location)) return false
    openedWorkface = true
    state.setMainSurface('agents')
  })
  if (openedWorkface && result.kind === 'unavailable') state.reportError(new Error(result.message), { kind: 'indeterminate' })
  return openedWorkface
}
