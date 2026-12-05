// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseFileHistoryResult, parseFileReadResult } from '@agentmux/core/files'
import { AgentMuxNotesStorage, AgentMuxNotebookStore, notesStorageInspection, noteHistoryRevision, type NoteResource } from '@agentmux/core/notebook-store'
import { directoryIdentity, workspaceZoneId } from '@agentmux/core/space-identity'
import { NOTES_WORKSPACE_ID } from '@agentmux/host/notes-library'
import { newNoteDocument, recallCardNoteBlock, serializeNoteDocument } from '@agentmux/client-ui/note/note-document'
import { fixturePath } from '../../../test/fixture-values.mjs'
import { api } from '../src/renderer/src/lib/api'
import { useNotebookLibrary } from '../src/renderer/src/lib/notebook-library'
import { checkRecallCard } from '../src/renderer/src/lib/recall-card-capture'
import { recallIntentKey, restoreRecallCardIntents, type RecallCardIntent } from '../src/renderer/src/lib/recall-card-intent'
import * as workbench from '../src/renderer/src/store'
import { composerConfig } from './helpers/composer-dom-fixture'

const roots: string[] = []
const original = workbench.useAppStore.getState()
const library = useNotebookLibrary.getState()
const from = { hostId: 'local', workspaceId: NOTES_WORKSPACE_ID, workspacePath: fixturePath('prior'), path: 'original.recall.md' }
const to = { ...from, workspacePath: fixturePath('moved') }
const noteId = 'original-note'
const move = { noteId, from, to }
const snapshot = {
  directory: to.workspacePath, catalogPath: fixturePath('moved/catalog'), operation: null,
  resourceChanges: [move], directoryChanges: [{ from: from.workspacePath, to: to.workspacePath }],
  coverage: { resourceChanges: 'retained-committed-operations', directoryChanges: 'retained-committed-operations', conversionIssues: 'latest-directory-observation' } as const
}
const intent: RecallCardIntent = {
  card: { id: 'point', title: 'Decision', routeHostId: 'local', reference: { hostId: 'local', agentSessionId: 'agent',
    source: { kind: 'native', providerId: 'provider', nativeSessionId: 'source', recordId: 'message' } } },
  operationId: 'original-block', writeAttempt: 'original-edit', phase: 'checking',
  location: { noteId, resource: from, zoneId: 'notebook-zone' }
}
const key = recallIntentKey(intent.card)
const factory = (resource: NoteResource) => workspaceZoneId(directoryIdentity(resource.hostId, resource.workspacePath), resource.workspaceId)
afterEach(async () => {
  vi.restoreAllMocks()
  workbench.useAppStore.setState(original, true)
  useNotebookLibrary.setState(library, true)
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

it.each(['dedicated', 'factory'])('checks the same edit after a library move and reuse of the old folder (%s Zone)', async kind => {
  const root = await mkdtemp(join(tmpdir(), 'recall-card-move-'))
  roots.push(root)
  const old = { ...from, workspacePath: join(root, 'old') }, moved = { ...to, workspacePath: join(root, 'moved') }
  await mkdir(old.workspacePath)
  const storage = new AgentMuxNotesStorage(join(root, 'state', 'location.json'), old.workspacePath)
  const store = new AgentMuxNotebookStore(join(old.workspacePath, 'notebooks.root.json'))
  const zoneId = kind === 'factory' ? factory(old) : intent.location.zoneId
  const currentZone = kind === 'factory' ? factory(moved) : zoneId
  const workspace = { ...composerConfig.workspaces[0]!, id: NOTES_WORKSPACE_ID, path: moved.workspacePath }
  workbench.useAppStore.setState({
    config: { ...composerConfig, workspaces: [workspace, { ...workspace, id: 'unrelated', path: old.workspacePath }] },
    spaceZoneBindings: kind === 'factory' ? {} : { [zoneId]: { workspaceId: workspace.id, spaceId: directoryIdentity(old.hostId, old.workspacePath), directoryPath: old.workspacePath } },
    recallCardIntents: restoreRecallCardIntents({ [key]: { ...intent, location: { ...intent.location, resource: old, zoneId } } })
  })
  const note = newNoteDocument('Existing note', noteId, 'first-block', 'Original')
  const beforeContent = serializeNoteDocument(note)
  note.content.content!.push(recallCardNoteBlock(intent.card, intent.operationId, []))
  const content = serializeNoteDocument(note), revision = noteHistoryRevision(content)
  const actor = { kind: 'user', id: 'reader' } as const
  await writeFile(join(old.workspacePath, old.path), content)
  await store.apply({ expectedRevision: 0, operationId: 'register-note', change: { kind: 'register', noteId, title: 'Original', resource: old } }, actor)
  await store.recordHistory({
    noteId, resource: old, originalResource: old, eventId: 'original-edit', batchId: 'batch', sequence: 0,
    at: 1, actor, parentEventId: null, status: 'committed', operation: 'edit', requestFingerprint: noteHistoryRevision('request'),
    baseRevision: noteHistoryRevision(beforeContent), beforeContent, content, revision
  })
  await storage.change({ operationId: 'move-original', expectedDirectory: old.workspacePath, directory: moved.workspacePath })
  const replacement = serializeNoteDocument(newNoteDocument('Other note', 'unrelated-note', 'other-block'))
  await writeFile(join(old.workspacePath, old.path), replacement, { flag: 'wx' })
  const reopened = new AgentMuxNotesStorage(storage.locatorPath, old.workspacePath)
  const snapshot = notesStorageInspection(await reopened.inspect())
  // Unrelated receipts in the retained timeline must not add file or history reads.
  if (kind === 'factory') snapshot.resourceChanges.unshift(...Array.from({ length: 100 }, (_, index) => ({
    noteId: 'other-' + index, from: { ...old, path: index + '.recall.md' }, to: { ...moved, path: index + '.recall.md' }
  })))
  const current = new AgentMuxNotebookStore(undefined, reopened)
  vi.spyOn(api.notebooks, 'read').mockImplementation(() => current.read())
  const mapping = { ...moved, zoneId: currentZone, zonePath: moved.workspacePath }
  const read = vi.spyOn(api.files, 'readPublic').mockImplementation(async query => {
    const content = await readFile(join(query.expectedResource.workspacePath, query.path), 'utf8')
    return parseFileReadResult({ resource: mapping, result: { status: 'read', document: { path: query.path, content, revision: noteHistoryRevision(content) } } }, query)
  })
  const history = vi.spyOn(api.files, 'historyPublic').mockImplementation(async query => parseFileHistoryResult({
    resource: mapping, result: await current.readHistory({ noteId: query.noteId, resource: moved, eventId: query.eventId! })
  }, query))
  const write = vi.spyOn(api.files, 'writePublic'), create = vi.spyOn(api.files, 'createPublic')
  vi.spyOn(workbench, 'persistRecallCardIntent').mockResolvedValue(undefined)
  await workbench.applyNotesStorageSnapshot(snapshot)
  const relocated = workbench.useAppStore.getState().recallCardIntents
  expect(relocated[key]).toEqual({ ...intent, location: { ...intent.location, resource: moved, zoneId: currentZone } })
  await workbench.applyNotesStorageSnapshot(snapshot)
  expect(workbench.useAppStore.getState().recallCardIntents).toBe(relocated)
  await expect(checkRecallCard(intent.card, intent.operationId)).resolves.toMatchObject({ page: { noteId, resource: moved }, blockId: intent.operationId })
  expect(read).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ zoneId: currentZone, path: moved.path, expectedResource: expect.objectContaining({ workspacePath: moved.workspacePath }) }))
  expect(history).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ noteId, eventId: intent.writeAttempt, expectedResource: mapping }))
  expect(await readFile(join(old.workspacePath, old.path), 'utf8')).toBe(replacement)
  expect(write).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
})

