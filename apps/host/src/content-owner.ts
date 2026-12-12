import { projectLinks } from './project-links.js'
import { applyProjectTemplate } from './project-template.js'
import { projectKnowledge, changeProjectSource } from './project-knowledge.js'
import { parseTopicParams, type TopicMethod, type TopicParams, type TopicResult, type AgentMuxRpcCallContext } from '@agentmux/core'
import { HostAgentPromotions } from './agent-promotion.js'
import { assertPromotionEnabled } from './promotion-policy.js'
import { FileMutationObservations } from './file-mutation-observations.js'
import { dirname, join } from 'node:path'
import { AgentMuxError, spatialCatalog, type AgentMuxClient, type AgentMuxSpatialStateStore, type AgentMuxRpcServiceOptions, type AgentMuxRpcFilesOwner, type NotebookObservationPort } from '@agentmux/core'
import { AgentMuxNotebookStore, AgentMuxNotesStorage } from '@agentmux/core/notebook-store'
import type { NoteResource } from '@agentmux/core/notebook-catalog'
import { createHostWorkspaceResources, type HostWorkspaceResources } from './workspace-resources.js'
import { OrdinaryWorkspaceFiles } from './ordinary-files.js'
import type { WorkspaceRecord, WorkspaceFiles } from './content-types.js'
import { FileReadOwner } from './file-read-owner.js'
import { NameChangeAudit } from './name-change-audit.js'
import { assertPrimaryMoteRetained, retainNotesAuthorityPaths } from './workspace-retention.js'
import { resolve } from 'node:path'
import { FilePathMutations } from './file-path-mutations.js'
import { FileDeleteHistory } from './file-delete-history.js'
import { NoteFileWriter } from './note-file-writer.js'
import { NotebookCopyOwner } from './notebook-copy-owner.js'
import { NoteTitleFileWriter } from './note-title-file-writer.js'
import { NotebookObservationOwner } from './notebook-observation-owner.js'
import { selectedNoteRecoveryRoots } from './notes-library.js'
import { NoteSharedBlockOwner } from './note-shared-block-owner.js'
import { NoteSharedUndoOwner } from './note-shared-undo-owner.js'
import { NoteSharedFileDeleteOwner } from './note-shared-file-delete-owner.js'
import { writeOriginalNoteResource } from './note-resource-write.js'
import { readOriginalMoteConfiguration } from './mote-resources.js'
import { ScratchTopics } from './mote-resources.js'
import { MoteConnectionTargetOwner } from './mote-connection-target.js'
import { SCRATCH_WORKSPACE_ID } from './mote-topic-model.js'
import { TopicKnowledgeOwner } from './topic-knowledge.js'
import { topicStorageMaintenance } from './topic-storage-upgrade.js'
import { TopicSpatialOwner } from './topic-spatial-owner.js'
import { TopicSearchHistoryOwner } from './topic-search-history.js'

import { createHostMoteGroupFiles } from './mote-group-files.js'
import type { HostMoteGroupFiles } from './mote-group.js'

export { upgradeTopicStorage } from './topic-storage-upgrade.js'

