import { AgentMuxError, noteContentInCatalogScope, parseNotebookGraph, type NotebookGraph, type NotebookGraphParams, type NoteContentObservation } from '@agentmux/core/notebook-observation'
import { parseNotebookState, type NotebookState } from '@agentmux/core/notebook-catalog'
import type { NotebookResolveParams, NotebookResolveResult } from '@agentmux/core/note-links'

/** One observed directory and its derived saved-file graph. No mutable content owner lives here. */
export type NotebookGraphSnapshot = { catalog: NotebookState; graph: NotebookGraph }
export type NotebookObservationApi = {
  resolve(params: NotebookResolveParams, options?: { signal?: AbortSignal }): Promise<NotebookResolveResult>
  graph(params: NotebookGraphParams, options?: { signal?: AbortSignal }): Promise<NotebookGraphSnapshot>
  content(noteId: string, options?: { signal?: AbortSignal; maxBytes?: number; libraryId?: string }): Promise<NoteContentObservation>
}
export type NotebookGraphRequest = { requestId: string; params: NotebookGraphParams }
export type NotebookResolveRequest = { requestId: string; params: NotebookResolveParams }
export type NotebookContentRequest = { requestId: string; noteId: string; maxBytes?: number; libraryId?: string }
/** AbortSignal stays in Renderer; only exact request identities cross contextBridge/IPC. */
export type NotebookObservationPreloadApi = {
  resolve(input: NotebookResolveRequest): Promise<NotebookResolveResult>
  graph(input: NotebookGraphRequest): Promise<NotebookGraphSnapshot>
  content(input: NotebookContentRequest): Promise<NoteContentObservation>
  cancelObservation(requestId: string): Promise<void>
}
const protocol = (message: string): never => { throw new AgentMuxError(message, 'CONTROL_PROTOCOL_ERROR') }
const sameResource = (a: import('@agentmux/core/notebook-catalog').NoteResource, b: import('@agentmux/core/notebook-catalog').NoteResource) =>
  a.hostId === b.hostId && a.workspaceId === b.workspaceId && a.workspacePath === b.workspacePath && a.path === b.path
export function parseNotebookGraphSnapshot(value: unknown, params: NotebookGraphParams): NotebookGraphSnapshot {
  try {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !['catalog', 'graph'].includes(key))) protocol('The original Note graph snapshot is invalid.')
    const input = value as NotebookGraphSnapshot, catalog = parseNotebookState(input.catalog), graph = parseNotebookGraph(input.graph, params)
    if (graph.catalogRevision !== catalog.revision) protocol('The Note graph and its directory do not belong to the same snapshot.')
    const registered = new Map(graph.observations.filter(item => catalog.pages[item.noteId] && noteContentInCatalogScope(catalog, item)).map(item => [item.noteId, item]))
    for (const page of Object.values(catalog.pages)) {
      if (!registered.has(page.noteId)) protocol('The graph omitted an original catalog resource.')
    }
    const sharedIds = new Set(graph.observations.filter(item => item.kind === 'shared-block' && item.status === 'read').map(item => item.noteId))
    for (const observation of graph.observations) {
      if (registered.get(observation.noteId) === observation) continue
      if (observation.status === 'read' && observation.relocatedFrom) protocol('The relocation does not confirm an original catalog resource.')
      const duplicate = sharedIds.has(observation.noteId) && graph.duplicateNoteIds.includes(observation.noteId)
      if (observation.status !== 'read' || observation.kind !== 'shared-block' && !duplicate || observation.kind === 'shared-block' && observation.fileIdentity === undefined) protocol('The Note graph contains an unrelated original resource.')
    }
    for (const conflict of graph.fileIdentities?.conflicts ?? []) {
      const page = catalog.pages[conflict.noteId]
      if (!page || !conflict.registered || !sameResource(page.resource, conflict.registered))
        protocol('The file identity review belongs to another original directory.')
    }
    return { catalog, graph }
  } catch (error) {
    if (error instanceof AgentMuxError && error.code === 'CONTROL_PROTOCOL_ERROR') throw error
    return protocol(error instanceof Error ? error.message : 'The original Note graph snapshot could not be confirmed.')
  }
}
/** Later saved bytes cannot be displayed as the body of an earlier graph observation. */
export function noteContentMatchesGraph(snapshot: NotebookGraphSnapshot, content: NoteContentObservation): boolean {
  if (content.status !== 'read') return false
  const observed = snapshot.graph.observations.find(item => item.noteId === content.noteId && sameResource(item.resource, content.resource))
  return Boolean(!snapshot.graph.duplicateNoteIds.includes(content.noteId) && observed?.status === 'read' && content.actualNoteId === content.noteId &&
    noteContentInCatalogScope(snapshot.catalog, content) && observed.revision === content.revision && observed.kind === content.kind)
}
