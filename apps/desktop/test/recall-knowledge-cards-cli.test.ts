import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { AGENTMUX_CONTROL_SCHEMA_VERSION, AgentMuxControlServer, connectAgentMuxRpc, type AgentMuxRpcParams, type ExecutionHost } from '@agentmux/core'
import { AgentMuxNotesStorage, AgentMuxNotebookStore } from '@agentmux/core/notebook-store'
import { recallCardBlocks, recallCardHref, type RecallCard } from '@agentmux/core/notebook-observation'
import { newNoteDocument, readNoteDocument, recallCardNoteBlock, serializeNoteDocument } from '@agentmux/client-ui/note/note-document'
import { WorkspaceFiles } from '../src/main/workspace-files'
import { NotebookObservationOwner } from '../../host/src/notebook-observation-owner'
import { objectCliEnvironment, runCompiledObjectCli } from '../../../packages/core/test/helpers/object-cli-rpc'
import { focusFacts } from '../../../packages/core/test/fixtures/desktop-focus-facts'
import { AgentMuxRpcService } from '../../../packages/core/src/public-rpc-service'

it('derives saved Recall occurrences from original files through the shipping Notebook CLI', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amx-recall-cli-')))
  const workspace = { id: 'notes', hostId: 'local', path: root, name: 'Notes', kind: 'folder' as const }
  const catalogPath = join(root, 'catalog.json')
  const store = new AgentMuxNotebookStore(catalogPath)
  const newOwner = () => new NotebookObservationOwner({ workspace: id => id === workspace.id ? workspace : undefined,
    files: new WorkspaceFiles(() => ({ kind: 'local' }) as ExecutionHost) })
  const newServer = (notebookStore: AgentMuxNotebookStore) => new AgentMuxControlServer({
    socketPath: join(root, 'control.sock'), coreClients: () => [], notebookStore, notebookObservation: newOwner()
  })
  let server = newServer(store)
  try {
    const card: RecallCard = { id: 'checkpoint', title: 'Selected conversation record', routeHostId: 'connection-route',
      reference: { hostId: 'source-namespace', agentSessionId: 'original-agent', source: { kind: 'captured', recordId: 'original-record' } } }
    const note = newNoteDocument('', 'recall-entry', 'capture-block')
    const link = { type: 'link', attrs: { href: recallCardHref(card) } }
    note.content.content![0]!.content = [{ type: 'text', text: card.title, marks: [link] }]
    const path = 'entry.recall.md'
    await writeFile(join(root, path), serializeNoteDocument(note))
    await store.apply({ operationId: 'register-entry', expectedRevision: (await store.read()).revision,
      change: { kind: 'register', noteId: note.noteId, title: 'Recall entry', resource: { hostId: workspace.hostId, workspaceId: workspace.id, workspacePath: root, path } } },
    { kind: 'user', id: 'reader' })
    await server.start()
    const env = objectCliEnvironment(root, { AGENTMUX_RPC_ENDPOINT: 'unix:' + server.path })
    const graph = async () => {
      const result = await runCompiledObjectCli(['notebook', 'graph', '--note', note.noteId], env)
      expect(result.code, result.stderr + result.stdout).toBe(0)
      return JSON.parse(result.stdout).result
    }
    expect((await graph()).recallCards).toEqual([{ source: { noteId: note.noteId, blockId: 'capture-block' }, card }])

    const title = note.content.content![0]!
    const native = recallCardNoteBlock(card, 'capture-block', [
      { type: 'heading', attrs: { blockId: 'section', level: 3 }, content: [{ type: 'text', text: 'Recorded details' }] },
      { type: 'bulletList', content: [{ type: 'listItem', attrs: { blockId: 'entry' },
        content: [{ type: 'paragraph', attrs: { blockId: 'entry-text' }, content: [{ type: 'text', text: 'Keep one original anchor.' }] }] }] },
      { type: 'codeBlock', attrs: { blockId: 'example', language: 'text' }, content: [{ type: 'text', text: 'original source bytes' }] }
    ])
    const [, ...contents] = native.content!
    const source = contents.pop()!
    note.content.content = [{ type: 'blockquote', attrs: { blockId: 'original-card-container' }, content: [
      { type: 'paragraph', attrs: { blockId: 'capture-block' }, content: [
        { type: 'text', text: card.title }, { type: 'hardBreak' }, ...source.content!
      ] },
      ...contents
    ] }]
    const grouped = serializeNoteDocument(note)
    const reopened = readNoteDocument(grouped)
    expect(reopened.status === 'valid' && recallCardBlocks(reopened.note.content)[0]?.body?.map(block => block.type))
      .toEqual(['heading', 'bulletList', 'codeBlock'])
    await writeFile(join(root, path), grouped)
    const observed = await graph()
    expect(observed.recallCards).toEqual([{ source: { noteId: note.noteId, blockId: 'capture-block' }, card }])
    expect(JSON.stringify(observed)).not.toContain('original source bytes')
    const search = await runCompiledObjectCli(['notebook', 'scan', '--workspace', workspace.id, '--path', '.', '--query', 'original source bytes'], env)
    expect(search.code, search.stderr + search.stdout).toBe(0)
    expect(JSON.parse(search.stdout).result.search.hits).toEqual([expect.objectContaining({ noteId: note.noteId, blockId: 'capture-block' })])

    note.content.content = [title]
    note.content.content![0]!.content = [
      { type: 'text', text: 'Selected', marks: [link, { type: 'bold' }] },
      { type: 'text', text: ' conversation record', marks: [link] }
    ]
    const formatted = serializeNoteDocument(note)
    expect(formatted).toContain('**Selected**')
    await writeFile(join(root, path), formatted)
    await server.stop()
    server = newServer(new AgentMuxNotebookStore(catalogPath))
    await server.start()
    expect((await graph()).recallCards).toEqual([{ source: { noteId: note.noteId, blockId: 'capture-block' }, card }])

    note.content.content![0]!.content!.push({ type: 'text', text: ' · Retained decision' })
    await writeFile(join(root, path), serializeNoteDocument(note))
    expect((await graph()).recallCards).toEqual([{ source: { noteId: note.noteId, blockId: 'capture-block' },
      card: { ...card, title: card.title + ' · Retained decision' } }])

    note.content.content![0]!.content!.push({ type: 'text', text: 'Another source', marks: [
      { type: 'link', attrs: { href: recallCardHref({ ...card, id: 'another-point' }) } }
    ] })
    await writeFile(join(root, path), serializeNoteDocument(note))
    expect((await graph()).recallCards).toBeUndefined()

    await writeFile(join(root, path), grouped.replace('> Selected conversation record', '> Revised title'))
    expect((await graph()).recallCards).toEqual([{ source: { noteId: note.noteId, blockId: 'capture-block' },
      card: { ...card, title: 'Revised title' } }])

    const noSource = readNoteDocument(grouped)
    if (noSource.status !== 'valid') throw new Error(noSource.message)
    noSource.note.content.content![0]!.content![0]!.content = [{ type: 'text', text: card.title }]
    await writeFile(join(root, path), serializeNoteDocument(noSource.note))
    expect((await graph()).recallCards).toBeUndefined()
  } finally { await server.stop(); await rm(root, { recursive: true, force: true }) }
})