it('keeps the original intent without a matching committed file and directory move', async () => {
  const retained = { [key]: intent }
  workbench.useAppStore.setState({ recallCardIntents: retained })
  await workbench.applyNotesStorageSnapshot({ ...snapshot, resourceChanges: [], directoryChanges: [], operation: {
    phase: 'prepared', operationId: 'pending', kind: 'move', expectedDirectory: from.workspacePath, directory: to.workspacePath, resourceChanges: [move]
  } })
  await workbench.applyNotesStorageSnapshot({ ...snapshot, directoryChanges: [] })
  await workbench.applyNotesStorageSnapshot({ ...snapshot, resourceChanges: [
    { ...move, noteId: 'another-note' },
    { ...move, from: { ...from, path: 'another.recall.md' } },
    { ...move, to: { ...to, workspacePath: fixturePath('other') } },
    { ...move, to: { ...to, path: 'another.recall.md' } },
    { ...move, to: { ...to, hostId: 'remote' } },
    { ...move, to: { ...to, workspaceId: 'other' } },
    { ...move, conversion: { sourceRevision: 'before', targetRevision: 'after' } }
  ] })
  expect(workbench.useAppStore.getState().recallCardIntents).toBe(retained)
  expect(retained[key]!.location.resource).toEqual(from)
})
