import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentMuxControlServer, AgentMuxRpcService, LocalExecutionHost, fileUploadRevision, parseNoteCorpusParams, parseNoteCorpusResult, type ExecutionHost } from '@agentmux/core'
import { AgentMuxNotebookStore } from '@agentmux/core/notebook-store'
import { emptyNotebookState } from '@agentmux/core/notebook-catalog'
import { noteContentInCatalogScope, parseNoteContentObservation } from '@agentmux/core/notebook-observation'
import { detachNoteForwardingDeclarations, newNoteDocument, prepareNoteCopy, readNoteDocument, serializeNoteDocument } from '@agentmux/client-ui/note/note-document'
import { noteInlineLinkContent } from '@agentmux/client-ui/note/note-wikilinks'
import { NotebookObservationOwner } from '@agentmux/host/notebook-observation-owner'
import { FileReadOwner } from '@agentmux/host/file-read-owner'
import { NoteFileWriter } from '@agentmux/host/note-file-writer'
import { recallCopyFiles } from '../src/main/recall-copy-source.js'
import { NotebookCopyOwner } from '@agentmux/host/notebook-copy-owner'
import { readNoteMarkdownHeader } from '@agentmux/core/note-format'
import { WorkspaceFiles } from '../src/main/workspace-files.js'
import type { WorkspaceRecord } from '../src/shared/contracts.js'
import { parseNotebookGraphSnapshot } from '../src/shared/notebook-observation.js'
import { objectCliEnvironment, runCompiledObjectCli } from '../../../packages/core/test/helpers/object-cli-rpc.js'

const roots:string[]=[],servers:AgentMuxControlServer[]=[]
afterEach(async()=>{for(const s of servers.splice(0))await s.stop();for(const root of roots.splice(0))await rm(root,{recursive:true,force:true})})
const body=(id:string,title:string,text:string)=>serializeNoteDocument(newNoteDocument(text,id,id+'-block',title))
async function fixture(){
  const root=await realpath(await mkdtemp(join(tmpdir(),'amx-corpus-')));roots.push(root)
  const workspace:WorkspaceRecord={id:'notes',hostId:'local',path:root,name:'Copied files',kind:'folder'}
  const files=new WorkspaceFiles(()=>({kind:'local'} as ExecutionHost)),store=new AgentMuxNotebookStore(join(root,'private-index.json'))
  let current:WorkspaceRecord|undefined=workspace
  const owner=new NotebookObservationOwner({workspace:id=>id===workspace.id?current:undefined,files})
  await mkdir(join(root,'copied'))
  const originals={
    'target.recall.md':serializeNoteDocument({schema:'agentmux.note.v1',noteId:'target',title:'Shared title',content:{type:'doc',content:[{type:'heading',attrs:{blockId:'finding',level:2},content:[{type:'text',text:'结论'}]},{type:'paragraph',attrs:{blockId:'evidence'},content:[{type:'text',text:'可靠知识来自原始证据。needle 原文必须可恢复。'}]}]}}),
    'source.recall.md':serializeNoteDocument({schema:'agentmux.note.v1',noteId:'source',title:'Research',content:{type:'doc',content:[{type:'paragraph',attrs:{blockId:'source-text'},content:[{type:'text',text:'引用 '},noteInlineLinkContent({referenceId:'to-finding',text:'Shared title #结论',target:{noteId:'target',blockId:'finding'}})]}]}})
  }
  // There is no original App catalog/index in this directory: only original Markdown bytes.
  for(const [path,content] of Object.entries(originals))await writeFile(join(root,'copied',path),content)
  return{root,workspace,files,owner,store,originals,scan:(extra={})=>owner.scan({workspaceId:'notes',path:'copied',...extra}),setWorkspace:(w:WorkspaceRecord|undefined)=>{current=w}}
}

