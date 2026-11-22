import { watch, type FSWatcher } from 'node:fs'
import { mkdir, readFile, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { durableWriteFile } from './durable-write.js'
import { AgentMuxNotesStorage, defaultNotesDirectory, withNotesStorageFileLock } from './notes-storage.js'
import { AgentMuxError } from './errors.js'
import { applyNotebookChange, applyNotebookFileRelocations, emptyNotebookState, notebookFingerprint, parseNotebookState, type NoteResource, type NotebookActor, type NotebookCopy, type NotebookCopyInspection, type NotebookExternalMove, type NotebookLibrarySnapshot, type NotebookObservation, type NotebookPage, type NotebookState, type NotebookWrite } from './notebook-catalog.js'
import { NOTEBOOK_ROOT_NAME, notebookFileRoot, notebookFileAuthorityPaths, notebookFilesLocated, initializeNotebookFiles, readNotebookFiles, readNotebookLibrary, readNotebookProvenance, writeNotebookFiles, readNotebookHistory, writeNotebookHistory, readNotebookHistoryProvenance, readNotebookHistoryOperation, readNotebookHistoryBatch, planNotebookFileRelocation, parseNotebookFileRelocationPlan, notebookFileRelocationRows, notebookFileResourceIdentities, readNotebookFileDeleteSnapshots, type NotebookFileDeleteSnapshotQuery, type NotebookFileDeleteSnapshotPage, type NotebookFileResourceIdentity, type NotebookFileRelocationPlan } from './notebook-files.js'
import { parseNoteProvenanceWrite, type NoteProvenanceQuery, type NoteProvenanceSnapshot, type NoteProvenanceWrite } from './note-provenance.js'
import { parseNoteFileTitle, parseNoteTitleIntent, parseNoteTitleOperation, type NoteTitlePort, type NoteTitleIntent, type NoteTitleOperation, type NoteFileTitle, type NoteTitleProjection, type NoteTitleInspection } from './note-title.js'
import { noteProvenanceResourceKey } from './note-provenance.js'
import { parseNoteHistoryQuery, parseNoteHistoryRecord, type NoteHistoryQuery, type NoteHistoryRecord, type NoteHistorySnapshot, type NoteHistoryEntry } from './note-history.js'
export * from './notes-storage.js'
export * from './public-rpc-notes-storage.js'
export * from './notebook-catalog.js'
export * from './note-provenance.js'
export * from './note-history.js'
export { parseNotebookFileRelocationPlan, type NotebookFileRelocationPlan, type NotebookFileResourceIdentity, type NotebookFileDeleteSnapshotQuery, type NotebookFileDeleteSnapshotPage } from './notebook-files.js'
type NotebookCopyObserver = (snapshot: NotebookLibrarySnapshot, change: NotebookCopy, operationId: string) => Promise<void>
type NotebookCopyWriter = (snapshot: NotebookLibrarySnapshot, change: NotebookCopy, actor: NotebookActor, operationId: string) => Promise<void>
type ExternalRelocationVerifier = (snapshot: NotebookLibrarySnapshot, changes: readonly NotebookExternalMove[], phase: 'observe' | 'exact') => Promise<void>
function externalMoves(change: NotebookWrite['change']): { libraryId: string; moves: NotebookExternalMove[] } | undefined {
  if (change.kind === 'relocate-many') return change
  if (change.kind === 'relocate' && change.external)
    return { libraryId: change.external.libraryId, moves: [{ noteId: change.noteId, resource: change.resource, from: change.from!, revision: change.external.revision }] }
  return undefined
}
/** The stable original catalog lock also serializes attribution and directory publication. */
export async function withNotebookFileLock<T>(path: string, work: () => Promise<T>): Promise<T> {
  return withNotesStorageFileLock(path, work)
}
function matchesFileHeader(page: NotebookPage, header: Extract<NoteFileTitle, { status: 'read' }>): boolean {
  return page.title === header.title && page.journalDay === header.journalDay
}
function projectFileHeader(page: NotebookPage, header: Extract<NoteFileTitle, { status: 'read' }>): void {
  page.title = header.title
  if (header.journalDay === undefined) delete page.journalDay
  else page.journalDay = header.journalDay
}
/** One durable local-file metadata owner. Original Markdown bodies remain with Files. */
export class AgentMuxNotebookStore {
  readonly storage: AgentMuxNotesStorage | null
  private initialized: Promise<void> | null = null
  private ready(): Promise<void> {
    if (!this.storage) return Promise.resolve()
    return this.initialized ??= this.storage.hasLocation().then(async established => {
      if (!established) await this.storage!.bootstrap({ catalogPath: join(dirname(this.storage!.locatorPath), 'notebooks.json'), workspace: { id: 'external', hostId: 'unmanaged', path: '/' }, destinationWorkspaceId: 'external' })
    }).catch(error => { this.initialized = null; throw error })
  }
  private currentPath: string
  private legacyPath: string
  get path(): string { return this.currentPath }
  /** Exact metadata files/subtrees; the enclosing Notes library still contains user content. */
  get metadataAuthorityPaths(): readonly string[] { return notebookFileAuthorityPaths(this.path) }
  constructor(path?: string, storage = new AgentMuxNotesStorage(), private readonly options: { title?: NoteTitlePort; verifyExternalRelocation?: ExternalRelocationVerifier; copyNote?: NotebookCopyWriter; observeCopy?: NotebookCopyObserver } = {}) {
    this.storage = path === undefined ? storage : null
    this.currentPath = notebookFileRoot(path ?? join(defaultNotesDirectory(), NOTEBOOK_ROOT_NAME))
    this.legacyPath = this.currentPath.slice(0, -'.root.json'.length) + '.json'
    if (!isAbsolute(this.currentPath)) throw new AgentMuxError('Notebook storage needs an absolute owner path.', 'NOTEBOOK_INPUT_INVALID')
  }
  private async locate(writing = false): Promise<void> {
    if (!this.storage) return
    await this.ready()
    const observed = await this.storage.inspect()
    if (writing && observed.operation) throw new AgentMuxError('The original Notes directory change needs recovery. Saved pages and unrelated work remain available.', 'NOTEBOOK_BUSY')
    this.currentPath = notebookFileRoot(observed.catalogPath)
    this.legacyPath = this.currentPath.slice(0, -'.root.json'.length) + '.json'
  }
  private withWriteLock<T>(work: () => Promise<T>) {
    return withNotebookFileLock(this.legacyPath, () => withNotebookFileLock(this.path, work))
  }
  private async requireEstablishedRoot(): Promise<void> {
    if (this.confirmedPath === this.path || this.storage && await this.storage.fileAuthorityEstablished()) {
      try { await stat(this.path) } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new AgentMuxError('The confirmed original Notebook file root is missing; older inputs were not substituted.', 'NOTEBOOK_READ_UNCONFIRMED')
        throw error
      }
    }
  }
  private confirmedPath: string | null = null
  /** First read establishes the selected file owner; subsequent exact metadata reads never load the catalog. */
  private async ensureReadableFiles(): Promise<void> {
    await this.locate()
    await this.requireEstablishedRoot()
    if (this.confirmedPath === this.path || await notebookFilesLocated(this.path)) { this.confirmedPath = this.path; return }
    let input = false
    for (const path of [this.path, this.legacyPath, this.path.slice(0, -'.root.json'.length) + '.sqlite', this.path.slice(0, -'.root.json'.length) + '.sqlite.sqlite-identity', this.path + '.importing.json']) {
      try { await readFile(path); input = true; break } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    }
    if (!input) {
      if (this.storage && await this.storage.catalogEstablished()) throw new AgentMuxError('The confirmed original Notebook root is missing.', 'NOTEBOOK_READ_UNCONFIRMED')
      return
    }
    const initialize = async () => {
      await this.locate(true)
      await this.withWriteLock(async () => {
        await initializeNotebookFiles(this.path, this.legacyPath, true)
        if (this.storage) await this.storage.confirmCatalog()
      })
    }
    if (this.storage) await this.storage.withLock(initialize); else await initialize()
    this.confirmedPath = this.path
  }
  async read(): Promise<NotebookState> {
    return (await this.readLibrary()).state
  }
  /** Library and catalog come from the same acknowledged Notebook root. */
  async readLibrary(): Promise<NotebookLibrarySnapshot> {
    try {
      await this.ensureReadableFiles()
      return await readNotebookLibrary(this.path)
    } catch (error) {
      throw new AgentMuxError('The Notebook directory could not be read. Original bytes, Note files and work surfaces are kept; restore or repair this same catalog.', 'NOTEBOOK_READ_UNCONFIRMED', error instanceof Error ? error.message : String(error))
    }
  }
  /** Ownership presence only; an unavailable original owner remains authoritative. */
  hasTitleOwner(): boolean { return this.options.title !== undefined }
  /** Trusted file/history actions share the original reentrant owner lease, including explicit-path hosts. */
  async runWithWriteLease<T>(work: () => Promise<T>): Promise<T> {
    await this.ready()
    return this.storage ? this.storage.withLock(work) : this.withWriteLock(work)
  }
  /** Original catalog plus history/provenance-only resources, without bodies. */
  async fileResourceIdentities(scope: NoteResource): Promise<NotebookFileResourceIdentity[]> {
    const owned = { hostId: scope.hostId, workspaceId: scope.workspaceId, workspacePath: scope.workspacePath, path: scope.path }
    if (Object.values(owned).some(value => typeof value !== 'string' || !value || value.includes('\0'))) throw new AgentMuxError('An exact original Files resource scope is required.', 'NOTEBOOK_INPUT_INVALID')
    await this.ensureReadableFiles()
    return notebookFileResourceIdentities(this.path, owned)
  }
  /** Original snapshot references only; this never loads saved body files. */
  async fileDeleteSnapshots(input: NotebookFileDeleteSnapshotQuery): Promise<NotebookFileDeleteSnapshotPage> {
    const owned = structuredClone(input)
    if (Object.values(owned.scope).some(value => typeof value !== 'string' || !value || value.includes('\0'))) throw new AgentMuxError('An exact original Files resource scope is required.', 'NOTE_HISTORY_INVALID')
    if (!Number.isSafeInteger(owned.limit) || owned.limit < 1 || owned.limit > 50 || !owned.operationId || !/^[a-f0-9]{64}$/u.test(owned.digest) ||
        owned.root !== undefined && owned.root !== null && !/^[a-f0-9]{64}$/u.test(owned.root) || owned.after && !/^[a-f0-9]{64}$/u.test(owned.after.key)) throw new AgentMuxError('Keep the exact original deletion query and cursor.', 'NOTE_HISTORY_INVALID')
    await this.ensureReadableFiles()
    return readNotebookFileDeleteSnapshots(this.path, owned)
  }
  /** Compact original-resource projection, under the existing Files/Notes lease. */
  async planFileRelocation(from: NoteResource, to: NoteResource): Promise<NotebookFileRelocationPlan> {
    await this.ensureReadableFiles()
    const resource = (value: NoteResource): NoteResource => ({ hostId: value.hostId, workspaceId: value.workspaceId, workspacePath: value.workspacePath, path: value.path })
    return planNotebookFileRelocation(this.path, resource(from), resource(to))
  }
  /** One original root publication; Note IDs, creators and history events are retained. */
  async applyFileRelocation(plan: NotebookFileRelocationPlan, operationId: string, actor: NotebookActor): Promise<void> {
    const ownedPlan = parseNotebookFileRelocationPlan(plan), originalActor = structuredClone(actor)
    const relocations = notebookFileRelocationRows(ownedPlan)
    if (!relocations.length) return
    if (!ownedPlan.root) throw new AgentMuxError('The original Note relocation root is unconfirmed.', 'NOTE_METADATA_RELOCATION_CONFLICT')
    await this.locate(true)
    await this.withWriteLock(async () => {
      const before = (await readNotebookFiles(this.path, false))?.state
      if (!before) throw new AgentMuxError('The original Note relocation catalog is missing.', 'NOTE_METADATA_RELOCATION_CONFLICT')
      const state = applyNotebookFileRelocations(before, relocations, operationId, originalActor, Date.now())
      if (state !== before) await durableWriteFile(this.path + '.previous', JSON.stringify(before) + '\n', { requireDirectorySync: true })
      await writeNotebookFiles(this.path, { state, relocations, expectedRoot: ownedPlan.root! })
      if (this.storage) await this.storage.confirmCatalog()
      this.emit({ state })
    })
  }
  async apply(input: NotebookWrite, actor: NotebookActor): Promise<NotebookState> {
    const original = structuredClone(input), originalActor = structuredClone(actor)
    if (original?.change?.kind === 'relocate-many' || original?.change?.kind === 'relocate' && original.change.external) {
      const snapshot = await this.readLibrary()
      applyNotebookChange(snapshot.state, original, originalActor, Date.now())
      if (!Object.hasOwn(snapshot.state.operations, original.operationId)) {
        const batch = externalMoves(original.change)!
        if (!this.options.verifyExternalRelocation || snapshot.libraryId !== batch.libraryId)
          throw new AgentMuxError('The original library cannot verify this external relocation.', 'NOTEBOOK_READ_UNCONFIRMED')
        await this.options.verifyExternalRelocation(snapshot, batch.moves, 'observe')
      }
    }
    if (original?.change?.kind === 'copy') {
      const library = await this.readLibrary()
      const next = applyNotebookChange(library.state, original, originalActor, Date.now())
      if (next !== library.state) {
        if (!this.options.observeCopy || library.libraryId !== original.change.libraryId)
          throw new AgentMuxError('The original library cannot verify this copy.', 'NOTEBOOK_READ_UNCONFIRMED')
        await this.options.observeCopy(library, original.change, original.operationId)
      }
    }
    const run = () => original?.change?.kind === 'rename-page' ? this.renamePage(original, originalActor) : this.write(original, originalActor)
    return this.runWithWriteLease(run)
  }
  private titleFailure(message: string, code = 'NOTE_TITLE_OPERATION_UNCONFIRMED'): never {
    throw new AgentMuxError(message + ' Run notebook inspect --operation-id with this same operation; original files, history and other work are retained.', code)
  }
  private async originalCatalog() {
    if (this.storage && await this.storage.fileAuthorityEstablished() && !await readNotebookFiles(this.path, false)) throw new AgentMuxError('The confirmed original Notebook file root is missing. Original files are retained.', 'NOTEBOOK_READ_UNCONFIRMED')
    return initializeNotebookFiles(this.path, this.legacyPath, !!this.storage && await this.storage.catalogEstablished())
  }
  private async publishCatalog(before: NotebookState, next: NotebookState): Promise<NotebookState> {
    if (next === before) return before
    await durableWriteFile(this.path + '.previous', JSON.stringify(before) + '\n', { requireDirectorySync: true })
    await writeNotebookFiles(this.path, { state: next })
    if (this.storage) await this.storage.confirmCatalog()
    this.emit({ state: next }); return next
  }
  private async fileTitle(noteId: string, resource: NoteResource): Promise<NoteFileTitle> {
    if (!this.options.title) return { status: 'unknown', noteId, resource: structuredClone(resource), reason: 'The original Host title reader is unavailable.' }
    try {
      const current = parseNoteFileTitle(await this.options.title.current(noteId, structuredClone(resource)))
      if (current.noteId !== noteId || noteProvenanceResourceKey(current.resource) !== noteProvenanceResourceKey(resource)) throw new Error('The original title reader returned another Note or resource.')
      return current
    } catch (error) { return { status: 'unknown', noteId, resource: structuredClone(resource), reason: error instanceof Error ? error.message : String(error) } }
  }
  private assertTitleRequest(operation: Extract<NoteTitleOperation, { status: 'recorded' }>, input: NotebookWrite, actor: NotebookActor): void {
    if (input.change.kind !== 'rename-page' || operation.intent.noteId !== input.change.noteId || operation.intent.title !== input.change.title.trim() || notebookFingerprint(operation.intent.actor) !== notebookFingerprint(actor)) this.titleFailure('This operation belongs to another original title request or author.', 'NOTE_TITLE_OPERATION_CONFLICT')
  }
  private async renamePage(input: NotebookWrite, actor: NotebookActor): Promise<NotebookState> {
    if (!this.options.title) this.titleFailure('The original Host title writer is unavailable; no metadata-only rename was applied.', 'NOTE_TITLE_UNAVAILABLE')
    const change = input.change
    if (change.kind !== 'rename-page' || typeof input.operationId !== 'string' || !input.operationId || /[\0\r\n]/u.test(input.operationId) || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0 ||
        Object.keys(input).some(key => !['operationId','expectedRevision','change'].includes(key)) || Object.keys(change).some(key => !['kind','noteId','title'].includes(key)) || typeof change.noteId !== 'string' || !change.noteId || typeof change.title !== 'string' || !change.title.trim() || /[\0\r\n]/u.test(change.title)) throw new AgentMuxError('An exact original Note title intent is required.', 'NOTEBOOK_INPUT_INVALID')
    // Inspect the original file operation before a new catalog CAS. A committed file write is
    // already applied even when its catalog publication failed or the file later changed again.
    let operation = parseNoteTitleOperation(await this.options.title.inspect(input.operationId), input.operationId)
    if (operation.status === 'absent') {
      await this.locate(true)
      const intent = await this.withWriteLock(async () => {
        const before = await this.originalCatalog()
        applyNotebookChange(before.state, input, actor, Date.now()) // validate the exact new catalog CAS without publishing a title
        if (Object.hasOwn(before.state.operations, input.operationId)) this.titleFailure('This original metadata operation has no confirmed file title event; it was not replayed.')
        const page = before.state.pages[change.noteId]!
        return parseNoteTitleIntent({ operationId: input.operationId, noteId: change.noteId, resource: page.resource, title: change.title.trim(), actor })
      })
      // The original async owner lease is reentrant. Default storage releases the inner
      // catalog lock here; an explicit-path Host reuses its outer catalog lease.
      operation = parseNoteTitleOperation(await this.options.title.write(intent), input.operationId)
    }
    if (operation.status !== 'recorded') this.titleFailure(operation.status === 'different-operation' ? 'This identity belongs to a different original operation.' : 'The original file title outcome is unavailable; no replay was attempted.', operation.status === 'different-operation' ? 'NOTE_TITLE_OPERATION_CONFLICT' : 'NOTE_TITLE_OPERATION_UNCONFIRMED')
    this.assertTitleRequest(operation, input, actor)
    if (operation.history.status !== 'committed') this.titleFailure('The original title event is ' + operation.history.status + '; current file bytes do not prove it committed.', operation.history.status === 'not-applied' ? 'NOTE_TITLE_NOT_APPLIED' : 'NOTE_TITLE_OPERATION_UNCONFIRMED')
    try {
      await this.locate(true)
      return await this.withWriteLock(async () => {
        const before = await this.originalCatalog(), page = before.state.pages[operation.intent.noteId]
        if (!page || noteProvenanceResourceKey(page.resource) !== noteProvenanceResourceKey(operation.resource)) this.titleFailure('The original title event and current catalog resource cannot be reconciled.', 'NOTE_TITLE_PROJECTION_UNCONFIRMED')
        const existing = before.state.operations[input.operationId], fingerprint = notebookFingerprint(input.change)
        if (existing && (existing.fingerprint !== fingerprint || notebookFingerprint(existing.actor) !== notebookFingerprint(actor))) this.titleFailure('This catalog identity already records another request or actor.', 'NOTE_TITLE_OPERATION_CONFLICT')
        const current = await this.fileTitle(page.noteId, page.resource)
        if (current.status !== 'read') this.titleFailure('The file title operation committed, but its current original title is not confirmed.', 'NOTE_TITLE_PROJECTION_UNCONFIRMED')
        if (existing && matchesFileHeader(page, current)) return before.state
        const next = parseNotebookState(before.state)
        projectFileHeader(next.pages[page.noteId]!, current)
        // This is an observation/acknowledgement, not a second rename journal or forged author trail.
        next.operations[input.operationId] = { fingerprint, actor: structuredClone(actor) }
        next.revision++
        return this.publishCatalog(before.state, next)
      })
    } catch (error) {
      if (error instanceof AgentMuxError && ['NOTE_TITLE_OPERATION_CONFLICT', 'NOTE_TITLE_PROJECTION_UNCONFIRMED'].includes(error.code)) throw error
      this.titleFailure('The original file title committed, but catalog publication is unconfirmed: ' + (error instanceof Error ? error.message : String(error)), 'NOTE_TITLE_PROJECTION_UNCONFIRMED')
    }
  }
  /** Host-internal best effort projection after a body write. It cannot change the body receipt. */
  async refreshFileTitle(noteId: string, resource: NoteResource): Promise<NoteTitleProjection> {
    const original = structuredClone(resource)
    if (!this.options.title) return { status: 'unconfirmed', noteId, resource: original, code: 'host-unavailable', message: 'The original Host title reader is unavailable.' }
    try {
      await this.ready()
      const run = async (): Promise<NoteTitleProjection> => {
        await this.locate(true)
        return this.withWriteLock(async () => {
          const before = await this.originalCatalog(), page = before.state.pages[noteId]
          if (!page) return { status: 'not-registered', noteId, resource: original }
          if (noteProvenanceResourceKey(page.resource) !== noteProvenanceResourceKey(original)) return { status: 'unconfirmed', noteId, resource: original, code: 'resource-mismatch', message: 'This Note belongs to another confirmed catalog resource.' }
          const current = await this.fileTitle(noteId, original)
          if (current.status !== 'read') return { status: 'unconfirmed', noteId, resource: original, code: 'source-unconfirmed', message: 'The current original file title is ' + current.status + '.' }
          let revision = before.state.revision
          if (!matchesFileHeader(page, current)) {
            const next = parseNotebookState(before.state)
            projectFileHeader(next.pages[noteId]!, current)
            next.revision++
            revision = (await this.publishCatalog(before.state, next)).revision
          }
          return { status: 'projected', noteId, resource: original, revision: current.revision, title: current.title, catalogRevision: revision }
        })
      }
      return this.storage ? await this.storage.withLock(run) : await run()
    } catch (error) { return { status: 'unconfirmed', noteId, resource: original, code: 'catalog-unavailable', message: error instanceof Error ? error.message : String(error) } }
  }
  /** Typed, read-only recovery facts. Prepared/unknown history never becomes committed from a digest. */
  async inspectCopyOperation(operationId: string, catalog?: NotebookState): Promise<NotebookCopyInspection | null> {
    const record = await this.readHistoryOperation('copy:' + operationId)
    if (record?.copy?.operationId !== operationId) return null
    const original = catalog ?? await this.read()
    const saved = Object.hasOwn(original.operations, operationId) ? original.operations[operationId] : undefined
    const found = saved && saved.fingerprint === notebookFingerprint(record.copy.change) && notebookFingerprint(saved.actor) === notebookFingerprint(record.actor)
    const fileWrite = record.status === 'committed' ? 'confirmed' : record.status === 'not-applied' ? 'not-applied' : 'unconfirmed'
    const status = found ? 'registered' : fileWrite === 'confirmed' ? 'file-saved' : fileWrite
    return { operationId, status, fileWrite, noteId: record.noteId, resource: record.originalResource, change: record.copy.change }
  }
  async inspectTitleOperation(operationId: string): Promise<NoteTitleInspection> {
    let operation: NoteTitleOperation
    try { operation = this.options.title ? parseNoteTitleOperation(await this.options.title.inspect(operationId), operationId) : { status: 'unavailable', operationId, reason: 'The original Host title operation reader is unavailable.' } }
    catch (error) { operation = { status: 'unavailable', operationId, reason: error instanceof Error ? error.message : String(error) } }
    if (operation.status !== 'recorded') return { operation, file: null, projection: null }
    const file = await this.fileTitle(operation.intent.noteId, operation.resource)
    let projection: NoteTitleProjection
    try {
      const state = await this.read(), page = state.pages[operation.intent.noteId]
      projection = !page ? { status: 'not-registered', noteId: operation.intent.noteId, resource: operation.resource }
        : noteProvenanceResourceKey(page.resource) !== noteProvenanceResourceKey(operation.resource) ? { status: 'unconfirmed', noteId: operation.intent.noteId, resource: operation.resource, code: 'resource-mismatch', message: 'The catalog page names another original resource.' }
        : file.status === 'read' && page.title === file.title ? { status: 'projected', noteId: file.noteId, resource: file.resource, revision: file.revision, title: file.title, catalogRevision: state.revision }
        : { status: 'unconfirmed', noteId: operation.intent.noteId, resource: operation.resource, code: 'projection-mismatch', message: 'The current file title and catalog projection are not confirmed equal.' }
    } catch (error) { projection = { status: 'unconfirmed', noteId: operation.intent.noteId, resource: operation.resource, code: 'catalog-unavailable', message: error instanceof Error ? error.message : String(error) } }
    return { operation, file, projection }
  }
  private async write(input: NotebookWrite, actor: NotebookActor): Promise<NotebookState> {
    await this.locate(true)
    return this.withWriteLock(async () => {
      if (this.storage && await this.storage.fileAuthorityEstablished() && !await readNotebookFiles(this.path, false)) throw new AgentMuxError('The confirmed original Notebook file root is missing. Original files are retained.', 'NOTEBOOK_READ_UNCONFIRMED')
      const before = await initializeNotebookFiles(this.path, this.legacyPath, !!this.storage && await this.storage.catalogEstablished())
      const next = applyNotebookChange(before.state, input, actor, Date.now())
      const batch = next !== before.state ? externalMoves(input.change) : undefined
      if (batch) {
        const { libraryId } = await readNotebookLibrary(this.path)
        if (!this.options.verifyExternalRelocation || libraryId !== batch.libraryId)
          throw new AgentMuxError('The original library changed before confirming this relocation.', 'NOTEBOOK_READ_UNCONFIRMED')
        await this.options.verifyExternalRelocation({ libraryId, state: before.state }, batch.moves, 'exact')
      }
      if (next !== before.state && input.change.kind === 'copy') {
        const { libraryId } = await readNotebookLibrary(this.path)
        if (!this.options.copyNote || libraryId !== input.change.libraryId)
          throw new AgentMuxError('The original library cannot create this Note copy.', 'NOTEBOOK_READ_UNCONFIRMED')
        await this.options.copyNote({ libraryId, state: before.state }, input.change, actor, input.operationId)
      }
      if (next !== before.state && input.change.kind === 'register' && input.change.journalDay !== undefined) {
        const header = await this.fileTitle(input.change.noteId, input.change.resource)
        if (header.status !== 'read' || header.journalDay !== input.change.journalDay)
          throw new AgentMuxError('The saved Note does not confirm the requested journal day. Keep the file and check its original Markdown before registering it.', 'NOTEBOOK_JOURNAL_UNCONFIRMED')
        projectFileHeader(next.pages[input.change.noteId]!, header)
      }
      if (next !== before.state) await durableWriteFile(this.path + '.previous', JSON.stringify(before.state) + '\n', { requireDirectorySync: true })
      const relocation = next !== before.state && input.change.kind === 'relocate'
        ? { noteId: input.change.noteId, from: before.state.pages[input.change.noteId]!.resource, to: next.pages[input.change.noteId]!.resource }
        : undefined
      await writeNotebookFiles(this.path, { state: next, ...(relocation ? { relocation } : input.change.kind === 'relocate-many' && batch
        ? { relocations: batch.moves.map(move => ({ noteId: move.noteId, from: move.from, to: move.resource })) } : {}) })
      if (this.storage) await this.storage.confirmCatalog()
      this.emit({ state: next }); return next
    })
  }
  async readProvenance(query: NoteProvenanceQuery): Promise<NoteProvenanceSnapshot> {
    parseNoteProvenanceWrite({ noteId: query.noteId, resource: query.resource, revision: query.revision, blocks: Object.fromEntries(query.blockIds.map(id => [id, { created: null, lastEdited: null }])) })
    await this.ensureReadableFiles()
    const provenance = await readNotebookProvenance(this.path, query)
    // Historical events distinguish a new edit/restore even when its body digest repeats.
    let latest: Awaited<ReturnType<typeof readNotebookHistoryProvenance>>
    try { latest = await readNotebookHistoryProvenance(this.path, query) }
    catch (error) { return { ...provenance, status: 'unconfirmed', reason: error instanceof Error ? error.message : String(error),
      blocks: Object.fromEntries(query.blockIds.map(id => [id, { created: provenance.blocks[id]?.created ?? null, lastEdited: null }])) } }
    if (latest?.status === 'committed' && latest.revision === query.revision && latest.provenance && query.blockIds.every(id => Object.hasOwn(latest.provenance!.blocks, id))) {
      const blocks = Object.fromEntries(query.blockIds.map(id => [id, latest.provenance!.blocks[id]!]))
      const { reason: _reason, ...baseline } = provenance
      return { ...baseline, blocks, status: 'recorded' }
    }
    if (latest && (['prepared', 'unconfirmed'].includes(latest.status) || latest.revision !== query.revision)) return {
      ...provenance, status: 'unconfirmed', reason: 'The latest original write or observed body is unconfirmed; a historical digest cannot confirm its current author or receipt.',
      blocks: Object.fromEntries(query.blockIds.map(id => [id, { created: provenance.blocks[id]?.created ?? null, lastEdited: null }]))
    }
    return provenance
  }
  async readHistory(query: NoteHistoryQuery): Promise<NoteHistorySnapshot> {
    const original = parseNoteHistoryQuery(query)
    await this.ensureReadableFiles()
    return readNotebookHistory(this.path, original)
  }
  /** Trusted history action owner: exact full batch metadata, not a public pagination bypass. */
  async readHistoryBatch(query: Pick<NoteHistoryQuery, 'noteId' | 'resource'> & { batchId: string }): Promise<NoteHistoryEntry[]> {
    const original = parseNoteHistoryQuery({ noteId: query.noteId, resource: query.resource })
    if (typeof query.batchId !== 'string' || !query.batchId || /[\0\r\n]/u.test(query.batchId)) throw new AgentMuxError('An exact original history batch is required.', 'NOTE_HISTORY_INVALID')
    const input = { noteId: original.noteId, resource: original.resource, batchId: query.batchId }
    const run = async () => { await this.ensureReadableFiles(); return this.withWriteLock(() => readNotebookHistoryBatch(this.path, input)) }
    return this.storage ? this.storage.withLock(run) : run()
  }
  /** Original writer only: includes the private request fingerprint, never exposed by file.history. */
  async readHistoryOperation(eventId: string): Promise<NoteHistoryRecord | undefined> {
    if (typeof eventId !== 'string' || !eventId || /[\0\r\n]/u.test(eventId)) throw new AgentMuxError('An original operation identity is required.', 'NOTE_HISTORY_INVALID')
    const run = async () => { await this.ensureReadableFiles(); return this.withWriteLock(() => readNotebookHistoryOperation(this.path, eventId)) }
    return this.storage ? this.storage.withLock(run) : run()
  }
  /** Trusted host-internal journal port; body callers cannot submit authors or event outcomes. */
  async recordHistory(input: NoteHistoryRecord): Promise<NoteHistoryRecord> {
    const value = parseNoteHistoryRecord(input)
    await this.ready()
    const run = async () => {
      await this.locate(true)
      return this.withWriteLock(async () => {
        await this.requireEstablishedRoot()
        if (!await notebookFilesLocated(this.path)) await initializeNotebookFiles(this.path, this.legacyPath, !!this.storage && await this.storage.catalogEstablished())
        const saved = await writeNotebookHistory(this.path, value)
        if (this.storage) await this.storage.confirmCatalog()
        return saved
      })
    }
    return this.storage ? this.storage.withLock(run) : run()
  }
  /** Host-internal trusted writer/import port, never a caller-provided author RPC. */
  async recordProvenance(input: NoteProvenanceWrite): Promise<NoteProvenanceSnapshot> {
    const value = parseNoteProvenanceWrite(input)
    await this.ready()
    const run = async () => {
      await this.locate(true)
      await this.withWriteLock(async () => {
        await this.requireEstablishedRoot()
        if (!await notebookFilesLocated(this.path)) await initializeNotebookFiles(this.path, this.legacyPath, !!this.storage && await this.storage.catalogEstablished())
        await writeNotebookFiles(this.path, { provenance: value })
        if (this.storage) await this.storage.confirmCatalog()
      })
      return readNotebookProvenance(this.path, { ...value, blockIds: Object.keys(value.blocks) })
    }
    return this.storage ? this.storage.withLock(run) : run()
  }
  private listeners=new Set<(event:NotebookObservation)=>void>()
  private watcher:FSWatcher|null=null
  private generation=0
  private locationWatcher: FSWatcher | null = null
  private emit(event:NotebookObservation):void{for(const listener of this.listeners)try{listener(structuredClone(event))}catch(error){process.emitWarning(String(error),{code:'NOTEBOOK_OBSERVATION_FAILED'})}}
  subscribe(listener:(event:NotebookObservation)=>void):()=>void {
    this.listeners.add(listener)
    if (this.listeners.size === 1) {
      const generation = ++this.generation
      let watchedPath: string | null = null
      const refresh = async () => {
        try {
          const state = await this.read()
          if (generation !== this.generation || !this.listeners.size) return
          if (watchedPath !== this.path) {
            this.watcher?.close(); await mkdir(dirname(this.path), { recursive: true, mode: 0o700 })
            watchedPath = this.path
            this.watcher = watch(dirname(this.path), (_kind, name) => { if (name === null || String(name) === basename(this.path)) void refresh() })
            this.watcher.on('error', error => this.emit({ issue: 'Notebook observation failed. Original knowledge is kept. ' + error.message }))
          }
          this.emit({state})
        } catch (error) { if (generation === this.generation) this.emit({issue: error instanceof Error ? error.message : String(error)}) }
      }
      if (this.storage) void mkdir(dirname(this.storage.locatorPath), { recursive: true, mode: 0o700 }).then(() => {
        if (generation !== this.generation || !this.listeners.size) return
        this.locationWatcher = watch(dirname(this.storage!.locatorPath), (_kind, name) => { if (name === null || String(name) === basename(this.storage!.locatorPath)) void refresh() })
        this.locationWatcher.on('error', error => this.emit({issue: String(error)})); void refresh()
      }).catch(error => this.emit({issue: String(error)}))
      else void refresh()
    }
    return () => { this.listeners.delete(listener); if (!this.listeners.size) { this.generation++; this.watcher?.close(); this.watcher = null; this.locationWatcher?.close(); this.locationWatcher = null } }
  }
}