it('finds and connects hand-written cards from new file revisions through the original public CLI', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amx-recall-cli-')))
  const workspace = { id: 'notes', hostId: 'local', path: root, name: 'Notes', kind: 'folder' as const }
  const store = new AgentMuxNotebookStore(join(root, 'catalog.json'))
  const owner = new NotebookObservationOwner({ workspace: id => id === workspace.id ? workspace : undefined,
    files: new WorkspaceFiles(() => ({ kind: 'local' }) as ExecutionHost) })
  const server = new AgentMuxControlServer({ socketPath: join(root, 'control.sock'), coreClients: () => [], notebookStore: store, notebookObservation: owner })
  const manualNote = (id: string, title: string, body: string) =>
    ['---', 'schema: agentmux.note.md.v1', 'note-id: "' + id + '"', 'title: "' + title + '"', '---', '', body, ''].join('\n')
  const evidence = manualNote('experiment', 'Experiment',
    'Intro.\n\n:::card{#result}\n\n## Findings\n\nFresh evidence here.\n\nA second line of evidence.\n\n:::\n\nOutside the card.')
  const reference = manualNote('report', 'Report',
    ':::card{#discussion}\n\nRead [[Experiment #^result]].\n\n:::')
  try {
    await writeFile(join(root, 'experiment.recall.md'), evidence)
    await writeFile(join(root, 'report.recall.md'), reference)
    await server.start()
    const env = objectCliEnvironment(root, { AGENTMUX_RPC_ENDPOINT: 'unix:' + server.path })
    const cli = async (args: string[]) => {
      const result = await runCompiledObjectCli(['notebook', ...args], env)
      expect(result.code, result.stderr + result.stdout).toBe(0)
      return JSON.parse(result.stdout).result
    }
    const scan = (query: string) => cli(['scan', '--workspace', workspace.id, '--path', '.', '--query', query])
    const before = await scan('evidence')
    expect(before.pages.find((page: { noteId: string }) => page.noteId === 'experiment')?.blocks)
      .toEqual([expect.objectContaining({ blockId: 'result', type: 'noteCard' })])
    expect(before.search.hits).toEqual([expect.objectContaining({ noteId: 'experiment', blockId: 'result', excerpt: 'Fresh evidence here.' })])
    expect(before.search.total).toBe(1)
    const connection = { source: { noteId: 'report', blockId: 'discussion' },
      target: { kind: 'block', noteId: 'experiment', blockId: 'result' }, occurrence: expect.objectContaining({ kind: 'text' }), resolution: 'resolved' }
    expect(before.references).toEqual([expect.objectContaining(connection)])
    expect((await store.read()).pages).toEqual({})

    for (const [noteId, title] of [['experiment', 'Experiment'], ['report', 'Report']] as const) {
      await store.apply({ operationId: 'register-' + noteId, expectedRevision: (await store.read()).revision,
        change: { kind: 'register', noteId, title, resource: { hostId: workspace.hostId, workspaceId: workspace.id, workspacePath: root, path: noteId + '.recall.md' } } },
      { kind: 'user', id: 'reader' })
    }
    expect((await cli(['graph', '--note', 'report'])).references).toEqual([expect.objectContaining(connection)])
    expect((await cli(['graph', '--note', 'experiment'])).references).toEqual([expect.objectContaining(connection)])
    expect((await cli(['resolve', '--link', '[[Experiment #^result]]'])).result)
      .toEqual({ status: 'resolved', target: { noteId: 'experiment', blockId: 'result' } })

    const changed = evidence.replace('Fresh evidence here.', 'Updated finding after editing in Source.')
    await writeFile(join(root, 'experiment.recall.md'), changed)
    const after = await scan('Updated finding')
    expect(after.search.hits).toEqual([expect.objectContaining({ noteId: 'experiment', blockId: 'result', excerpt: 'Updated finding after editing in Source.' })])
    expect(after.search.hits[0]!.revision).not.toBe(before.search.hits[0]!.revision)
    expect((await cli(['graph', '--note', 'experiment'])).references).toEqual([expect.objectContaining(connection)])
    expect(await readFile(join(root, 'experiment.recall.md'), 'utf8')).toBe(changed)
  } finally { await server.stop(); await rm(root, { recursive: true, force: true }) }
})

