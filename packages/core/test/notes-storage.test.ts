const { fixtureEpoch: _newTailFixtureEpoch } = await vi.hoisted(async () => await import("../../../test/fixture-values.mjs"))
import { fixturePath } from './helpers/fixture-values.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AgentMuxNotebookStore, AgentMuxNotesStorage } from '../src/notebook-store.js'
import { initializeNotebookFiles, writeNotebookFiles, readNotebookFiles } from '../src/notebook-files.js'
import { AgentMuxRpcService } from '../src/public-rpc-service.js'
import { noteHistoryRevision } from '../src/note-history.js'
import { fixtureEpoch as _historyFixtureEpoch } from '../../../test/fixture-values.mjs'

const directorySyncFault = vi.hoisted(() => ({ path: '', attempts: 0, failNext: false }))
vi.mock('node:fs/promises', async importOriginal => {
  const original = await importOriginal<typeof import('node:fs/promises')>()
  return { ...original, open: async (...args: Parameters<typeof original.open>) => {
    const file = await original.open(...args)
    if (String(args[0]) === directorySyncFault.path && args[1] === 'r') {
      const sync = file.sync.bind(file)
      file.sync = async () => {
        directorySyncFault.attempts++
        if (directorySyncFault.failNext) { directorySyncFault.failNext = false; throw new Error('Directory sync unconfirmed') }
        return sync()
      }
    }
    return file
  } }
})
const body = (noteId: string, text: string) => `---\nschema: agentmux.note.md.v1\nnote-id: ${noteId}\n---\n\n${text}\n\n^original-block\n`
const directories: string[] = []
afterEach(async () => { directorySyncFault.path = ''; directorySyncFault.attempts = 0; directorySyncFault.failNext = false; for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true }) })
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'notes-owner-')); directories.push(root)
  const original = join(root, 'original'), target = join(root, 'new library'), location = join(root, 'state', 'notes-location.json')
  await mkdir(original); const bytes = body('original-note', 'Saved content')
  await writeFile(join(original, 'one.recall.md'), bytes)
  const store = new AgentMuxNotebookStore(join(original, 'notebooks.root.json'))
  await store.apply({ expectedRevision: 0, operationId: 'register', change: { kind: 'register', noteId: 'original-note', title: 'Original title', resource: { hostId: 'local', workspaceId: '__notes__', workspacePath: original, path: 'one.recall.md' }, source: { sourceId: 'source-original', url: 'https://example.test', title: 'Source', recordedAt: _newTailFixtureEpoch(0, 0, 1) } } }, { kind: 'user', id: 'original-user' })
  return { root, original, target, location, bytes, storage: new AgentMuxNotesStorage(location, original), before: await store.read() }
}
describe('one durable Notes directory operation', () => {
  it('moves recoverable historical bodies and event identities with the original library', async () => {
    const f = await fixture(), resource = f.before.pages['original-note']!.resource
    const store = new AgentMuxNotebookStore(join(f.original, 'notebooks.root.json'))
    const event = await store.recordHistory({ eventId: 'original-edit-operation', sequence: 0, batchId: 'original-edit-operation',
      noteId: 'original-note', resource, originalResource: { ...resource }, status: 'committed', at: _historyFixtureEpoch(0, 0, 1),
      actor: { kind: 'user', id: 'original-person' }, parentEventId: null, operation: 'edit', requestFingerprint: noteHistoryRevision('original-request'),
      baseRevision: null, beforeContent: null, revision: noteHistoryRevision(f.bytes), content: f.bytes })
    await f.storage.change({ operationId: 'move-with-history', expectedDirectory: f.original, directory: f.target })
    const restarted = new AgentMuxNotebookStore(undefined, new AgentMuxNotesStorage(f.location, f.original))
    const history = await restarted.readHistory({ noteId: event.noteId, resource: { ...resource, workspacePath: f.target }, eventId: event.eventId, includeContent: true })
    expect(history.entries).toHaveLength(1)
    expect(history.entries[0]).toMatchObject({ eventId: event.eventId, sequence: event.sequence, status: 'committed', content: f.bytes,
      originalResource: resource, resource: { ...resource, workspacePath: f.target }, actor: event.actor })
    expect(await readFile(join(f.target, 'one.recall.md'), 'utf8')).toBe(f.bytes)
    await expect(readFile(join(f.original, 'one.recall.md'))).rejects.toMatchObject({ code: 'ENOENT' })
  })
  it('moves real bytes and catalog, preserving identities and source history through a fresh owner', async () => {
    const f = await fixture(), operation = { operationId: 'change-original', expectedDirectory: f.original, directory: f.target }
    const result = await f.storage.change(operation)
    expect(result.directory).toBe(f.target); expect(result.operation?.phase).toBe('committed')
    expect(await readFile(join(f.target, 'one.recall.md'), 'utf8')).toBe(f.bytes)
    await expect(readFile(join(f.original, 'one.recall.md'))).rejects.toMatchObject({ code: 'ENOENT' })
    const restarted = new AgentMuxNotesStorage(f.location, fixturePath("unused")), reopened = new AgentMuxNotebookStore(undefined, restarted)
    const state = await reopened.read()
    expect(state.pages['original-note']).toMatchObject({ noteId: 'original-note', resource: { workspaceId: '__notes__', workspacePath: f.target }, sources: f.before.pages['original-note']!.sources })
    expect(state.trail[0]).toEqual(f.before.trail[0]); expect(state.trail.at(-1)?.action).toBe('relocated')
    expect(await f.storage.change(operation)).toEqual(await restarted.inspect('change-original'))
    expect((await reopened.read()).trail).toHaveLength(2)
    const rpc = new AgentMuxRpcService({ notebookStore: reopened })
    const inspected = await rpc.call('notebook.inspect', { operationId: 'change-original' })
    expect(inspected.storageOperation?.phase).toBe('committed')
  })
  it('retains original catalog and bytes when a target file conflicts, then resumes exactly once', async () => {
    const f = await fixture(); await mkdir(f.target); await writeFile(join(f.target, 'one.recall.md'), 'other data')
    const op = { operationId: 'original-conflict', expectedDirectory: f.original, directory: f.target }
    await expect(f.storage.change(op)).rejects.toMatchObject({ code: 'NOTES_STORAGE_CONFLICT' })
    expect((await f.storage.inspect()).catalogPath).toBe(join(f.original, 'notebooks.root.json'))
    expect(await readFile(join(f.original, 'one.recall.md'), 'utf8')).toBe(f.bytes)
    await rm(join(f.target, 'one.recall.md')); const next = new AgentMuxNotesStorage(f.location, fixturePath("unused")); await next.resume()
    expect((await next.inspect('original-conflict')).operation?.phase).toBe('committed')
    expect(await readFile(join(f.target, 'one.recall.md'), 'utf8')).toBe(f.bytes)
  })
  it('rejects changed original bytes, reused operation identity and nested target without erasing work', async () => {
    const f = await fixture(); await expect(f.storage.change({ operationId: 'nested', expectedDirectory: f.original, directory: join(f.original, 'child') })).rejects.toMatchObject({ code: 'NOTES_STORAGE_INPUT_INVALID' })
    const op = { operationId: 'original', expectedDirectory: f.original, directory: f.target }; await f.storage.change(op)
    await expect(f.storage.change({ ...op, directory: join(f.root, 'third') })).rejects.toMatchObject({ code: 'NOTES_STORAGE_INPUT_INVALID' })
    expect(await readFile(join(f.target, 'one.recall.md'), 'utf8')).toBe(f.bytes)
  })
  it('rejects a different Note identity and never substitutes an empty directory after a confirmed catalog is lost', async () => {
    const f = await fixture(); await writeFile(join(f.original, 'one.recall.md'), body('different-note', 'Different original'))
    await expect(f.storage.change({ operationId: 'invalid-identity', expectedDirectory: f.original, directory: f.target })).rejects.toThrow('identity')
    const guarded = new AgentMuxNotebookStore(undefined, f.storage)
    await f.storage.withLock(() => f.storage.confirmCatalog()); await rm(join(f.original, 'notebooks.root.json'))
    await expect(guarded.read()).rejects.toMatchObject({ code: 'NOTEBOOK_READ_UNCONFIRMED' })
    await expect(f.storage.change({ operationId: 'missing-catalog', expectedDirectory: f.original, directory: f.target })).rejects.toMatchObject({ code: 'NOTEBOOK_READ_UNCONFIRMED' })
    expect((await f.storage.inspect()).directory).toBe(f.original)
  })
  it('moves an already written managed Note without inventing a catalog page, retaining capture recovery identity', async () => {
    const f = await fixture(); await mkdir(join(f.original, 'nested'))
    const bytes = body('written-unregistered', 'Original capture')
    await writeFile(join(f.original, 'nested', 'pending.recall.md'), bytes)
    await writeFile(join(f.original, 'project.txt'), 'unrelated project')
    const result = await f.storage.change({ operationId: 'with-pending-capture', expectedDirectory: f.original, directory: f.target })
    expect(await readFile(join(f.target, 'nested', 'pending.recall.md'), 'utf8')).toBe(bytes)
    await expect(readFile(join(f.original, 'nested', 'pending.recall.md'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(result.resourceChanges).toContainEqual({ noteId: 'written-unregistered', from: { hostId: 'local', workspaceId: '__notes__', workspacePath: f.original, path: 'nested/pending.recall.md' }, to: { hostId: 'local', workspaceId: '__notes__', workspacePath: f.target, path: 'nested/pending.recall.md' } })
    expect((await new AgentMuxNotebookStore(undefined, f.storage).read()).pages['written-unregistered']).toBeUndefined()
    expect(await readFile(join(f.original, 'project.txt'), 'utf8')).toBe('unrelated project')
  })
  it('retains unregistered legacy JSON bytes and asks for the explicit converter before moving their library', async () => {
    const f = await fixture(), original = join(f.original, 'pending.note.json'), bytes = '{original legacy capture}'
    await writeFile(original, bytes)
    await expect(f.storage.change({ operationId: 'unconverted-library', expectedDirectory: f.original, directory: f.target })).rejects.toMatchObject({ code: 'NOTES_STORAGE_CONVERSION_REQUIRED' })
    expect((await f.storage.inspect()).directory).toBe(f.original); expect(await readFile(original, 'utf8')).toBe(bytes)
    expect(await readFile(join(f.original, 'one.recall.md'), 'utf8')).toBe(f.bytes)
  })
  it('retains ambiguous managed bytes whose identity already belongs to a foreign registered Note', async () => {
    const f = await fixture(), foreignRoot = join(f.root, 'project'); await mkdir(foreignRoot)
    const store = new AgentMuxNotebookStore(join(f.original, 'notebooks.root.json'))
    await store.apply({ expectedRevision: f.before.revision, operationId: 'foreign-page', change: { kind: 'register', noteId: 'foreign-note', title: 'Project note', resource: { hostId: 'local', workspaceId: 'project', workspacePath: foreignRoot, path: 'foreign.recall.md' } } }, { kind: 'user', id: 'original-user' })
    const bytes = body('foreign-note', 'Keep ambiguous bytes')
    await writeFile(join(f.original, 'unregistered.recall.md'), bytes)
    await expect(f.storage.change({ operationId: 'ambiguous-identity', expectedDirectory: f.original, directory: f.target })).rejects.toMatchObject({ code: 'NOTES_STORAGE_UNCONFIRMED' })
    expect((await f.storage.inspect()).directory).toBe(f.original); expect(await readFile(join(f.original, 'unregistered.recall.md'), 'utf8')).toBe(bytes)
    expect((await store.read()).pages['foreign-note']?.resource.workspaceId).toBe('project')
  })
  it('keeps original prepared operation recoverable if bytes change after the first copy fails', async () => {
    const f = await fixture(); await mkdir(f.target); await writeFile(join(f.target, 'one.recall.md'), 'occupied')
    await expect(f.storage.change({ operationId: 'prepared-original', expectedDirectory: f.original, directory: f.target })).rejects.toMatchObject({ code: 'NOTES_STORAGE_CONFLICT' })
    await rm(join(f.target, 'one.recall.md')); await writeFile(join(f.original, 'one.recall.md'), f.bytes + ' ')
    await expect(f.storage.resume()).rejects.toMatchObject({ code: 'NOTES_STORAGE_CONFLICT' })
    expect((await f.storage.inspect('prepared-original')).operation?.phase).toBe('prepared')
    expect((await f.storage.inspect()).directory).toBe(f.original)
    await writeFile(join(f.original, 'one.recall.md'), f.bytes); await f.storage.resume()
    expect((await f.storage.inspect()).directory).toBe(f.target)
  })
  it.each(['missing body', 'changed body', 'missing catalog', 'changed catalog'])('never deletes the last good sources on a committed retry with %s', async damage => {
    const f = await fixture(); let acknowledged = false
    const storage = new AgentMuxNotesStorage(f.location, f.original, { beforeSourceCleanup: async () => { if (!acknowledged) throw new Error('Host references not acknowledged') } })
    const operation = { operationId: 'committed-original', expectedDirectory: f.original, directory: f.target }
    await expect(storage.change(operation)).rejects.toThrow('not acknowledged')
    expect((await storage.inspect(operation.operationId)).operation?.phase).toBe('committed')
    if (damage === 'missing body') await rm(join(f.target, 'one.recall.md'))
    if (damage === 'changed body') await writeFile(join(f.target, 'one.recall.md'), 'damaged target')
    if (damage === 'missing catalog') await rm(join(f.target, 'notebooks.root.json'))
    if (damage === 'changed catalog') { const catalog = (await readNotebookFiles(join(f.target, 'notebooks.root.json'), false))!.state; catalog.pages['original-note']!.resource.workspacePath = f.original; await writeNotebookFiles(join(f.target, 'notebooks.root.json'), { state: catalog }) }
    acknowledged = true; await expect(storage.change(operation)).rejects.toThrow()
    expect(await readFile(join(f.original, 'one.recall.md'), 'utf8')).toBe(f.bytes)
    expect((await readNotebookFiles(join(f.original, 'notebooks.root.json'), false))!.state.pages['original-note']).toBeDefined()
  })
  it.each(['source', 'destination'])('does not overwrite a %s Notebook catalog changed while the original operation was prepared', async changed => {
    const f = await fixture(); await mkdir(f.target); await writeFile(join(f.target, 'one.recall.md'), 'occupied body')
    await expect(f.storage.change({ operationId: 'prepared-catalog', expectedDirectory: f.original, directory: f.target })).rejects.toMatchObject({ code: 'NOTES_STORAGE_CONFLICT' })
    await rm(join(f.target, 'one.recall.md'))
    const path = join(changed === 'source' ? f.original : f.target, 'notebooks.root.json')
    await initializeNotebookFiles(path); await writeNotebookFiles(path, { state: { ...f.before, revision: f.before.revision + 1 } }); const bytes = await readFile(path, 'utf8'); await expect(f.storage.resume()).rejects.toMatchObject({ code: 'NOTES_STORAGE_CONFLICT' })
    expect(await readFile(path, 'utf8')).toBe(bytes); expect((await f.storage.inspect()).directory).toBe(f.original)
    expect(await readFile(join(f.original, 'one.recall.md'), 'utf8')).toBe(f.bytes)
  })
  it('retains every original when one Note changes during host acknowledgement', async () => {
    const f = await fixture(), secondPath = join(f.original, 'two.recall.md')
    await writeFile(secondPath, body('second-note', 'Second original'))
    const changed = body('second-note', 'New original input during acknowledgement')
    const storage = new AgentMuxNotesStorage(f.location, f.original, { beforeSourceCleanup: async () => { await writeFile(secondPath, changed) } })
    await expect(storage.change({ operationId: 'changed-during-ack', expectedDirectory: f.original, directory: f.target })).rejects.toThrow('during the host acknowledgement')
    expect(await readFile(join(f.original, 'one.recall.md'), 'utf8')).toBe(f.bytes)
    expect(await readFile(secondPath, 'utf8')).toBe(changed)
    expect((await readNotebookFiles(join(f.original, 'notebooks.root.json'), false))!.state.pages['original-note']).toBeDefined()
    expect((await storage.inspect()).operation?.operationId).toBe('changed-during-ack')
  })
  it('reconfirms directory durability when retrying an already published Note after sync failed', async () => {
    const f = await fixture(), operation = { operationId: 'directory-sync-retry', expectedDirectory: f.original, directory: f.target }
    directorySyncFault.path = f.target; directorySyncFault.failNext = true
    await expect(f.storage.change(operation)).rejects.toThrow('Directory sync unconfirmed')
    expect(directorySyncFault.attempts).toBe(1)
    expect(await readFile(join(f.target, 'one.recall.md'), 'utf8')).toBe(f.bytes)
    expect(await readFile(join(f.original, 'one.recall.md'), 'utf8')).toBe(f.bytes)
    expect((await f.storage.inspect()).operation?.phase).toBe('prepared')
    await f.storage.change(operation)
    expect(directorySyncFault.attempts).toBeGreaterThanOrEqual(3)
    expect(await readFile(join(f.target, 'one.recall.md'), 'utf8')).toBe(f.bytes)
    expect((await f.storage.inspect()).operation).toBeNull()
    await expect(readFile(join(f.original, 'one.recall.md'))).rejects.toMatchObject({ code: 'ENOENT' })
  })
  it('bootstrap uses the same operation, moving only registered flat local scratch notes', async () => {
    const f = await fixture(); const legacy = join(f.root, 'legacy', 'notebooks.json'); await mkdir(join(f.root, 'legacy')); await writeFile(legacy, JSON.stringify({ ...f.before, pages: { ...f.before.pages, 'original-note': { ...f.before.pages['original-note'], resource: { ...f.before.pages['original-note']!.resource, workspaceId: '__scratch__' } } } }))
    await writeFile(join(f.original, 'unrelated.txt'), 'keep this'); const storage = new AgentMuxNotesStorage(join(f.root, 'otherstate', 'notes-location.json'), f.target)
    await storage.bootstrap({ catalogPath: legacy, workspace: { id: '__scratch__', hostId: 'local', path: f.original }, destinationWorkspaceId: '__notes__' })
    const locator = JSON.parse(await readFile(storage.locatorPath, 'utf8'))
    const adoptionId = Object.keys(locator.operations).find(id => id.startsWith('adopt-original-notes-directory:'))!
    expect((await storage.inspect(adoptionId)).operation?.resourceChanges[0]?.to.workspaceId).toBe('__notes__')
    await storage.bootstrap({ catalogPath: legacy, workspace: { id: '__scratch__', hostId: 'local', path: f.original }, destinationWorkspaceId: '__notes__' })
    expect(Object.keys(JSON.parse(await readFile(storage.locatorPath, 'utf8')).operations)).toEqual([adoptionId])
    expect(await readFile(join(f.original, 'unrelated.txt'), 'utf8')).toBe('keep this')
    expect(await readFile(join(f.target, 'one.recall.md'), 'utf8')).toBe(f.bytes)
  })
})
