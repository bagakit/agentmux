import { notesStorageInspection, parseNotesStorageParams, type NotesStorageMethod, type NotesStorageParamsMap, type NotesStorageResultMap } from '@agentmux/core'
import { writeOriginalNoteResource } from '@agentmux/host/note-resource-write'
import { mintObjectId } from '@agentmux/core/object-id'
import { LEGACY_NOTE_FILE_EXTENSION } from '@agentmux/core/note-format-metadata'
import { AgentMuxNotesStorage, validateNotesStorageChange, type NotesStorageChange, type NotesStorageSnapshot } from '@agentmux/core/notebook-store'
import type { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import type { WorkspaceRecord, WorkspaceFileWriteInput } from '../shared/contracts.js'
import type { ConfigOwner } from './config-owner.js'
import { NOTES_WORKSPACE_ID, NOTES_WORKSPACE_NAME } from '@agentmux/host/notes-library'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { workspaceLocationKey } from './workspace-location.js'
import { dirname, join, resolve } from 'node:path'

import { reconcileNotesSpatialResources } from '../shared/notes-storage-reconciliation.js'
import { prepareLegacyNotesConversion, prepareLegacyPendingConversion } from './note-legacy-conversion.js'
/** Host adapter; the Core locator remains the only directory setting authority. */
export class NotesStorageOwner {
  constructor(private readonly config: ConfigOwner, private readonly spatial: AgentMuxSpatialStateStore, private readonly publish: (snapshot: NotesStorageSnapshot) => void, readonly storage = new AgentMuxNotesStorage()) {}
  inspect(operationId?: string) { return this.storage.inspect(operationId) }
  async call<M extends NotesStorageMethod>(method: M, params: NotesStorageParamsMap[M]): Promise<NotesStorageResultMap[M]> {
    const input = parseNotesStorageParams(method, params)
    return notesStorageInspection(method === 'notebook.storage.inspect'
      ? await this.inspect(input.operationId) : await this.change(input as NotesStorageChange))
  }

  async initialize() {
    const legacyCatalogPath = join(dirname(this.storage.locatorPath), 'notebooks.json')
    await this.storage.importLegacyCatalog(legacyCatalogPath)
    const pending = (await this.inspect()).operation
    const stagingDirectory = join(dirname(this.storage.locatorPath), 'note-conversion-staging')
    if (pending && !pending.database) await this.storage.recoverLegacyOperation(pending.operationId,
      operation => prepareLegacyPendingConversion(operation, stagingDirectory))
    else await this.storage.resume()
    const current = await this.inspect()
    await this.convertMarkdown(current.directory, 'convert-original-note-markdown:' + mintObjectId())
    const scratch = this.config.current.workspaces.find(w => w.id === SCRATCH_WORKSPACE_ID)
    if (scratch) {
      const adopted = await this.storage.bootstrap({ catalogPath: legacyCatalogPath, workspace: scratch, destinationWorkspaceId: NOTES_WORKSPACE_ID })
      if (adopted.operation?.resourceChanges.some(change => change.from.workspaceId === SCRATCH_WORKSPACE_ID &&
        change.to.workspaceId === NOTES_WORKSPACE_ID && change.to.path.toLowerCase().endsWith(LEGACY_NOTE_FILE_EXTENSION))) {
        await this.convertMarkdown(adopted.directory, 'rename-adopted-note-markdown:' + mintObjectId())
      }
    }
    return this.reconcile(await this.inspect())
  }
  async change(input: NotesStorageChange) {
    validateNotesStorageChange(input)
    const current = await this.inspect()
    if (current.operation?.operationId === input.operationId && (current.operation.expectedDirectory !== resolve(input.expectedDirectory) || current.operation.directory !== resolve(input.directory))) throw Object.assign(new Error('This operation identity belongs to a different original Notes request. Keep the original operation and inspect it.'), { code: 'NOTES_STORAGE_INPUT_INVALID' })
    if (current.operation?.operationId === input.operationId && (current.operation.kind === 'convert' || !current.operation.database)) {
      if (!current.operation.database) await this.storage.recoverLegacyOperation(input.operationId,
        operation => prepareLegacyPendingConversion(operation, join(dirname(this.storage.locatorPath), 'note-conversion-staging')))
      else await this.storage.resume()
      return this.reconcile(await this.inspect(input.operationId))
    }
    if (input.directory === current.directory && input.expectedDirectory === current.directory) return this.reconcile(await this.convertMarkdown(current.directory, input.operationId))
    if (this.config.current.workspaces.some(workspace => workspace.id !== NOTES_WORKSPACE_ID && workspaceLocationKey(workspace.hostId, workspace.path) === workspaceLocationKey('local', input.directory))) throw Object.assign(new Error('This directory already belongs to another Workspace. Choose a separate Notes directory; the original files and workspace are kept.'), { code: 'NOTES_STORAGE_INPUT_INVALID' })
    return this.reconcile(await this.storage.change(input))
  }
  async write<T>(workspace: WorkspaceRecord, input: Pick<WorkspaceFileWriteInput, 'path'>, save: (owner: WorkspaceRecord) => Promise<T>): Promise<T> {
    return writeOriginalNoteResource(this.storage, workspace, input, save)
  }

  private convertMarkdown(directory: string, operationId: string) {
    return this.storage.convert({ operationId, expectedDirectory: directory },
      snapshot => prepareLegacyNotesConversion(snapshot, { directory,
        stagingDirectory: join(dirname(this.storage.locatorPath), 'note-conversion-staging'), workspaces: this.config.current.workspaces }))
  }

  async confirmResources(snapshot: NotesStorageSnapshot) {
    for (let attempt = 0; ; attempt++) {
      const state = await this.spatial.readForLayout()
      if (!state) break
      const graph = reconcileNotesSpatialResources(state.graph, snapshot.resourceChanges, snapshot.directoryChanges)
      if (graph === state.graph) break
      try { await this.spatial.commit({ expectedRevision: state.revision, graph }); break }
      catch (error) {
        if ((error as { code?: string }).code !== 'SPATIAL_STATE_CONFLICT' || attempt >= 2) throw error
        // Rebase only this resource mapping on the latest graph; keep concurrent layout edits.
      }
    }
    await this.config.update(current => { const original = current.workspaces.find(w => w.id === NOTES_WORKSPACE_ID)
      if (original?.path === snapshot.directory) return current
      return { ...current, workspaces: [...current.workspaces.filter(w => w.id !== NOTES_WORKSPACE_ID), { id: NOTES_WORKSPACE_ID, name: NOTES_WORKSPACE_NAME, hostId: 'local', kind: 'folder' as const, path: snapshot.directory }] }
    })
    return snapshot
  }
  private async reconcile(snapshot: NotesStorageSnapshot) {
    await this.confirmResources(snapshot); this.publish(snapshot); return snapshot
  }
}