it('opens Recall URIs through the existing public app.focus request without rewriting the original identity', async () => {
  const { ObjectCliProbe } = await import('../../../packages/core/test/helpers/object-cli-rpc')
  const { formatAmuxObjectLink, parseAmuxObjectLink } = await import('@agentmux/core')
  const target = { kind: 'recall' as const, libraryId: 'origin/library', noteId: '研究/笔记', blockId: 'finding-a' }
  const uri = formatAmuxObjectLink(target)
  expect(uri).toBe('amux://recall/%E7%A0%94%E7%A9%B6%2F%E7%AC%94%E8%AE%B0/block/finding-a?library=origin%2Flibrary')
  expect(parseAmuxObjectLink(uri)).toEqual(target)
  for (const bad of [uri + '&library=another', uri + '#other', 'amux://recall/card/only-note', 'amux://recall/note/..', 'amux://recall/note/%00'])
    expect(() => parseAmuxObjectLink(bad)).toThrow()
  const legacy = 'amux://recall/card/%E7%A0%94%E7%A9%B6%2F%E7%AC%94%E8%AE%B0/finding-a'
  const { libraryId: _library, ...unscoped } = target
  expect(parseAmuxObjectLink(legacy)).toEqual(unscoped)
  expect(() => formatAmuxObjectLink(unscoped)).toThrow(/Notes library/u)
  expect(parseAmuxObjectLink('amux://recall/note/reading')).toEqual({ kind: 'recall', noteId: 'reading' })
  const colliding = { ...target, noteId: 'card' }
  expect(formatAmuxObjectLink(colliding)).toBe('amux://recall/card/block/finding-a?library=origin%2Flibrary')
  expect(parseAmuxObjectLink(formatAmuxObjectLink(colliding))).toEqual(colliding)
  expect(parseAmuxObjectLink('amux://recall/card/block/finding-a')).toEqual({ kind: 'recall', noteId: 'block', blockId: 'finding-a' })
  const probe = new ObjectCliProbe()
  try {
    await probe.start()
    const result = await probe.run(['app', 'focus', '--recall', uri])
    expect(JSON.parse(result.stderr).error.code).toBe('CLI_ROUTE_PROBE')
    expect(probe.requests).toEqual([expect.objectContaining({ method: 'app.focus', params: expect.objectContaining({ target, inputPolicy: 'preserve' }) })])
    const previous = await probe.run(['app', 'focus', '--recall', legacy])
    expect(previous.code).not.toBe(0)
    expect(JSON.parse(previous.stderr).error).toMatchObject({
      code: 'INVALID_CLI_ARGUMENT', message: expect.stringContaining('copy a new link')
    })
    const mixed = await probe.run(['app', 'focus', '--recall', uri, '--surface', 'survey'])
    expect(JSON.parse(mixed.stderr).error.code).toBe('INVALID_CLI_ARGUMENT')
    expect(probe.requests).toHaveLength(1)
  } finally { await probe.stop() }
})

