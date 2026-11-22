import type { NoteResource } from '@agentmux/core/notebook-catalog'

/** Stable filesystem resource identity; display Zones and execution cwd remain independent. */
export const NOTES_WORKSPACE_ID = '__notes__'
export const NOTES_WORKSPACE_NAME = 'Recall'

export function selectedNoteRecoveryRoots(libraryId: string, candidates: unknown): NoteResource[] {
  if (!Array.isArray(candidates)) return []
  return candidates.flatMap(value => {
    if (!value || typeof value !== 'object' || value.libraryId !== libraryId) return []
    const { hostId, workspaceId, workspacePath } = value as Record<string, unknown>
    return typeof hostId === 'string' && hostId && typeof workspaceId === 'string' && workspaceId && typeof workspacePath === 'string' && workspacePath
      ? [{ hostId, workspaceId, workspacePath, path: '.' }] : []
  })
}