type ContentPorts = { topicStorage: ReturnType<typeof topicStorageMaintenance>; moteGroupFiles: HostMoteGroupFiles; moteTargets: MoteConnectionTargetOwner<WorkspaceRecord> } & Pick<AgentMuxRpcServiceOptions, 'files' | 'topics' | 'notebookStore' | 'notebookObservation' | 'agentPromotions'>
/** Borrows the original configuration, spatial graph and Notes storage. No Desktop connection. */
export function createHostContent(options: {
  configurationPath: string
  spatial: AgentMuxSpatialStateStore
  storage?: AgentMuxNotesStorage
  files?: OrdinaryWorkspaceFiles
  resources?: HostWorkspaceResources
  directoryScope?: (isRelated: (cwd: string) => Promise<boolean>) => ReturnType<AgentMuxClient['retainExecutionDirectoryMutation']>
}): ContentPorts {
  const storage = options.storage ?? new AgentMuxNotesStorage()
  const ordinary = options.files ?? new OrdinaryWorkspaceFiles()
  const scratch = new ScratchTopics({ files: ordinary })
  const history = new TopicSearchHistoryOwner(join(dirname(options.configurationPath), 'topic-search-history.json'))
  const resources = options.resources ?? createHostWorkspaceResources(options.configurationPath,options.spatial)
  const configuration = resources.read
  const titleWorkspace = async (resource: NoteResource): Promise<WorkspaceRecord | undefined> => {
    const matches = (await configuration()).workspaces.filter(workspace => workspace.id === resource.workspaceId)
    const current = matches.length === 1 ? matches[0] : undefined
    return current?.hostId === resource.hostId && current.path === resource.workspacePath && current.hostId === 'local' ? current : undefined
  }
  const local = (workspace: WorkspaceRecord): WorkspaceRecord => {
    if (workspace.hostId !== 'local') throw new AgentMuxError('Use the original remote Host for this file. Its reference, files and Agents are retained.', 'FILE_HOST_UNAVAILABLE')
    return workspace
  }
  const files: WorkspaceFiles = {
    read: (workspace, path, budget) => ordinary.read(local(workspace), path, budget),
    readDirectory: (workspace, path) => ordinary.readDirectory(local(workspace), path),
    listFiles: (workspace, path, limit, context) => ordinary.listFiles(local(workspace), path, limit, context),
    write: (workspace, input, context) => ordinary.write(local(workspace), input, context),
    writeBytes: (workspace, input) => ordinary.writeBytes(local(workspace), input),
    deleteExact: (workspace, input) => ordinary.deleteExact(local(workspace), input)
  }
  const notebookStore: AgentMuxNotebookStore = new AgentMuxNotebookStore(undefined, storage, {
    observeCopy: async (...args) => (await owners()).copy.observe(...args),
    copyNote: async (...args) => (await owners()).copy.apply(...args),
    verifyExternalRelocation: async (snapshot, change, phase) => (await owners()).observation.verifyExternalRelocation(snapshot, change, phase),
    title: {
    inspect: operationId => titleWriter.inspect(operationId),
    write: async intent => {
      const owner = await titleWorkspace(intent.resource)
      return owner ? titleWriter.write(owner, intent) : { status: 'unavailable', operationId: intent.operationId, reason: 'The exact original Host/Workspace is unavailable; no title write was issued.' }
    },
    current: async (noteId, resource) => {
      const owner = await titleWorkspace(resource)
      if (!owner) return { status: 'unknown', noteId, resource, reason: 'The exact original Host/Workspace mapping is unavailable.' }
      const observed = await titleWriter.current(owner, noteId, resource)
      return await titleWorkspace(resource) ? observed : { status: 'unknown', noteId, resource, reason: 'The original Host/Workspace mapping changed during this title read.' }
    }
  } })
  const titleWriter: NoteTitleFileWriter = new NoteTitleFileWriter(files, notebookStore)
  const effects = new FileMutationObservations()
  const pathMutations = new FilePathMutations({ effects, directory: join(dirname(options.configurationPath), 'file-path-mutations'), files: ordinary,
    noteLease: work => notebookStore.runWithWriteLease(work),
    retainPaths: async (workspace, paths) => {
      const current = await configuration()
      if (!current.complete) throw new AgentMuxError('The original primary Mote configuration is unconfirmed.', 'FILE_WORKSPACE_UNAVAILABLE')
      const primary = current.workspaces.filter(item => item.id === SCRATCH_WORKSPACE_ID)
      if (primary.length > 1) throw new AgentMuxError('The original primary Mote Workspace is ambiguous.', 'FILE_WORKSPACE_UNAVAILABLE')
      const originalPrimary = primary[0] && structuredClone(primary[0]), logical = paths.map(path => resolve(workspace.path, path))
      const notesRetained = await retainNotesAuthorityPaths(await storage.retainedFilePaths())
      const assert = async (physical: readonly { root: string; path: string }[]) => {
        const targets = [...logical, ...physical.map(value => resolve(value.root, value.path))]
        await notesRetained(targets)
        for (const target of targets) await assertPrimaryMoteRetained(workspace, target, async () => originalPrimary)
      }
      await assert([])
      return assert
    },
    notes: { plan: (from, to) => notebookStore.planFileRelocation(from, to), apply: (plan, operationId, actor) => notebookStore.applyFileRelocation(plan, operationId, actor) },
    deleteHistory: (workspace, input, digest, actor) => new FileDeleteHistory(notebookStore, ordinary, workspace, input, digest, actor),
    deleteSnapshots: input => notebookStore.fileDeleteSnapshots(input),
    nameAudit: new NameChangeAudit(options.spatial),
    ...(options.directoryScope ? { directoryScope: options.directoryScope } : {}) })
  const owners = async (workspaceId?: string) => {
    // One original metadata observation per operation, never a competing configuration owner.
    const current = await configuration(workspaceId)
    const workspace = (id: string) => { const matches = current.workspaces.filter(item => item.id === id); return matches.length === 1 ? matches[0] : undefined }
    const observation = new NotebookObservationOwner({ files, workspace, metadata: notebookStore,
      recoveryRoots: libraryId => selectedNoteRecoveryRoots(libraryId, current.noteRecoveryRoots) })
    const writer = new NoteFileWriter(files, { state: () => notebookStore.read(), readLibrary: () => notebookStore.readLibrary(), owner: observation }, notebookStore)
    const guarded = <T>(owner: WorkspaceRecord, input: { path: string }, save: (workspace: WorkspaceRecord) => Promise<T>) => writeOriginalNoteResource(storage, owner, input, save)
    let shared: NoteSharedBlockOwner
    const publicFiles = new FileReadOwner({ effects,
      paths: {
        stat: (owner, path, includeRevision) => pathMutations.stat(local(owner), path, includeRevision),
        mkdir: (owner, input, context) => pathMutations.mkdir(local(owner), input, context),
        move: (owner, input, context) => pathMutations.move(local(owner), input, context),
        delete: (owner, input, context) => pathMutations.delete(local(owner), input, context),
        deleteSnapshots: (input, context) => pathMutations.deleteSnapshots(input, context),
        inspect: (input, context, owner) => pathMutations.inspect(input, context, owner ? local(owner) : undefined)
      },
      catalog: async () => { const state = await options.spatial.read(); return state ? spatialCatalog(state.graph) : null },
      exactZone: (zoneId, spaceId) => options.spatial.readSpaceZone(zoneId, spaceId),
      retiredZone: async id => (await options.spatial.read())?.graph.resources['zone:' + id],
      workspace,
      topicForDirectory: (owner, directory) => scratch.readForDirectory(owner, directory),
      share: { share: (input, context) => shared.share(input, context), undoShare: (input, context) => shared.undoShare(input, context), inspectShare: (input, context) => shared.inspectShare(input, context) },
      files: {
        read: writer.read.bind(writer), listFiles: files.listFiles.bind(files), readDirectory: files.readDirectory.bind(files), history: writer.history.bind(writer),
        write: (owner, input, context) => guarded(owner, input, actual => writer.write(actual, input, context)),
        writeBytes: (owner, input) => guarded(owner, input, actual => files.writeBytes(actual, input)),
        restore: (owner, input, context) => guarded(owner, input, actual => writer.restore(actual, input, context)),
        undo: (owner, input, context) => guarded(owner, input, actual => writer.undo(actual, input, context)),
        writeSharedUndo: (owner, input, context, action, transferred) => guarded(owner, input, actual => writer.writeSharedUndo(actual, input, context, action, transferred)),
        createShared: (owner, input, context, source) => guarded(owner, input, actual => writer.createShared(actual, input, context, source))
      }
    })
    const deletion = new NoteSharedFileDeleteOwner(files, notebookStore)
    const undo = new NoteSharedUndoOwner({ metadataPaths: () => notebookStore.metadataAuthorityPaths,
      files, workspaces: configuration, target: publicFiles.targetForNote.bind(publicFiles),
      read: publicFiles.read.bind(publicFiles), write: publicFiles.write.bind(publicFiles), writeInverse: publicFiles.writeSharedInverse.bind(publicFiles),
      history: notebookStore.readHistory.bind(notebookStore), operation: notebookStore.readHistoryOperation.bind(notebookStore), lease: notebookStore.runWithWriteLease.bind(notebookStore),
      delete: async (resource, input, context) => {
        const owner = await titleWorkspace(resource)
        return owner ? guarded(owner, input, actual => deletion.delete(actual, input, context)) : { status: 'unknown', code: 'NOTE_RESOURCE_CHANGED', message: 'The exact original shared deletion resource changed.' }
      }
    })
    shared = new NoteSharedBlockOwner({ undo, files: { read: publicFiles.read.bind(publicFiles), write: publicFiles.write.bind(publicFiles), createShared: publicFiles.createShared.bind(publicFiles), writeInverse: publicFiles.writeSharedInverse.bind(publicFiles) }, historyOperation: notebookStore.readHistoryOperation.bind(notebookStore), withWriteLease: notebookStore.runWithWriteLease.bind(notebookStore) })
    const copy = new NotebookCopyOwner({ workspace, observation, metadata: notebookStore,
      files: { read: files.read, write: (owner, input, context) => guarded(owner, input, actual => files.write(actual, input, context)) } })
    return { files: publicFiles, observation, workspace, copy }
  }
  const publicFiles: AgentMuxRpcFilesOwner = {
    watchMutations: async (...args) => (await owners()).files.watchMutations(...args),
    stat: async (...args) => (await owners()).files.stat(...args),
    mkdir: async (...args) => (await owners()).files.mkdir(...args),
    move: async (...args) => (await owners()).files.move(...args),
    delete: async (...args) => (await owners()).files.delete(...args),
    deleteSnapshots: async (...args) => (await owners()).files.deleteSnapshots(...args),
    inspectMutation: async (...args) => (await owners()).files.inspectMutation(...args),
    read: async (...args) => (await owners(args[0].expectedResource.workspaceId)).files.read(...args),
    list: async (...args) => (await owners()).files.list(...args),
    write: async (...args) => (await owners()).files.write(...args),
    create: async (...args) => (await owners()).files.create(...args),
    import: async (...args) => (await owners()).files.import(...args),
    history: async (...args) => (await owners()).files.history(...args),
    restore: async (...args) => (await owners()).files.restore(...args),
    undo: async (...args) => (await owners()).files.undo(...args),
    share: async (...args) => (await owners()).files.share(...args),
    inspectShare: async (...args) => (await owners()).files.inspectShare(...args),
    undoShare: async (...args) => (await owners()).files.undoShare(...args)
  }
  const notebookObservation: NotebookObservationPort = {
    content: async (...args) => (await owners()).observation.content(...args),
    graph: async (...args) => (await owners()).observation.graph(...args),
    resolve: async (...args) => (await owners()).observation.resolve(...args),
    scan: async (...args) => (await owners()).observation.scan(...args)
  }
  const agentPromotions = new HostAgentPromotions({ configurationPath: options.configurationPath, spatial: options.spatial, scratch,
    workspace: async () => {
      const current = await configuration(), matches = current.workspaces.filter(value => value.id === SCRATCH_WORKSPACE_ID)
      if (matches.length !== 1) throw new AgentMuxError('The original Mote content Workspace is unconfirmed. Existing Agents and promotions are retained.', 'AGENT_PROMOTION_RESOURCE_UNAVAILABLE')
      return matches[0]!
    } })
  const workspace = async (id: string) => {
    const matches = (await configuration()).workspaces.filter(workspace => workspace.id === id)
    return matches.length === 1 ? matches[0] : undefined
  }
  const moteTargets = new MoteConnectionTargetOwner({ workspace,
    topology: async () => (await options.spatial.read())?.graph ?? null,
    topicForDirectory: (owner, directory) => scratch.readForDirectory(owner, directory) })
  const topicStorage = topicStorageMaintenance({ state: options.spatial, files: ordinary,
    workspace: () => workspace(SCRATCH_WORKSPACE_ID) })
  return { files: publicFiles, moteTargets, topicStorage,
    moteGroupFiles: createHostMoteGroupFiles({ spatial: options.spatial, workspace, topics: scratch, files: ordinary }), notebookStore, notebookObservation, agentPromotions, topics: {
    call: async <M extends TopicMethod>(method: M, params: TopicParams<M>, context?: AgentMuxRpcCallContext): Promise<TopicResult<M>> => {
      const content = await owners()
      if (method === 'topic.project.links' || method === 'topic.project.link') {
        const input = method === 'topic.project.link' ? parseTopicParams('topic.project.link', params) : parseTopicParams('topic.project.links', params)
        return await projectLinks(input, content, options.spatial, context) as TopicResult<M>
      }
      if (method === 'topic.knowledge.project') return await projectKnowledge(parseTopicParams('topic.knowledge.project', params), content.files, options.spatial, context) as TopicResult<M>
      if (method === 'topic.knowledge.source') return await changeProjectSource(parseTopicParams('topic.knowledge.source', params), content.files, options.spatial, context) as TopicResult<M>
      if (method === 'topic.knowledge.template') return await applyProjectTemplate(parseTopicParams('topic.knowledge.template', params), content.files, options.spatial, context) as TopicResult<M>
      const workspace = () => {
        const original = content.workspace(SCRATCH_WORKSPACE_ID)
        if (!original) throw new AgentMuxError('The original Topics Workspace is unconfirmed. Content, spatial references and Agents are retained.', 'TOPIC_WORKSPACE_UNAVAILABLE')
        return original
      }
      const topics = new TopicKnowledgeOwner(scratch, files, workspace, history, () => assertPromotionEnabled(options.configurationPath))
      topics.setFileReadPort(content.files)
      topics.setSpatialPort(new TopicSpatialOwner({ state: options.spatial, workspace, topics: () => topics.listTopicSnapshots(), categories: () => topics.listCategories(), ensureDefaultCategory: () => topics.ensureDefaultCategoryContent() }))
      const result = await topics.call(method, params, context)
      topicStorage.changed(method, result)
      return result
    }
  } }
}
