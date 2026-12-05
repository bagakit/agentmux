import type { NoteBlock, NoteSource } from '@agentmux/client-ui/note/note-knowledge'
import { readNoteBlockProvenance } from '@agentmux/client-ui/note/note-provenance'
import { notebookFingerprint, type NotebookActor } from '@agentmux/core/notebook-catalog'

/** Unanchored text belongs to its parent. Each independently addressed child has its own edit record. */
export function recallCardUpdate(source: NoteSource | undefined, blockId: string): { at: number; actors: NotebookActor[] } | undefined {
  const root = source?.blocks.get(blockId)?.content
  const actors = new Map<string, NotebookActor>()
  let at = -1
  function visit(node: NoteBlock['content']): boolean {
    if (typeof node.attrs?.blockId === 'string') {
      const edit = readNoteBlockProvenance(node.attrs.provenance)?.lastEdited
      // A missing record could be the newest edit. Never substitute its creator.
      if (!edit) return false
      if (edit.at > at) { at = edit.at; actors.clear() }
      if (edit.at === at) actors.set(notebookFingerprint(edit.actor), edit.actor)
    }
    return node.content?.every(visit) ?? true
  }
  if (root && visit(root) && actors.size) return { at, actors: [...actors.values()] }
}