it('rejects an unscoped Recall request before the SDK connects or a relay forwards it', async () => {
  const { ObjectCliProbe } = await import('../../../packages/core/test/helpers/object-cli-rpc')
  const unscoped = { target: { kind: 'recall', noteId: 'same-note', blockId: 'same-block' },
    inputPolicy: 'preserve' } as AgentMuxRpcParams<'app.focus'>
  const target = { kind: 'recall' as const, libraryId: 'original-library', noteId: 'same-note', blockId: 'same-block' }
  const scoped = { ...unscoped, target }
  const rejection = { code: 'INVALID_CONTROL_REQUEST', message: expect.stringContaining('Notes library ID') }
  const alternate = { ...target, libraryId: 'other-library' }
  const { operation: _operation, ...facts } = focusFacts({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId: 'original-focus',
    operation: 'focus', target: alternate, inputPolicy: 'preserve' })
  const receipt = {
    ...facts,
    navigation: { ...facts.navigation, selection: { ...facts.navigation.selection, surface: 'recall', mainSurface: 'recall' } },
    presentation: { ...facts.presentation, provenance: 'observed', state: 'main-visible', tabId: null, regionId: null,
      recall: { libraryId: alternate.libraryId, noteId: alternate.noteId, blockId: alternate.blockId } }
  } satisfies Omit<ReturnType<typeof focusFacts>, 'operation'>
  const forward = vi.fn(async (_method: string, _params: unknown) => receipt)
  const relay = new AgentMuxRpcService({ forwardControl: async (method, params) => await forward(method, params) as never })
  const probe = new ObjectCliProbe(() => receipt)
  await probe.start()
  const connect = vi.fn(async () => {})
  const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: probe.socketPath }, prepareUnixConnection: connect })
  try {
    await expect(client.call('app.focus', unscoped)).rejects.toMatchObject(rejection)
    expect(connect).not.toHaveBeenCalled()
    await expect(relay.call('app.focus', unscoped)).rejects.toMatchObject(rejection)
    expect(forward).not.toHaveBeenCalled()
    expect(probe.requests).toHaveLength(0)
    const otherLibrary = {
      code: 'CONTROL_PROTOCOL_ERROR', message: expect.stringContaining('Business result belongs to another target')
    }
    await expect(relay.call('app.focus', scoped)).rejects.toMatchObject(otherLibrary)
    await expect(client.call('app.focus', scoped)).rejects.toMatchObject(otherLibrary)
    expect(probe.requests).toEqual([expect.objectContaining({ params: scoped })])
    expect(forward).toHaveBeenCalledExactlyOnceWith('app.focus', scoped)
    forward.mockResolvedValueOnce({ ...receipt, navigation: { ...receipt.navigation, requested: target },
      presentation: { ...receipt.presentation, recall: { ...receipt.presentation.recall, libraryId: target.libraryId } } })
    await expect(relay.call('app.focus', scoped)).resolves.toMatchObject({
      navigation: { state: 'applied', requested: target }, presentation: { recall: { libraryId: target.libraryId } }
    })
  } finally { await client.dispose(); await probe.stop(); await relay.dispose() }
})

