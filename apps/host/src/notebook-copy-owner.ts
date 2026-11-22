import { AgentMuxError } from '@agentmux/core'
import { notebookFingerprint, type NotebookActor, type NotebookCopy, type NotebookLibrarySnapshot, type NoteResource } from '@agentmux/core/notebook-catalog'
import { isNoteMarkdownPath, readNoteMarkdownHeader } from '@agentmux/core/note-format'
import { noteHistoryRevision, type NoteHistoryWriteRecord } from '@agentmux/core/note-history'
import type { AgentMuxNotebookStore } from '@agentmux/core/notebook-store'
import { prepareNoteCopy, readNoteDocument } from '@agentmux/client-ui/note/note-document'
import type { WorkspaceFiles, WorkspaceRecord } from './content-types.js'
import type { NotebookObservationOwner } from './notebook-observation-owner.js'

/** Publish only the selected copy. The old Note and its history keep their original owners. */
export class NotebookCopyOwner<W extends WorkspaceRecord = WorkspaceRecord> {
  constructor(private readonly options: {
    workspace(id: string): W | undefined
    files: Pick<WorkspaceFiles<W>, 'read' | 'write'>
    metadata: Pick<AgentMuxNotebookStore, 'readHistoryOperation' | 'recordHistory'>
    observation: Pick<NotebookObservationOwner, 'verifyCopySource'>
  }) {}

  async observe(snapshot: NotebookLibrarySnapshot, change: NotebookCopy, operationId: string): Promise<void> {
    if (!await this.options.metadata.readHistoryOperation('copy:' + operationId))
      await this.options.observation.verifyCopySource(snapshot, change, 'observe')
  }

  async apply(snapshot: NotebookLibrarySnapshot, change: NotebookCopy, actor: NotebookActor, operationId: string): Promise<void> {
    const { source, resource, noteId } = change
    const { files, metadata, observation, workspace } = this.options
    const eventId = 'copy:' + operationId
    const requestFingerprint = noteHistoryRevision(notebookFingerprint([change, actor]))
    const unconfirmed = (message: string, code = 'NOTEBOOK_COPY_UNCONFIRMED') => new AgentMuxError(message, code)
    const owner = (selected: NoteResource) => {
      const current = workspace(selected.workspaceId)
      if (!current || current.hostId !== selected.hostId || current.path !== selected.workspacePath || !isNoteMarkdownPath(selected.path))
        throw unconfirmed('The exact original Recall file and Workspace are required.')
      return { ...current }
    }
    const destination = owner(resource)
    const prior = await metadata.readHistoryOperation(eventId)
    if (prior) {
      if (prior.requestFingerprint !== requestFingerprint)
        throw unconfirmed('This operation ID is already held by another file copy.')
      if (prior.status === 'not-applied')
        throw unconfirmed('The original copy did not write a file. Check the destination and choose a new copy.', 'NOTEBOOK_COPY_NOT_APPLIED')
      const actual = await files.read(destination, resource.path)
      owner(resource)
      if (actual.status !== 'read' || actual.document.revision !== prior.revision || readNoteMarkdownHeader(actual.document.content).noteId !== noteId)
        throw unconfirmed('The saved destination does not confirm this original copy. Inspect this operation before proceeding.')
      // A stable reserved ID and its exact bytes authorize the remaining catalog
      // registration. Only a Files receipt confirms who published those bytes.
      if (prior.status === 'prepared') await metadata.recordHistory({ ...prior, status: 'unconfirmed' })
      return
    }
    await observation.verifyCopySource(snapshot, change, 'exact')
    const original = await files.read(owner(source.resource), source.resource.path)
    owner(source.resource)
    if (original.status !== 'read' || original.document.path !== source.resource.path ||
        original.document.revision !== source.revision || readNoteMarkdownHeader(original.document.content).noteId !== source.noteId)
      throw unconfirmed('The selected Note changed before copying. Check the original files again.', 'NOTEBOOK_COPY_SOURCE_CHANGED')
    const content = prepareNoteCopy(original.document.content, noteId, change.title.trim())
    if (readNoteDocument(content).status !== 'valid') throw unconfirmed('The selected file needs Markdown repair before it can become a new Recall Note.')
    const prepared: NoteHistoryWriteRecord = { eventId, batchId: eventId, sequence: 0, actor, at: Date.now(), operation: 'edit', status: 'prepared',
      noteId, resource, originalResource: resource, requestFingerprint, copy: { operationId, change }, parentEventId: null, baseRevision: null, beforeContent: null,
      revision: noteHistoryRevision(content), content }
    const record = await metadata.recordHistory(prepared)
    const result = await files.write(owner(resource), { path: resource.path, content, expectedRevision: change.mode === 'adopt' ? source.revision : null,
      recallCopy: { noteId, ...(change.mode === 'adopt' ? { fromNoteId: source.noteId } : {}) } },
      { actor, beforeWrite: async () => { owner(resource) } })
    if (result.status !== 'written' || result.revision !== record.revision) {
      const rejected = result.status === 'conflict' || result.status === 'error'
      if (rejected) await metadata.recordHistory({ ...record, status: 'not-applied' })
      throw unconfirmed(result.status === 'error' || result.status === 'unknown' ? result.message : 'The copy destination could not be confirmed.',
        rejected ? 'NOTEBOOK_COPY_NOT_APPLIED' : 'NOTEBOOK_COPY_UNCONFIRMED')
    }
    await metadata.recordHistory({ ...record, status: 'committed', ...(result.fileWitness ? { fileWitness: result.fileWitness } : {}) })
  }
}
