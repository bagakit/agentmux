import { useMemo } from 'react'
import { isNoteMarkdownPath } from '@agentmux/core/note-format-metadata'
import type { NoteSource } from './note-knowledge'
import { parseNoteFile } from './note-knowledge'
import { useNotebookLibrary, sameNoteResource } from './notebook-library'
import { documentKey } from './workbench-tabs'
import type { AppState } from '../store'
import { useWorkfaceField } from './use-observed-app-store'
import type { FileDocument, WorkspaceRecord } from '../../../shared/contracts'

/** Prefer the already parsed original source; the exact catalog is only a display fallback. */
function noteSourceTitle(catalog: ReturnType<typeof useNotebookLibrary.getState>['state'], workspaces?: readonly WorkspaceRecord[]) {
  return (source: Pick<NoteSource, 'location' | 'note'>): string | undefined => {
    if (source.note.title !== undefined) return source.note.title
    const page = catalog?.pages[source.note.noteId]
    const workspace = workspaces?.find(item => item.id === source.location.workspaceId)
    return page && workspace && sameNoteResource(page.resource, { hostId: workspace.hostId, workspaceId: workspace.id,
      workspacePath: workspace.path, path: source.location.path }) ? page.title : undefined
  }
}

export function useNoteSourceTitle(enabled = true) {
  const catalog = useNotebookLibrary(state => enabled ? state.state : null)
  const workspaces = useWorkfaceField('config', config => enabled ? config?.workspaces : undefined, enabled)
  return useMemo(() => noteSourceTitle(catalog, workspaces), [catalog, workspaces])
}

/** Reuse the immutable document parser shared with the Note reader. No discovery or IO. */
export function useNoteFileName(workspaceId: string | undefined, path: string | undefined): string | undefined {
  const key = workspaceId && path && isNoteMarkdownPath(path) ? documentKey(workspaceId, path) : undefined
  const document = useWorkfaceField('documents', documents => key ? documents[key] : undefined, Boolean(key))
  const name = useNoteSourceTitle(Boolean(document))
  return noteFileName(document, workspaceId, path, name)
}

/** One-shot requests read the same title without adding another library or document listener. */
export function currentNoteFileName(state: Pick<AppState, 'documents' | 'config'>, workspaceId: string, path: string) {
  const document = isNoteMarkdownPath(path) ? state.documents[documentKey(workspaceId, path)] : undefined
  return noteFileName(document, workspaceId, path, noteSourceTitle(useNotebookLibrary.getState().state, state.config?.workspaces))
}

function noteFileName(document: FileDocument | undefined, workspaceId: string | undefined, path: string | undefined,
  name: ReturnType<typeof noteSourceTitle>) {
  if (!document || !workspaceId || !path) return undefined
  const read = parseNoteFile(document)
  if (read.status !== 'valid') return undefined
  return name({ location: { workspaceId, path }, note: read.note })
}