it('reads only the original Daily library through CLI and confirms a complete adopted copy from another device', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amx-recall-owners-')))
  const original = join(root, 'original'), independent = join(root, 'independent'), replica = join(root, 'replica')
  const noteId = 'daily-same-day', blockId = 'finding', path = 'Daily.recall.md'
  const servers: AgentMuxControlServer[] = []
  const workspace = (directory: string) => ({ id: 'notes', hostId: 'local', path: directory, name: 'Notes', kind: 'folder' as const })
  async function create(directory: string, body: string) {
    await mkdir(directory)
    const store = new AgentMuxNotebookStore(join(directory, 'notebooks.root.json'))
    const note = newNoteDocument(body, noteId, 'original-text', 'Daily')
    note.content.content!.push({ type: 'noteCard', attrs: { blockId }, content: [{ type: 'paragraph', content: [{ type: 'text', text: body }] }] })
    await writeFile(join(directory, path), serializeNoteDocument(note))
    await store.apply({ expectedRevision: 0, operationId: 'same-day-create', change: { kind: 'register', noteId, title: 'Daily',
      resource: { hostId: 'local', workspaceId: 'notes', workspacePath: directory, path } } }, { kind: 'user', id: 'owner' })
    return store
  }
  async function listen(directory: string, store: AgentMuxNotebookStore, socketName: string) {
    const owner = new NotebookObservationOwner({ workspace: id => id === 'notes' ? workspace(directory) : undefined,
      files: new WorkspaceFiles(() => ({ kind: 'local' }) as ExecutionHost) })
    const server = new AgentMuxControlServer({ socketPath: join(root, socketName), coreClients: () => [], notebookStore: store, notebookObservation: owner })
    servers.push(server)
    await server.start()
    const run = (args: string[]) => runCompiledObjectCli(['notebook', ...args], objectCliEnvironment(directory, { AGENTMUX_RPC_ENDPOINT: 'unix:' + server.path }))
    const ls = await run(['ls', '--with-library']); expect(ls.code, ls.stderr).toBe(0)
    return { run, libraryId: JSON.parse(ls.stdout).result.libraryId }
  }
  try {
    const source = await listen(original, await create(original, 'Original card evidence.'), 'original.sock')
    const foreign = await listen(independent, await create(independent, 'Independent card evidence.'), 'independent.sock')
    expect(source.libraryId).toEqual(expect.any(String))
    expect(foreign.libraryId).not.toBe(source.libraryId)
    const legacyList = await foreign.run(['ls'])
    expect(legacyList.code, legacyList.stderr).toBe(0)
    expect(Object.keys(JSON.parse(legacyList.stdout).result)).toEqual(['state'])
    const args = ['inspect', '--library', source.libraryId, '--note', noteId, '--content']
    const rejected = await foreign.run(args)
    expect(rejected.code).not.toBe(0)
    expect(JSON.parse(rejected.stderr).error.code).toBe('NOTEBOOK_READ_UNCONFIRMED')
    expect(rejected.stdout).not.toContain('Independent card evidence.')
    await cp(original, replica, { recursive: true })
    const copy = await listen(replica, new AgentMuxNotebookStore(undefined, new AgentMuxNotesStorage(join(root, 'new-profile', 'library.json'), replica)), 'replica.sock')
    expect(copy.libraryId).toBe(source.libraryId)
    const confirmed = await copy.run(args)
    expect(confirmed.code, confirmed.stderr).toBe(0)
    expect(JSON.parse(confirmed.stdout).result.content).toMatchObject({ libraryId: source.libraryId, noteId,
      status: 'read', blockIds: ['original-text', blockId], resource: { workspacePath: replica }, content: expect.stringContaining('Original card evidence.') })
  } finally {
    for (const server of servers.reverse()) await server.stop()
    await rm(root, { recursive: true, force: true })
  }
}, 30_000)