describe('original Markdown corpus public consumer',()=>{
  it('detaches actual forwarding declarations, preserving authored examples and original embed targets', () => {
    const example = '::note-include{forwarded="literal-example"}'
    const include = { type: 'noteInclude', attrs: { blockId: 'include', referenceId: 'shared', noteId: 'shared-note',
      path: 'field-notes.recall.md', forwardedBlockIds: ['moved-block'] } }
    const source = serializeNoteDocument({ schema: 'agentmux.note.v1', noteId: 'original', content: { type: 'doc', content: [
      { type: 'codeBlock', attrs: { blockId: 'sample', language: 'markdown' }, content: [{ type: 'text', text: example }] }, include
    ] } })
    const copied = detachNoteForwardingDeclarations(source)
    expect(copied).toContain(example)
    expect(copied).toBe(source.replace(/ forwarded="moved%2Dblock"(?=[}])/u, ''))
    const note = readNoteDocument(copied)
    if (note.status !== 'valid') throw new Error(note.message)
    expect(note.note.content.content?.[1]).toMatchObject({ type: 'noteInclude', attrs: { noteId: 'shared-note', path: 'field-notes.recall.md' } })
    expect(note.note.content.content?.[1]?.attrs?.forwardedBlockIds).toBeFalsy()
  })
  it('publishes exact Recall bytes through the original remote Files owner', async () => {
    const f = await fixture()
    const zoneId = 'zone', spaceId = 'space'
    const local = f.workspace, remote = { ...local, hostId: 'remote' }
    const files = new NoteFileWriter(f.files, undefined, f.store)
    const publicFiles = new FileReadOwner({ workspace: id => id === local.id ? local : undefined,
      catalog: async () => ({ zones: [{ zoneId, workspaceId: local.id, hostId: 'local', directoryPath: local.path, kind: 'directory' }],
        bindings: [{ zoneId, spaceId }] } as never),
      files: { read: files.read.bind(files), write: files.write.bind(files), listFiles: f.files.listFiles.bind(f.files) } })
    const rpc = new AgentMuxRpcService({ files: publicFiles })
    const original = { hostId: 'local', workspaceId: local.id, workspacePath: local.path, path: '.', zoneId, zonePath: local.path }
    const mount = { hostId: 'remote', reference: { runtimeId: 'runtime', spaceId }, zoneId, workspaceId: local.id }
    const resolveSourceFiles = vi.fn(async () => ({ status: 'located' as const, locator: { resource: original, mount } }))
    const sourceFilesCall = vi.fn(async (_target, method, params) => ({
      carrierCurrent: true, result: await rpc.call(method, params, { transport: 'unix', principal: { kind: 'user', id: 'original-writer' } })
    }))
    const runtime = { resolveSourceFiles, sourceFilesCall } as unknown as Parameters<typeof recallCopyFiles>[0]
    const host = { id: 'remote', hostname: 'fixture', label: 'Fixture', kind: 'ssh' as const, runtimeId: 'runtime' as never }
    const copy = recallCopyFiles(runtime, id => id === host.id ? host : undefined, f.files)
    const originalPath = 'copied/target.recall.md'
    const originalContent = f.originals['target.recall.md'] + '\n'
    await writeFile(join(f.root, originalPath), originalContent)
    const opened = await copy.read(remote, originalPath)
    expect(opened).toMatchObject({ status: 'read', document: { content: originalContent } })
    const content = prepareNoteCopy(originalContent, 'new-copy', 'Raw copy')
    const input = { path: originalPath, content, expectedRevision: fileUploadRevision(Buffer.from(originalContent)),
      recallCopy: { noteId: 'new-copy', fromNoteId: 'target' } }
    expect(await copy.write(remote, { ...input, content: content + '\nDifferent body.\n' }))
      .toMatchObject({ status: 'error', code: 'NOTEBOOK_COPY_SOURCE_CHANGED' })
    const result = await copy.write(remote, input)
    expect(result).toMatchObject({ status: 'written', revision: fileUploadRevision(Buffer.from(content)) })
    expect(await readFile(join(f.root, input.path), 'utf8')).toBe(content)
    expect(await copy.write(remote, input)).toMatchObject({ status: 'conflict' })
    const registeredPath = 'copied/source.recall.md'
    const registered = { hostId: local.hostId, workspaceId: local.id, workspacePath: local.path, path: registeredPath }
    await f.store.apply({ expectedRevision: 0, operationId: 'register-owned', change: {
      kind: 'register', noteId: 'source', title: 'Research', resource: registered
    } }, { kind: 'user', id: 'original-writer' })
    const registeredBody = f.originals['source.recall.md']
    expect(await copy.write(remote, { path: registeredPath, content: prepareNoteCopy(registeredBody, 'isolated', 'Independent'),
      expectedRevision: fileUploadRevision(Buffer.from(registeredBody)), recallCopy: { noteId: 'isolated', fromNoteId: 'source' } }))
      .toMatchObject({ status: 'error', code: 'NOTEBOOK_COPY_IDENTITY_REGISTERED' })
    expect(await readFile(join(f.root, registeredPath), 'utf8')).toBe(registeredBody)
    const created = { path: 'copied/brand-new.recall.md', content, expectedRevision: null, recallCopy: { noteId: 'new-copy' } }
    expect(await copy.write(remote, created)).toMatchObject({ status: 'written' })
    expect(await readFile(join(f.root, created.path), 'utf8')).toBe(content)
    expect(await copy.write(remote, created)).toMatchObject({ status: 'conflict' })
    const uncertain = { ...created, path: 'copied/lost-receipt.recall.md' }
    sourceFilesCall.mockImplementationOnce(async (_target, method, params) => ({
      carrierCurrent: false, result: await rpc.call(method, params, { transport: 'unix', principal: { kind: 'user', id: 'original-writer' } })
    }))
    expect(await copy.write(remote, uncertain)).toMatchObject({ status: 'unknown', code: 'NOTEBOOK_COPY_RECEIPT_UNCONFIRMED' })
    expect(await copy.read(remote, uncertain.path)).toMatchObject({ status: 'read', document: { content } })
    const importPath = 'copied/import.recall.md'
    await expect(rpc.call('file.import', { path: importPath, zoneId, spaceId, expectedResource: { ...original, path: importPath },
      expectedRevision: null, operationId: 'import-as-binary', byteLength: 0, revision: fileUploadRevision(Buffer.alloc(0)), dataBase64: ''
    }, { transport: 'unix', principal: { kind: 'user', id: 'original-writer' } })).rejects.toMatchObject({
      code: 'INVALID_CONTROL_REQUEST', message: expect.stringContaining('original text file writer')
    })
    resolveSourceFiles.mockResolvedValueOnce({ status: 'located', locator: { resource: { ...original, workspacePath: join(f.root, 'other') }, mount } })
    const calls = sourceFilesCall.mock.calls.length
    expect(await copy.write(remote, input)).toMatchObject({ status: 'error', code: 'NOTEBOOK_COPY_SOURCE_UNAVAILABLE' })
    expect(sourceFilesCall).toHaveBeenCalledTimes(calls)
  })

  it('confirms remote file absence only from the original execution transport', async () => {
    const { root, workspace } = await fixture(), local = new LocalExecutionHost()
    const endpoint: ExecutionHost = { id: 'remote', label: 'Checked Host', kind: 'ssh', run: local.run.bind(local), dispose: async () => {} }
    const files = new WorkspaceFiles(() => endpoint)
    const remote = { ...workspace, hostId: endpoint.id }
    const starting = 'copied/target.recall.md'
    const known = await files.read(remote, starting)
    expect(known.status).toBe('read')
    await rename(join(root, 'copied'), join(root, 'moved'))
    expect(await files.read(remote, starting)).toEqual({ status: 'deleted' })
    expect(await files.read(remote, starting, { maxFileBytes: 4096 })).toEqual({ status: 'deleted' })
    vi.spyOn(endpoint, 'run').mockRejectedValue(Object.assign(new Error('Carrier executable was unavailable'), { code: 'ENOENT' }))
    expect(await files.read(remote, 'moved/target.recall.md')).toMatchObject({ status: 'error', code: 'ENOENT' })
  })

  it('confirms only an unchanged external move into a selected Host directory through the real catalog CLI', async () => {
    const f = await fixture(), actor = { kind: 'user' as const, id: 'fixture' }
    const remoteDirectory = await realpath(await mkdtemp(join(tmpdir(), 'amx-note-destination-')))
    roots.push(remoteDirectory)
    const remote = { id: 'remote-notes', name: 'Remote', hostId: 'remote', kind: 'folder' as const, path: remoteDirectory }
    const from = { hostId: 'local', workspaceId: f.workspace.id, workspacePath: f.root, path: 'copied/target.recall.md' }
    const to = { hostId: remote.hostId, workspaceId: remote.id, workspacePath: remote.path, path: 'moved.recall.md' }
    let selected: string | null = null, remoteBinding: WorkspaceRecord | undefined = remote
    const owner = new NotebookObservationOwner({ files: f.files, workspace: id => id === remote.id ? remoteBinding : id === f.workspace.id ? f.workspace : undefined,
      recoveryRoots: libraryId => selected === libraryId ? [{ ...to, path: '.' }] : [] })
    const store = new AgentMuxNotebookStore(join(f.root, 'confirm-index.json'), undefined, { verifyExternalRelocation: owner.verifyExternalRelocation.bind(owner) })
    const registered = await store.apply({ expectedRevision: 0, operationId: 'register-original', change: { kind: 'register', title: 'Shared title', noteId: 'target', resource: from } }, actor)
    const { libraryId } = await store.readLibrary()
    expect(libraryId).toBeTruthy()
    await rename(join(f.root, from.path), join(remoteDirectory, to.path))
    const server = new AgentMuxControlServer({ socketPath: join(f.root, 'confirmation.sock'), coreClients: () => [], notebookStore: store, notebookObservation: owner })
    servers.push(server)
    await server.start()
    const run = (...args: string[]) => runCompiledObjectCli(args, objectCliEnvironment(f.root, { AGENTMUX_RPC_ENDPOINT: 'unix:' + server.path }))
    const read = async () => {
      const result = await run('notebook', 'inspect', '--note', 'target', '--content')
      expect(result.code, result.stderr).toBe(0)
      return JSON.parse(result.stdout).result.content
    }
    expect(await read()).toMatchObject({ status: 'missing', resource: from })
    selected = libraryId
    const recovered = await read()
    expect(recovered).toMatchObject({ status: 'read', resource: to, relocatedFrom: from, relocationRoot: { ...to, path: '.' } })
    expect(await store.read()).toEqual(registered)
    remoteBinding = undefined
    expect(await read()).toMatchObject({ status: 'unknown', resource: from })
    const scans = vi.spyOn(f.files, 'readDirectory')
    remoteBinding = { ...remote, hostId: 'another-host' }
    expect(await read()).toMatchObject({ status: 'unknown', resource: from })
    expect(scans.mock.calls.some(([scope]) => scope.id === remote.id)).toBe(false)
    remoteBinding = remote
    const change = { kind: 'relocate', noteId: 'target', from, resource: to, external: { libraryId, revision: recovered.revision } }
    const apply = () => run('notebook', 'apply', '--revision', String(registered.revision), '--operation-id', 'confirm-checked-location', '--change-json', JSON.stringify(change))
    await writeFile(join(remoteDirectory, to.path), body('target', 'Modified title', 'New saved bytes'))
    const stale = await apply()
    expect(stale.code).not.toBe(0)
    expect(JSON.parse(stale.stderr).error.code).toBe('NOTEBOOK_RELOCATION_CHANGED')
    expect(await store.read()).toEqual(registered)
    await writeFile(join(remoteDirectory, to.path), f.originals['target.recall.md'])
    const applied = await apply()
    expect(applied.code, applied.stderr).toBe(0)
    expect((await store.read()).pages.target?.resource).toEqual(to)
    await rename(join(remoteDirectory, to.path), join(remoteDirectory, 'moved-again.recall.md'))
    const repeated = await apply()
    expect(repeated.code, repeated.stderr).toBe(0)
    expect((await store.read()).trail.filter(entry => entry.action === 'relocated')).toHaveLength(1)
  }, 20_000)

  it('creates a new ID for copies and adopts only a checked conflicting file through the real CLI', async () => {
    const f = await fixture(), actor = { kind: 'user' as const, id: 'fixture' }
    const resource = (name: string) => ({ hostId: 'local', workspaceId: f.workspace.id, workspacePath: f.root, path: 'copied/' + name + '.recall.md' })
    const original = resource('target'), externalCopy = resource('outside'), duplicate = resource('duplicate')
    const stored = f.originals['target.recall.md'], header = readNoteMarkdownHeader(stored)
    if (header.status !== 'valid') throw new Error(header.message)
    await writeFile(join(f.root, externalCopy.path), stored)
    let copy: NotebookCopyOwner
    const store: AgentMuxNotebookStore = new AgentMuxNotebookStore(join(f.root, 'copy-index.json'), undefined, { observeCopy: (...args) => copy.observe(...args), copyNote: (...args) => copy.apply(...args) })
    copy = new NotebookCopyOwner({ workspace: id => id === f.workspace.id ? f.workspace : undefined,
      observation: f.owner, files: f.files, metadata: store })
    let baseline = await store.apply({ expectedRevision: 0, operationId: 'register-source', change: { kind: 'register', noteId: 'target', title: 'Shared title', resource: original } }, actor)
    baseline = await store.apply({ expectedRevision: baseline.revision, operationId: 'follow-source', change: { kind: 'follow', noteId: 'target' } }, actor)
    const { libraryId } = await store.readLibrary()
    const server = new AgentMuxControlServer({ socketPath: join(f.root, 'copy.sock'), coreClients: () => [], notebookStore: store, notebookObservation: f.owner })
    servers.push(server)
    await server.start()
    const run = (...args: string[]) => runCompiledObjectCli(args, objectCliEnvironment(f.root, { AGENTMUX_RPC_ENDPOINT: 'unix:' + server.path }))
    const cli = async (...args: string[]) => {
      const result = await run(...args)
      expect(result.code, result.stdout + result.stderr).toBe(0)
      return JSON.parse(result.stdout).result
    }
    const observation = await cli('notebook', 'inspect', '--note', 'target', '--content')
    const revision = observation.content.revision
    expect(observation.content).toMatchObject({ status: 'read', resource: original, blockIds: ['finding', 'evidence'] })
    const graph = await cli('notebook', 'graph', '--all', '--review-file-identities')
    expect(parseNotebookGraphSnapshot({ catalog: baseline, graph }, { reviewFileIdentities: true }).graph.fileIdentities).toEqual({
      libraryId, coverage: 'complete', conflicts: [{ noteId: 'target', registered: original, possibleCopy: true,
        files: expect.arrayContaining([{ resource: externalCopy, revision }, { resource: original, revision }]) }]
    })
    const change = (mode: 'duplicate' | 'adopt', noteId: string) => ({
      kind: 'copy', mode, libraryId, noteId, title: 'Separate Note', notebookId: 'quick-notes',
      resource: mode === 'adopt' ? externalCopy : duplicate,
      source: { noteId: 'target', resource: mode === 'adopt' ? externalCopy : original, revision }
    })
    const args = (catalogRevision: number, operationId: string, action: ReturnType<typeof change>) =>
      ['notebook', 'apply', '--revision', String(catalogRevision), '--operation-id', operationId, '--change-json', JSON.stringify(action)]
    const candidate = args(baseline.revision, 'copy-preflight', change('duplicate', 'preflight'))
    let release!: () => void, observed!: () => void
    const preflightStarted = new Promise<void>(resolve => { observed = resolve })
    const check = f.owner.verifyCopySource.bind(f.owner)
    const pause = vi.spyOn(f.owner, 'verifyCopySource').mockImplementationOnce(async (...input) => {
      observed()
      await new Promise<void>(resolve => { release = resolve })
      return check(...input)
    })
    const inFlight = run(...candidate)
    await preflightStarted
    try {
      baseline = await store.apply({ expectedRevision: baseline.revision, operationId: 'add-during-scan',
        change: { kind: 'create', notebookId: 'other', name: 'Other' } }, actor)
    } finally {
      release()
    }
    expect((await inFlight).code).not.toBe(0)
    expect((await store.read()).pages.preflight).toBeUndefined()
    pause.mockRestore()

    const rejectedResource = resource('occupied')
    await writeFile(join(f.root, rejectedResource.path), 'Already present')
    const rejected = args(baseline.revision, 'rejected-copy', { ...change('duplicate', 'unused-id'), resource: rejectedResource })
    expect((await run(...rejected)).code).not.toBe(0)
    expect((await cli('notebook', 'inspect', '--operation-id', 'rejected-copy')).copyOperation).toMatchObject({
      status: 'not-applied', fileWrite: 'not-applied', noteId: 'unused-id'
    })
    expect(JSON.parse((await run(...rejected)).stderr).error.code).toBe('NOTEBOOK_COPY_NOT_APPLIED')
    expect(await readFile(join(f.root, rejectedResource.path), 'utf8')).toBe('Already present')

    const recoveredResource = resource('recovered')
    const recovery = args(baseline.revision, 'recover-copy', { ...change('duplicate', 'recovered-copy'), resource: recoveredResource })
    const history = store.recordHistory.bind(store)
    const loseReceipt = vi.spyOn(store, 'recordHistory').mockImplementationOnce(history).mockRejectedValueOnce(new Error('Lost saved receipt'))
    const writes = vi.spyOn(f.files, 'write')
    expect((await run(...recovery)).code).not.toBe(0)
    expect(loseReceipt).toHaveBeenCalledTimes(2)
    expect((await cli('notebook', 'inspect', '--operation-id', 'recover-copy')).copyOperation).toMatchObject({
      status: 'unconfirmed', fileWrite: 'unconfirmed', change: { ...change('duplicate', 'recovered-copy'), resource: recoveredResource }
    })
    const recovered = await cli(...recovery)
    expect(recovered.state.pages['recovered-copy'].resource).toEqual(recoveredResource)
    expect(writes).toHaveBeenCalledTimes(1)
    expect((await cli('notebook', 'inspect', '--operation-id', 'recover-copy')).copyOperation).toMatchObject({
      status: 'registered', fileWrite: 'unconfirmed'
    })
    expect((await store.readHistory({ noteId: 'recovered-copy', resource: recoveredResource })).entries[0]?.status).toBe('unconfirmed')
    baseline = recovered.state
    loseReceipt.mockRestore()
    writes.mockRestore()

    const duplicateArgs = args(baseline.revision, 'duplicate-note', change('duplicate', 'new-duplicate'))
    const created = await cli(...duplicateArgs)
    expect(created.state.pages['new-duplicate']).toMatchObject({ resource: duplicate, noteId: 'new-duplicate', title: 'Separate Note', sources: [] })
    expect(created.state.pages['new-duplicate'].followers).toBeUndefined()
    expect((await cli(...duplicateArgs)).state.revision).toBe(created.state.revision)
    const adoptionArgs = args(created.state.revision, 'add-as-new', change('adopt', 'new-copy'))
    await writeFile(join(f.root, externalCopy.path), stored + '\nEdited externally.\n')
    const stale = await run(...adoptionArgs)
    expect(stale.code).not.toBe(0)
    expect((await store.read()).pages['new-copy']).toBeUndefined()
    await writeFile(join(f.root, externalCopy.path), stored)
    const adopted = await cli(...adoptionArgs)
    expect(adopted.state.pages['new-copy'].resource).toEqual(externalCopy)
    for (const [where, noteId] of [[externalCopy, 'new-copy'], [duplicate, 'new-duplicate']] as const) {
      const content = readNoteMarkdownHeader(await readFile(join(f.root, where.path), 'utf8'))
      expect(content).toMatchObject({ status: 'valid', noteId, body: header.body })
      expect((await store.readHistory({ noteId, resource: where, limit: 2 })).entries).toMatchObject([{ noteId, status: 'committed', parentEventId: null }])
    }
    expect(await readFile(join(f.root, original.path), 'utf8')).toBe(stored)
    expect((await cli('notebook', 'inspect', '--note', 'target', '--content')).content.resource).toEqual(original)
    expect((await cli('notebook', 'graph', '--all', '--review-file-identities')).fileIdentities.conflicts).toEqual([])
  }, 20_000)

  it('confirms two selected external moves through one CLI operation and scans each root once', async () => {
    const f = await fixture(), actor = { kind: 'user' as const, id: 'fixture' }
    const store = new AgentMuxNotebookStore(join(f.root, 'batch-index.json'), undefined, {
      verifyExternalRelocation: f.owner.verifyExternalRelocation.bind(f.owner)
    })
    const moves = await Promise.all(['target', 'source'].map(async noteId => {
      const from = { hostId: 'local', workspaceId: f.workspace.id, workspacePath: f.root, path: 'copied/' + noteId + '.recall.md' }
      const resource = { ...from, path: 'copied/new-' + noteId + '.recall.md' }
      const revision = fileUploadRevision(await readFile(join(f.root, from.path)))
      return { noteId, from, resource, revision }
    }))
    let catalog = await store.read()
    for (const move of moves) {
      catalog = await store.apply({ expectedRevision: catalog.revision, operationId: 'register-' + move.noteId,
        change: { kind: 'register', title: move.noteId, noteId: move.noteId, resource: move.from } }, actor)
      await rename(join(f.root, move.from.path), join(f.root, move.resource.path))
    }
    const { libraryId } = await store.readLibrary()
    const server = new AgentMuxControlServer({ socketPath: join(f.root, 'batch.sock'), coreClients: () => [], notebookStore: store, notebookObservation: f.owner })
    servers.push(server)
    await server.start()
    const directory = vi.spyOn(f.files, 'readDirectory')
    const apply = () => runCompiledObjectCli(['notebook', 'apply', '--revision', String(catalog.revision), '--operation-id', 'batch-moves',
      '--change-json', JSON.stringify({ kind: 'relocate-many', libraryId, moves })], objectCliEnvironment(f.root, { AGENTMUX_RPC_ENDPOINT: 'unix:' + server.path }))
    const changed = moves[1]!
    const sourcePath = join(f.root, changed.resource.path)
    const bytes = await readFile(sourcePath)
    await writeFile(sourcePath, Buffer.concat([bytes, Buffer.from('\nExternal edit.\n')]))
    expect((await apply()).code).not.toBe(0)
    expect(await store.read()).toEqual(catalog)
    await writeFile(sourcePath, bytes)
    directory.mockClear()
    const applied = await apply()
    expect(applied.code, applied.stderr).toBe(0)
    const saved = await store.read()
    for (const move of moves) expect(saved.pages[move.noteId]?.resource).toEqual(move.resource)
    expect(saved.trail.filter(event => event.operationId === 'batch-moves')).toMatchObject(moves.map(move => ({ noteId: move.noteId, locationSource: 'external' })))
    expect(directory.mock.calls.filter(([, path]) => path === '.')).toHaveLength(1)
    expect((await apply()).code).toBe(0)
    expect(directory.mock.calls.filter(([, path]) => path === '.')).toHaveLength(1)
  }, 20_000)

  it('uses one relocation scan for cross-Notebook links through the real CLI and Desktop snapshot', async () => {
    const f = await fixture()
    const actor = { kind: 'user' as const, id: 'fixture' }
    const resource = (path: string) => ({ hostId: 'local', workspaceId: f.workspace.id, workspacePath: f.root, path: 'copied/' + path })
    const target = resource('target.recall.md'), source = resource('source.recall.md')
    const actualTarget = resource('new-target.recall.md'), actualSource = resource('new-source.recall.md')
    let catalog = await f.store.apply({ expectedRevision: 0, operationId: 'create-other', change: { kind: 'create', notebookId: 'another-book', name: 'Another book' } }, actor)
    catalog = await f.store.apply({ expectedRevision: catalog.revision, operationId: 'register-target', change: { kind: 'register', title: 'Shared title', noteId: 'target', resource: target } }, actor)
    catalog = await f.store.apply({ expectedRevision: catalog.revision, operationId: 'register-source', change: { kind: 'register', notebookId: 'another-book', title: 'Research', noteId: 'source', resource: source } }, actor)
    await rename(join(f.root, target.path), join(f.root, actualTarget.path))
    await rename(join(f.root, source.path), join(f.root, actualSource.path))
    const server = new AgentMuxControlServer({ socketPath: join(f.root, 'graph.sock'), coreClients: () => [], notebookStore: f.store, notebookObservation: f.owner })
    servers.push(server)
    await server.start()
    const readDirectory = vi.spyOn(f.files, 'readDirectory')
    const cli = async (...args: string[]) => {
      const receipt = await runCompiledObjectCli(args, objectCliEnvironment(f.root, { AGENTMUX_RPC_ENDPOINT: 'unix:' + server.path }))
      expect(receipt.code, receipt.stdout + receipt.stderr).toBe(0)
      return JSON.parse(receipt.stdout).result
    }
    const graph = await cli('notebook', 'graph', '--note', 'target')
    expect(parseNotebookGraphSnapshot({ catalog, graph }, { noteId: 'target' }).graph).toMatchObject({
      observations: expect.arrayContaining([
        expect.objectContaining({ noteId: 'target', resource: actualTarget, relocatedFrom: target, status: 'read' }),
        expect.objectContaining({ noteId: 'source', resource: actualSource, relocatedFrom: source, status: 'read' })
      ]),
      references: [expect.objectContaining({ source: { noteId: 'source', blockId: 'source-text' }, sourceResource: actualSource, target: { kind: 'block', noteId: 'target', blockId: 'finding' }, resolution: 'resolved' })]
    })
    expect(readDirectory.mock.calls.filter(([, path]) => path === '.')).toHaveLength(1)
    expect(readDirectory.mock.calls.filter(([, path]) => path === 'copied')).toHaveLength(1)
    const link = await cli('notebook', 'resolve', '--link', '[[Shared title #结论]]')
    expect(link).toMatchObject({ observation: { resource: actualTarget, relocatedFrom: target }, result: { status: 'resolved', target: { noteId: 'target', blockId: 'finding' } } })
    expect(await f.store.read()).toEqual(catalog)
  }, 20_000)

  it('recovers one externally moved Note through the real CLI while retaining the original catalog', async () => {
    const f = await fixture()
    const old = { hostId: f.workspace.hostId, workspaceId: f.workspace.id, workspacePath: f.root, path: 'copied/target.recall.md' }
    const moved = { ...old, path: 'copied/renamed.recall.md' }
    const before = await f.store.apply({ expectedRevision: 0, operationId: 'register-relocation-original', change: { kind: 'register', noteId: 'target', title: 'Shared title', resource: old } }, { kind: 'user', id: 'fixture' })
    const server = new AgentMuxControlServer({ socketPath: join(f.root, 'relocation.sock'), coreClients: () => [], notebookStore: f.store, notebookObservation: f.owner })
    servers.push(server)
    await server.start()
    const directoryRead = vi.spyOn(f.files, 'readDirectory')
    const args = ['notebook', 'inspect', '--note', 'target', '--content']
    async function inspect(...options: string[]) {
      const receipt = await runCompiledObjectCli([...args, ...options], objectCliEnvironment(f.root, { AGENTMUX_RPC_ENDPOINT: 'unix:' + server.path }))
      expect(receipt.code, receipt.stdout + receipt.stderr).toBe(0)
      return JSON.parse(receipt.stdout).result.content
    }
    const initial = await inspect()
    expect(initial).toMatchObject({ status: 'read', resource: old, blockIds: ['finding', 'evidence'] })
    expect(directoryRead).not.toHaveBeenCalled()
    await rename(join(f.root, old.path), join(f.root, moved.path))
    await symlink('renamed.recall.md', join(f.root, 'copied', 'alias.recall.md'))
    const recovered = await inspect()
    expect(recovered).toMatchObject({ status: 'read', resource: moved, relocatedFrom: old, revision: initial.revision, content: initial.content })
    expect(directoryRead).toHaveBeenCalledWith(expect.objectContaining({ id: old.workspaceId, path: old.workspacePath }), '.')
    expect(await f.store.read()).toEqual(before)
    expect(await readFile(join(f.root, moved.path), 'utf8')).toBe(f.originals['target.recall.md'])
    expect(await inspect('--max-bytes', '12')).toMatchObject({ status: 'unknown', resource: old })
    await writeFile(join(f.root, moved.path), initial.content + '\n:::card{#unfinished}\n')
    const invalid = await inspect()
    expect(invalid).toMatchObject({ status: 'invalid', resource: moved, relocatedFrom: old, actualNoteId: 'target', message: expect.any(String) })
    expect(invalid.blockIds).toBeUndefined()
    await writeFile(join(f.root, moved.path), initial.content)

    const outside = { ...moved, workspaceId: 'another-workspace' }
    expect(() => parseNoteContentObservation({ ...recovered, resource: outside })).toThrow('same original Note and Workspace')
    const forgedFrom = parseNoteContentObservation({ ...recovered, relocatedFrom: { ...old, path: 'copied/other.recall.md' } })
    expect(noteContentInCatalogScope(before, forgedFrom)).toBe(false)

    await writeFile(join(f.root, 'copied', 'duplicate.recall.md'), initial.content)
    expect(await inspect()).toMatchObject({ status: 'unknown', resource: old, message: expect.stringContaining('several files') })
    await rm(join(f.root, 'copied', 'duplicate.recall.md'))
    await writeFile(join(f.root, 'copied', 'uncertain.recall.md'), 'A Note with an unconfirmed identity.')
    expect(await inspect()).toMatchObject({ status: 'unknown', resource: old, message: expect.stringContaining('identity') })
    await rm(join(f.root, 'copied', 'uncertain.recall.md'))
    await writeFile(join(f.root, old.path), body('other-original', 'Shared title', 'Another file now occupies this path.'))
    directoryRead.mockClear()
    expect(await inspect()).toMatchObject({ status: 'identity-mismatch', resource: old, actualNoteId: 'other-original' })
    expect(directoryRead).not.toHaveBeenCalled()
    expect(await f.store.read()).toEqual(before)
  }, 20_000)
  it('rebuilds nonempty copied files through actual CLI without original index and keeps all bytes/catalog untouched',async()=>{
    const f=await fixture(),before=await f.store.read()
    const recoveryDirectory = join(f.root, 'copied', '.agentmux-note-backups')
    await mkdir(recoveryDirectory)
    await writeFile(join(recoveryDirectory, 'target.recall.md'), f.originals['target.recall.md'])
    await writeFile(join(f.root, 'copied', '.agentmux-reclaim-' + 'a'.repeat(64) + '.note.md'), f.originals['target.recall.md'])
    const server=new AgentMuxControlServer({socketPath:join(f.root,'rpc.sock'),coreClients:()=>[],notebookStore:f.store,notebookObservation:f.owner});servers.push(server);await server.start()
    const result=await runCompiledObjectCli(['notebook','scan','--workspace','notes','--path','copied','--query','needle'],objectCliEnvironment(f.root,{AGENTMUX_RPC_ENDPOINT:'unix:'+server.path}))
    expect(result.code,result.stderr).toBe(0)
    const corpus=JSON.parse(result.stdout).result
    expect(corpus.scope).toMatchObject({workspaceId:'notes',path:'copied',completeness:'complete',snapshot:'per-file'})
    expect(corpus.coverage).toMatchObject({ directories: 1, files: 2, limited: false })
    expect(corpus.pages).toHaveLength(2)
    expect(corpus.pages.find((p:any)=>p.noteId==='target')).toMatchObject({title:'Shared title',blocks:[{blockId:'finding',headingLevel:2,text:'结论'},{blockId:'evidence',text:expect.stringContaining('needle')}]})
    expect(corpus.references).toEqual([expect.objectContaining({source:{noteId:'source',blockId:'source-text'},sourceResource:expect.objectContaining({path:'copied/source.recall.md'}),target:{kind:'block',noteId:'target',blockId:'finding'},occurrence:{kind:'stored',referenceId:'to-finding'},resolution:'resolved'})])
    expect(corpus.search.hits).toHaveLength(1)
    expect(corpus.search.hits[0]).toMatchObject({noteId:'target',blockId:'evidence',title:'Shared title',revision:fileUploadRevision(new TextEncoder().encode(f.originals['target.recall.md'])),resource:{hostId:'local',workspaceId:'notes',workspacePath:f.root,path:'copied/target.recall.md'},excerpt:'可靠知识来自原始证据。needle 原文必须可恢复。'})
    expect(corpus.search.hits[0].excerpt.slice(corpus.search.hits[0].match.from,corpus.search.hits[0].match.to)).toBe('needle')
    expect(await f.store.read()).toEqual(before)
    for(const [path,content]of Object.entries(f.originals))expect(await readFile(join(f.root,'copied',path),'utf8')).toBe(content)
    const help=await runCompiledObjectCli(['notebook','scan','--help'],objectCliEnvironment(f.root));expect(help.stdout).toContain('--max-files')
  })
  it('preserves duplicate titles and exact bound targets, while unbound names remain ambiguous',async()=>{
    const f=await fixture();await writeFile(join(f.root,'copied/other.recall.md'),body('other','Shared title','needle second'))
    await writeFile(join(f.root,'copied/query.recall.md'),body('query','Query','[[Shared title]]'))
    const result=await f.scan({query:'needle',limit:1})
    expect(result.pages).toHaveLength(4);expect(result.search.total).toBe(2);expect(result.search.hits).toHaveLength(1);expect(result.search.truncated).toBe(true)
    expect(result.references.find(r=>r.source.noteId==='source')!.resolution).toBe('resolved')
    expect(result.references.find(r=>r.source.noteId==='query')).toMatchObject({target:{kind:'unbound',text:'Shared title'},query:'Shared title',resolution:'ambiguous'})
  })
  it('never grants a unique query from an incomplete name or source scope, while keeping its original text',async()=>{
    const f=await fixture()
    await writeFile(join(f.root,'copied/query.recall.md'),body('query','Query','[[Shared title]]'))
    await writeFile(join(f.root,'copied/unknown-title.recall.md'),serializeNoteDocument(newNoteDocument('legacy title is not carried','legacy','legacy-block')))
    let result=await f.scan()
    expect(result.scope.completeness).toBe('partial')
    expect(result.references.find(r=>r.source.noteId==='query')).toMatchObject({target:{kind:'unbound',text:'Shared title'},resolution:'unknown'})
    // An incomplete title does not undermine a known exact ID if every physical source was read.
    expect(result.references.find(r=>r.source.noteId==='source')!.resolution).toBe('resolved')
    await writeFile(join(f.root,'copied/unknown-title.recall.md'),body('legacy','Complete title','legacy'))
    result=await f.scan();expect(result.references.find(r=>r.source.noteId==='query')).toMatchObject({target:{kind:'page',noteId:'target'},resolution:'resolved'})
    const ordered=new NotebookObservationOwner({workspace:()=>f.workspace,files:{read:f.files.read.bind(f.files),readDirectory:async(...args)=>(await f.files.readDirectory(...args)).sort((a,b)=>a.name.localeCompare(b.name))}})
    result=await ordered.scan({workspaceId:'notes',path:'copied',maxFiles:3})
    expect(result.scope.completeness).toBe('partial');expect(result.pages.map(p=>p.noteId)).toEqual(['query','source','target'])
    expect(result.references.find(r=>r.source.noteId==='query')).toMatchObject({target:{kind:'unbound',text:'Shared title'},resolution:'unknown'})
    expect(result.references.find(r=>r.source.noteId==='source')).toMatchObject({target:{kind:'block',noteId:'target',blockId:'finding'},resolution:'unknown'})
    await writeFile(join(f.root,'copied/unknown-title.recall.md'),'broken unreadable identity')
    result=await f.scan();expect(result.references.every(r=>r.resolution==='unknown')).toBe(true)
    await writeFile(join(f.root,'copied/known-duplicate-title.recall.md'),body('another','Shared title','known second candidate'))
    result=await f.scan();expect(result.references.find(r=>r.source.noteId==='query')!.resolution).toBe('ambiguous')
    expect(result.references.find(r=>r.source.noteId==='source')!.resolution).toBe('unknown')
  })
  it('finds externally added unanchored Markdown through actual CLI without inventing an identity or changing source',async()=>{
    const f=await fixture(),path=join(f.root,'copied/target.recall.md')
    const raw=f.originals['target.recall.md']+'\nExternal paragraph has unanchored-needle.\n'
    await writeFile(path,raw)
    const server=new AgentMuxControlServer({socketPath:join(f.root,'rpc.sock'),coreClients:()=>[],notebookStore:f.store,notebookObservation:f.owner});servers.push(server);await server.start()
    const result=await runCompiledObjectCli(['notebook','scan','--workspace','notes','--path','copied','--query','unanchored-needle'],objectCliEnvironment(f.root,{AGENTMUX_RPC_ENDPOINT:'unix:'+server.path}))
    expect(result.code,result.stderr).toBe(0)
    const corpus=JSON.parse(result.stdout).result
    expect(corpus.scope.completeness).toBe('partial');expect(corpus.search.hits).toEqual([expect.objectContaining({noteId:'target',blockId:null,revision:fileUploadRevision(new TextEncoder().encode(raw)),resource:expect.objectContaining({path:'copied/target.recall.md'}),excerpt:'External paragraph has unanchored-needle.'})])
    expect(corpus.pages.find((p:any)=>p.noteId==='target').unanchoredBlockCount).toBe(1)
    expect(await readFile(path,'utf8')).toBe(raw)
    const forged={...corpus,search:{...corpus.search,hits:corpus.search.hits.map((hit:any)=>({...hit,resource:{...hit.resource,path:'copied/source.recall.md'},noteId:'source',title:'Research',revision:corpus.pages.find((p:any)=>p.noteId==='source').revision}))}}
    expect(()=>parseNoteCorpusResult(forged,{workspaceId:'notes',path:'copied',query:'unanchored-needle'})).toThrow(expect.objectContaining({code:'CONTROL_PROTOCOL_ERROR'}))
  })
  it('retains duplicate IDs as separate resources and never grants an ambiguous exact target',async()=>{
    const f=await fixture();await writeFile(join(f.root,'copied/duplicate.recall.md'),body('target','Other source','needle duplicate'))
    const result=await f.scan({query:'needle'})
    expect(result.scope.completeness).toBe('partial');expect(result.duplicateNoteIds).toEqual(['target']);expect(result.pages.filter(p=>p.noteId==='target')).toHaveLength(2)
    expect(result.references[0]!.resolution).toBe('ambiguous');expect(result.search.hits).toHaveLength(2)
  })
  it('rebuilds source edits with exact fresh revisions and distinguishes missing targets from incomplete scope',async()=>{
    const f=await fixture(),first=await f.scan({query:'needle'}),raw=body('target','Renamed in source','edited source newword')
    await writeFile(join(f.root,'copied/target.recall.md'),raw)
    const next=await f.scan({query:'newword'});expect(next.search.hits).toHaveLength(1);expect(next.search.hits[0]!.revision).not.toBe(first.search.hits[0]!.revision);expect(next.pages.find(p=>p.noteId==='target')!.title).toBe('Renamed in source');expect(next.references[0]!.resolution).toBe('missing')
    await rm(join(f.root,'copied/target.recall.md'));expect((await f.scan()).references[0]!.resolution).toBe('missing')
    const partial=await f.scan({maxBytes:1});expect(partial.scope.completeness).toBe('unknown');expect(partial.coverage.issues.length).toBeGreaterThan(0);expect(partial.pages).toEqual([])
  })
  it('includes ignored ordinary Markdown, reports symlink boundaries, and never reads outside the exact directory',async()=>{
    const f=await fixture();await writeFile(join(f.root,'.gitignore'),'copied/ignored.recall.md\n');await writeFile(join(f.root,'copied/ignored.recall.md'),body('ignored','Ignored','needle ignored'))
    await writeFile(join(f.root,'outside.recall.md'),body('outside','Outside','needle outside'));await symlink(join(f.root,'outside.recall.md'),join(f.root,'copied/link.recall.md'))
    const result=await f.scan({query:'needle'});expect(result.pages.map(p=>p.noteId)).toContain('ignored');expect(result.pages.map(p=>p.noteId)).not.toContain('outside');expect(result.scope.completeness).toBe('partial');expect(result.coverage.issues.some(i=>i.kind==='symlink')).toBe(true)
  })
  it('reports bounded scopes and rereads explicitly with a larger budget; does not persist an empty index',async()=>{
    const f=await fixture(),limited=await f.scan({maxFiles:1,query:'needle'})
    expect(limited.coverage.files).toBe(1);expect(limited.coverage.limited).toBe(true);expect(limited.scope.completeness).toBe('partial')
    expect((await f.scan({maxFiles:10})).scope.completeness).toBe('complete')
    await mkdir(join(f.root,'copied/nested'));await writeFile(join(f.root,'copied/nested/nested.recall.md'),body('nested','Nested','needle'))
    const dirs=await f.scan({maxDirectories:1});expect(dirs.coverage.directories).toBe(1);expect(dirs.scope.completeness).toBe('partial');expect(dirs.pages).toHaveLength(2)
    expect((await f.scan({maxDirectories:2})).pages).toHaveLength(3)
  })
  it('stops real source reads at this scan budget and leaves unrelated Notes unread',async()=>{
    const f=await fixture(),reads:string[]=[]
    await writeFile(join(f.root,'outside.recall.md'),body('outside','Outside','needle'))
    const owner=new NotebookObservationOwner({workspace:()=>f.workspace,files:{readDirectory:f.files.readDirectory.bind(f.files),read:async(...args)=>{reads.push(args[1]);return f.files.read(...args)}}})
    const limited=await owner.scan({workspaceId:'notes',path:'copied',maxFiles:1})
    expect(limited.scope.completeness).toBe('partial');expect(reads).toHaveLength(1);expect(reads[0]).toMatch(/^copied\//u)
    reads.length=0
    const expanded=await owner.scan({workspaceId:'notes',path:'copied',maxBytes:32*1024*1024})
    expect(expanded.scope.completeness).toBe('complete');expect(reads).toHaveLength(2);expect(reads).not.toContain('outside.recall.md')
  })
  it('does not fabricate missing title metadata, actors, followers, organization or history',async()=>{
    const f=await fixture();await writeFile(join(f.root,'copied/legacy.recall.md'),serializeNoteDocument(newNoteDocument('original','old','old-block')))
    const result=await f.scan();expect(result.scope.completeness).toBe('partial');expect(result.pages.find(p=>p.noteId==='old')!.title).toBeNull()
    expect(await f.store.read()).toEqual(emptyNotebookState())
    for(const p of result.pages)for(const field of ['followers','history','notebookId','actor'])expect(p).not.toHaveProperty(field)
  })
  it('keeps an acknowledged organized/followed catalog and original metadata byte-for-byte while scanning unrelated copied files',async()=>{
    const f=await fixture(),actor={kind:'user' as const,id:'person'}
    let state=await f.store.read()
    state=await f.store.apply({expectedRevision:state.revision,operationId:'register-retained',change:{kind:'register',noteId:'retained',title:'Retained catalog page',resource:{hostId:'local',workspaceId:'notes',workspacePath:f.root,path:'original.recall.md'}}},actor)
    state=await f.store.apply({expectedRevision:state.revision,operationId:'follow-retained',change:{kind:'follow',noteId:'retained'}},actor)
    const before=await f.store.read(),scanned=await f.scan({query:'needle'})
    expect(scanned.pages).toHaveLength(2);expect(scanned.pages.some(page=>page.noteId==='retained')).toBe(false)
    expect(await f.store.read()).toEqual(before)
    expect(before.pages.retained!.followers).toEqual([expect.objectContaining({actor})])
  })
  it('does not claim a missing identity when an unreadable or malformed source could contain it',async()=>{
    const f=await fixture();await writeFile(join(f.root,'copied/target.recall.md'),'---\nschema: broken\n---\noriginal damaged bytes')
    const result=await f.scan();expect(result.scope.completeness).toBe('partial');expect(result.coverage.issues.some(i=>i.kind==='invalid')).toBe(true)
    expect(result.references[0]!.resolution).toBe('unknown');expect(await readFile(join(f.root,'copied/target.recall.md'),'utf8')).toContain('original damaged bytes')
  })
  it('uses the same header codec, preserves title through body edits, and rejects malformed title without touching bytes',()=>{
    const raw=body('stable','A readable title: 知识','continuous document'),read=readNoteDocument(raw);expect(read.status).toBe('valid')
    if(read.status==='valid'){expect(read.note.title).toBe('A readable title: 知识');expect(serializeNoteDocument({...read.note,content:newNoteDocument('new body','stable','stable-block').content})).toContain('title: "A readable title: 知识"')}
    expect(readNoteDocument(raw.replace('title: "A readable title: 知识"','title: [bad]')).status).toBe('invalid')
  })
  it('cancels a pending original directory read promptly and starts no later file read',async()=>{
    const f=await fixture(),controller=new AbortController();let release!:(value:[])=>void,started!:()=>void,reads=0
    const opened=new Promise<void>(resolve=>{started=resolve})
    const owner=new NotebookObservationOwner({workspace:()=>f.workspace,files:{read:async()=>{reads++;throw Error('must not read')},readDirectory:()=>new Promise(resolve=>{release=resolve;started()})}})
    const service=new AgentMuxRpcService({coreClients:()=>[],notebookStore:f.store,notebookObservation:owner})
    const result=service.call('notebook.scan',{workspaceId:'notes',path:'copied'},{signal:controller.signal});await opened;controller.abort(new DOMException('cancel this observation','AbortError'))
    await expect(result).rejects.toMatchObject({name:'AbortError'});release([]);expect(reads).toBe(0);expect(await f.store.read()).toEqual(emptyNotebookState())
  })
  it('keeps unmapped/read-failed/malformed scopes unknown or partial and validates exact result identities',async()=>{
    const f=await fixture(),good=await f.scan({query:'needle'})
    expect(()=>parseNoteCorpusResult({...good,scope:{...good.scope,path:'elsewhere'}},{workspaceId:'notes',path:'copied',query:'needle'})).toThrow(expect.objectContaining({code:'CONTROL_PROTOCOL_ERROR'}))
    expect(()=>parseNoteCorpusResult({...good,search:{...good.search,hits:good.search.hits.map(h=>({...h,revision:'wrong'}))}},{workspaceId:'notes',path:'copied',query:'needle'})).toThrow(expect.objectContaining({code:'CONTROL_PROTOCOL_ERROR'}))
    const params={workspaceId:'notes',path:'copied',query:'needle'}
    for(const completeness of [['complete'],{toString:()=> 'complete'},true])expect(()=>parseNoteCorpusResult({...good,scope:{...good.scope,completeness}},params)).toThrow(expect.objectContaining({code:'CONTROL_PROTOCOL_ERROR'}))
    for(const kind of [['mapping'],{toString:()=> 'mapping'},true])expect(()=>parseNoteCorpusResult({...good,coverage:{...good.coverage,issues:[{path:'copied',kind,message:'unconfirmed'}]}},params)).toThrow(expect.objectContaining({code:'CONTROL_PROTOCOL_ERROR'}))
    for(const mode of [['link'],{toString:()=> 'link'},true])expect(()=>parseNoteCorpusResult({...good,references:good.references.map(ref=>({...ref,mode}))},params)).toThrow(expect.objectContaining({code:'CONTROL_PROTOCOL_ERROR'}))
    for(const resolution of [['resolved'],{toString:()=> 'resolved'},true])expect(()=>parseNoteCorpusResult({...good,references:good.references.map(ref=>({...ref,resolution}))},params)).toThrow(expect.objectContaining({code:'CONTROL_PROTOCOL_ERROR'}))
    expect(()=>parseNoteCorpusResult({...good,pages:good.pages.map(page=>({...page,revision:'not-a-digest'}))},params)).toThrow(expect.objectContaining({code:'CONTROL_PROTOCOL_ERROR'}))
    f.setWorkspace(undefined);expect((await f.scan()).scope.completeness).toBe('unknown')
    expect(()=>parseNoteCorpusParams({workspaceId:'notes',path:'../other'})).toThrow();expect(()=>parseNoteCorpusParams({workspaceId:'notes',path:'copied',actor:{kind:'agent',id:'forged'}})).toThrow()
    const service=new AgentMuxRpcService({coreClients:()=>[],notebookStore:f.store});await expect(service.call('notebook.scan',{workspaceId:'notes',path:'copied'})).rejects.toMatchObject({code:'CONTROL_UNAVAILABLE'});expect((await service.call('notebook.ls',{})).state.pages).toEqual({})
  })
})
