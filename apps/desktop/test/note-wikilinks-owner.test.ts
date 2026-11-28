import { noteInlineLinkContent } from '@agentmux/client-ui/note/note-wikilinks'
import { serializeNoteDocument } from '@agentmux/client-ui/note/note-document'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxControlServer, parseNotebookGraph, type NotebookGraph } from '@agentmux/core'
import { parseNotebookResolveResult, scanNoteWikiLinks, type NotebookResolveParams } from '@agentmux/core/note-links'
import { AgentMuxNotebookStore } from '@agentmux/core/notebook-store'
import { prepareNoteWikiLinks } from '@agentmux/client-ui/note/note-wikilinks'
import { noteKnowledge } from '@agentmux/client-ui/note/note-knowledge'
import { newNoteDocument, readNoteDocument, type NoteDocument } from '@agentmux/client-ui/note/note-document'
import { FileReadOwner } from '@agentmux/host/file-read-owner'
import { NoteFileWriter } from '@agentmux/host/note-file-writer'
import { NoteTitleFileWriter } from '@agentmux/host/note-title-file-writer'
import { createNotebookObservationServices } from '../src/main/notebook-observation-requests'
import { WorkspaceFiles } from '../src/main/workspace-files'
import { createPreloadNotebookObservation } from '../src/preload/notebook-observation'
import { createRendererNotebookObservation } from '../src/renderer/src/lib/notebook-observation-api'
import { ObjectCliProbe, objectCliEnvironment, runCompiledObjectCli } from '../../../packages/core/test/helpers/object-cli-rpc'
import type { WorkspaceRecord } from '../src/shared/contracts'

const roots: string[] = [], filesOwners: WorkspaceFiles[] = [], servers: AgentMuxControlServer[] = []
afterEach(async () => { vi.restoreAllMocks(); for (const server of servers.splice(0)) await server.stop(); for (const files of filesOwners.splice(0)) await files.dispose(); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })
const actor = { kind: 'agent' as const, id: 'original-writer' }, json = (note: NoteDocument) => serializeNoteDocument(note)
const parsed = (raw: string): NoteDocument => { const read = readNoteDocument(raw); if (read.status !== 'valid') throw Error(read.message); return read.note }
function nodes(note: NoteDocument, type: string) { const found: NonNullable<NoteDocument['content']['content']> = []; function visit(node: NoteDocument['content']) { if (node.type === type) found.push(node); node.content?.forEach(visit) } visit(note.content); return found }
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amx-wiki-'))); roots.push(root)
  const workspace: WorkspaceRecord = { id: 'notes', hostId: 'local', path: root, name: 'Notes', kind: 'folder' }
  const files = new WorkspaceFiles(() => ({ id: 'local', kind: 'local' }) as never); filesOwners.push(files)
  const store: AgentMuxNotebookStore = new AgentMuxNotebookStore(join(root, 'catalog.json'), undefined, { title: {
    inspect: id => titleWriter.inspect(id),
    write: intent => titleWriter.write(workspace, intent),
    current: (id, resource) => titleWriter.current(workspace, id, resource)
  } })
  const titleWriter = new NoteTitleFileWriter(files, store)
  const services = createNotebookObservationServices(store, { files, workspace: () => workspace })
  const writer = new NoteFileWriter(files, { state: () => store.read(), owner: services.owner }, store)
  const resource = (path: string) => ({ hostId: 'local', workspaceId: workspace.id, workspacePath: root, path })
  async function add(noteId: string, title: string, note = newNoteDocument(title, noteId, noteId + '-block')) {
    const path = noteId + '.recall.md'; await writeFile(join(root, path), json(note))
    await store.apply({ operationId: 'register-' + noteId, expectedRevision: (await store.read()).revision, change: { kind: 'register', noteId, title, resource: resource(path) } }, actor)
  }
  const target = newNoteDocument('Target body', 'target', 'target-block')
  target.content.content!.push({ type: 'heading', attrs: { blockId: 'heading-stable', level: 2 }, content: [{ type: 'text', text: 'Decision' }] })
  await add('target', 'Research', target); await add('source', 'Source', newNoteDocument('Original source', 'source', 'source-block'))
  const port = new FileReadOwner({ catalog: async () => ({ zones: [{ zoneId: 'original-zone', workspaceId: workspace.id, kind: 'directory', hostId: 'local', directoryPath: root }], bindings: [] }) as never,
    workspace: () => workspace, files: { read: writer.read.bind(writer), listFiles: files.listFiles.bind(files), write: writer.write.bind(writer) } })
  const server = new AgentMuxControlServer({ socketPath: join(root, 'control.sock'), files: port, notebookStore: store, notebookObservation: services.owner,
    coreClients: () => [{ hostId: 'local', client: { readAgentSession: async (id: string) => id === actor.id ? { agentSessionId: id } : null,
      authorizeRetainedAgentCaller: async () => ({ agentSessionId: actor.id, hostId: 'local', run: { runId: 'original-run' } }) } } as never] })
  servers.push(server); await server.start()
  const env = objectCliEnvironment(root, { AGENTMUX_RPC_ENDPOINT: 'unix:' + server.path, AGENTMUX_AGENT_SESSION_ID: actor.id, AGENTMUX_AGENT_CAPABILITY: 'original-capability' })
  const cli = async (args: string[], stdin = '') => { const result = await runCompiledObjectCli(args, env, stdin); expect(result.code, result.stderr + result.stdout).toBe(0); return JSON.parse(result.stdout).result }
  const read = () => files.read(workspace, 'source.recall.md')
  async function save(text: string) { const before = await read(); if (before.status !== 'read') throw Error('Original source must read'); return writer.write(workspace, { path: 'source.recall.md', content: json(newNoteDocument(text, 'source', 'source-block')), expectedRevision: before.document.revision }, { actor }) }
  return { root, workspace, files, store, services, writer, port, cli, env, add, target, resource, save }
}

it('canonicalizes actual CLI Files saves, reads the same inline page/block targets through inspect/graph/resolve, and preserves authors', async () => {
  const f = await fixture()
  const before = await f.cli(['file', 'read', '--zone', 'original-zone', '--path', 'source.recall.md', '--host', 'local', '--workspace', 'notes', '--workspace-path', f.root])
  const candidate = newNoteDocument('See [[Research]], [[Research #Decision]], [[Research #^target-block]] and [[Unknown page]].', 'source', 'source-block')
  const receipt = await f.cli(['file', 'write', '--zone', 'original-zone', '--path', 'source.recall.md', '--resource', JSON.stringify(before.resource), '--expected-revision', before.result.document.revision], json(candidate))
  expect(receipt.result.status).toBe('written'); const saved = parsed(receipt.result.content), links = nodes(saved, 'noteLink')
  expect(links).toHaveLength(4); expect(new Set(links.map(link => link.attrs!.referenceId)).size).toBe(4)
  expect(links.map(link => link.attrs!.target)).toEqual([{ noteId: 'target' }, { noteId: 'target', blockId: 'heading-stable' }, { noteId: 'target', blockId: 'target-block' }, null])
  expect(receipt.result.noteProvenance.blocks['source-block'].lastEdited.actor).toEqual(actor)
  const inspected = await f.cli(['notebook', 'inspect', '--note', 'source', '--content'])
  expect(inspected.content.content).toBe(receipt.result.content); expect(inspected.content.revision).toBe(receipt.result.revision)
  const graph: NotebookGraph = await f.cli(['notebook', 'graph', '--note', 'target'])
  expect(graph.references).toHaveLength(4); expect(graph.completeness).toBe('partial')
  expect(graph.references[0]).toMatchObject({ source: { noteId: 'source', blockId: 'source-block' }, occurrence: { kind: 'stored', referenceId: links[0]!.attrs!.referenceId }, mode: 'link', target: { kind: 'page', noteId: 'target' }, resolution: 'resolved' })
  expect(graph.references[1]!.target).toEqual({ kind: 'block', noteId: 'target', blockId: 'heading-stable' }); expect(graph.references[3]!.target).toEqual({ kind: 'unbound', text: 'Unknown page' })
  expect(await f.cli(['notebook', 'resolve', '--link', '[[Research #Decision]]'])).toMatchObject({ result: { status: 'resolved', target: { noteId: 'target', blockId: 'heading-stable' } } })
})

it('discovers the full wiki link reference through offline notebook CLI help', async () => {
  const root = await mkdtemp(join(tmpdir(), 'amx-wiki-help-'))
  roots.push(root)
  const env = objectCliEnvironment(root)
  const skill = await runCompiledObjectCli(['notebook', '--skill'], env)
  expect(skill.code, skill.stderr).toBe(0)
  expect(skill.stdout).toContain('amux notebook --help')
  const brief = await runCompiledObjectCli(['notebook', '--help'], env)
  expect(brief.code, brief.stderr).toBe(0)
  expect(brief.stdout).toContain('amux --help --full notebook')
  const help = await runCompiledObjectCli(['--help', '--full', 'notebook'], env)
  expect(help.code, help.stderr).toBe(0)
  for (const example of ['note:targetNote#targetBlock', 'notebook resolve', 'saved unbound occurrence', 'canonical content']) {
    expect(help.stdout).toContain(example)
  }
})

it('uses no body IO for page search or ambiguous names, never equates a truncated result to uniqueness, and confirms one chosen original', async () => {
  const f = await fixture(); await f.add('other', 'Research'); const read = vi.spyOn(f.files, 'read')
  const search = await f.cli(['notebook', 'resolve', '--query', 'research', '--limit', '1'])
  expect(search).toMatchObject({ mode: 'search', total: 2, truncated: true }); expect(search.candidates).toHaveLength(1); expect(read).not.toHaveBeenCalled()
  const ambiguous = await f.cli(['notebook', 'resolve', '--link', '[[Research]]']); expect(ambiguous.result.status).toBe('ambiguous'); expect(read).not.toHaveBeenCalled()
  const selected = await f.cli(['notebook', 'resolve', '--link', '[[Research]]', '--note', 'target']); expect(selected.result.target).toEqual({ noteId: 'target' }); expect(read).toHaveBeenCalledTimes(1)
  expect((await f.save('[[Research]]')).status).toBe('written'); expect(nodes(parsed(await readFile(join(f.root, 'source.recall.md'), 'utf8')), 'noteLink')[0]!.attrs!.target).toBeNull()
})

it('reuses each original candidate once per save batch, including page, heading and exact block links', async () => {
  const f = await fixture(), read = vi.spyOn(f.files, 'read')
  const receipt = await f.save('[[Research]] [[Research #Decision]] [[Research #target-block]] [[Research]]')
  expect(receipt.status).toBe('written'); expect(read.mock.calls.filter(([, path]) => path === 'target.recall.md')).toHaveLength(1)
  const links = nodes(parsed(await readFile(join(f.root, 'source.recall.md'), 'utf8')), 'noteLink'); expect(links).toHaveLength(4); expect(links.every(link => link.attrs!.target)).toBe(true)
})

it('uses the current Markdown title before persisting a new binding from a stale catalog name', async () => {
  const f = await fixture()
  await writeFile(join(f.root, 'target.recall.md'), json({ ...f.target, title: 'Renamed externally' }))
  const state = await f.store.read()
  const observed = await f.services.owner.resolve(state, { mode: 'resolve', text: 'Research' })
  expect(observed).toMatchObject({ result: { status: 'unknown', stage: 'original' } })
  expect((await f.save('[[Research]]')).status).toBe('written')
  const source = parsed(await readFile(join(f.root, 'source.recall.md'), 'utf8'))
  expect(nodes(source, 'noteLink')[0]?.attrs?.target).toBeNull()
  expect(await f.services.owner.resolve(state, { mode: 'resolve', text: 'Research', select: { noteId: 'target' } })).toMatchObject({ result: { status: 'resolved', target: { noteId: 'target' } } })
})

it('keeps stable bound IDs through title and heading changes instead of retargeting an old label to a new page', async () => {
  const f = await fixture(); await f.save('[[Research #Decision]]')
  const source = await f.files.read(f.workspace, 'source.recall.md'); if (source.status !== 'read') throw Error('Missing original source')
  const original = nodes(parsed(source.document.content), 'noteLink')[0]!
  await f.store.apply({ expectedRevision: (await f.store.read()).revision, operationId: 'rename', change: { kind: 'rename-page', noteId: 'target', title: 'Renamed research' } }, actor)
  const targetPath = join(f.root, 'target.recall.md')
  const renamed = parsed(await readFile(targetPath, 'utf8'))
  expect(renamed.title).toBe('Renamed research')
  renamed.content.content![1]!.content![0]!.text = 'Renamed decision'
  await writeFile(targetPath, json(renamed))
  await f.add('new-page', 'Research')
  const receipt = await f.writer.write(f.workspace, { path: 'source.recall.md', content: source.document.content, expectedRevision: source.document.revision }, { actor })
  expect(receipt.status).toBe('written'); expect(nodes(parsed(await readFile(join(f.root, 'source.recall.md'), 'utf8')), 'noteLink')[0]).toEqual(original)
  const graph = await f.services.owner.graph(await f.store.read(), { noteId: 'target' }); expect(graph.references[0]).toMatchObject({ target: { kind: 'block', noteId: 'target', blockId: 'heading-stable' }, resolution: 'resolved' })
  renamed.content.content!.pop()
  await writeFile(targetPath, json(renamed))
  expect((await f.services.owner.graph(await f.store.read(), {})).references[0]!.resolution).toBe('missing')
})

it('releases the old exact ID when source wiki text changes and saves the new relation through the original CLI writer', async () => {
  const f = await fixture(); await f.add('second', 'Second')
  await f.save('[[Research]] and [[Source #^source-block]]')
  const before = await f.cli(['file', 'read', '--zone', 'original-zone', '--path', 'source.recall.md', '--host', 'local', '--workspace', 'notes', '--workspace-path', f.root])
  const source = before.result.document.content as string
  expect(source).toContain('[[Research]]<!--amux-ref:'); expect(source).toContain(';query=Research;target=note:target-->')
  const original = nodes(parsed(source), 'noteLink'), edited = source.replace('[[Research]]', '[[Second]]')
  const changed = nodes(parsed(edited), 'noteLink')
  expect(changed[0]!.attrs!.target).toBeNull(); expect(changed[0]!.attrs!.referenceId).toBe(original[0]!.attrs!.referenceId)
  expect(changed[1]!.attrs!.target).toEqual({ noteId: 'source', blockId: 'source-block' })
  const receipt = await f.cli(['file', 'write', '--zone', 'original-zone', '--path', 'source.recall.md', '--resource', JSON.stringify(before.resource), '--expected-revision', before.result.document.revision], edited)
  expect(receipt.result.status).toBe('written')
  expect(nodes(parsed(receipt.result.content), 'noteLink').map(node => node.attrs!.target)).toEqual([{ noteId: 'second' }, { noteId: 'source', blockId: 'source-block' }])
  const graph: NotebookGraph = await f.cli(['notebook', 'graph', '--note', 'source'])
  expect(graph.references.map(reference => reference.target)).toEqual([{ kind: 'page', noteId: 'second' }, { kind: 'block', noteId: 'source', blockId: 'source-block' }])
  expect(graph.references.map(reference => reference.occurrence.kind === 'stored' && reference.occurrence.referenceId)).toEqual(original.map(node => node.attrs!.referenceId))
})

it('reads original bound Markdown without losing its identity and writes only readable wiki syntax', () => {
  const source = '---\nschema: agentmux.note.md.v1\nnote-id: original\n---\n\nBefore [Former title](note:kept%2Dnote#kept%2Dblock)<!--amux-ref:kept%2Doccurrence--> after ^kept%2Dparagraph\n'
  const read = parsed(source), link = nodes(read, 'noteLink')[0]!
  expect(link).toMatchObject({ attrs: { referenceId: 'kept-occurrence', text: 'Former title', target: { noteId: 'kept-note', blockId: 'kept-block' } }, content: [{ type: 'text', text: '[[Former title]]' }] })
  const canonical = json(read)
  expect(canonical).toContain('[[Former title]]<!--amux-ref:kept%2Doccurrence;query=Former%20title;target=note:kept%2Dnote#kept%2Dblock-->')
  expect(canonical).not.toContain('[Former title](note:')
  expect(nodes(parsed(canonical), 'noteLink')[0]).toEqual(link)
})

it('preserves a cross-mark token starting format through the actual writer without inheriting its unrelated bold prefix', async () => {
  const f = await fixture(), source = await f.files.read(f.workspace, 'source.recall.md'); if (source.status !== 'read') throw Error('Original source unavailable')
  const note = newNoteDocument('', 'source', 'source-block')
  note.content.content![0]!.content = [{ type: 'text', text: 'Bold prefix ', marks: [{ type: 'bold' }] }, { type: 'text', text: '[[Re' },
    { type: 'text', text: 'search]] italic tail', marks: [{ type: 'italic' }] }, { type: 'text', text: ' [[Research]]', marks: [{ type: 'bold' }] }]
  const written = await f.writer.write(f.workspace, { path: 'source.recall.md', content: json(note), expectedRevision: source.document.revision }, { actor })
  expect(written.status).toBe('written')
  const saved = parsed(await readFile(join(f.root, 'source.recall.md'), 'utf8')), links = nodes(saved, 'noteLink')
  expect(links).toHaveLength(2); expect(links[0]!.marks).toBeUndefined(); expect(links[1]!.marks).toEqual([{ type: 'bold' }])
  expect(saved.content.content![0]!.content![0]).toMatchObject({ text: 'Bold prefix ', marks: [{ type: 'bold' }] })
  expect(saved.content.content![0]!.content!.some(node => node.text === ' italic tail' && node.marks?.[0]?.type === 'italic')).toBe(true)
})

it('preserves missing or unavailable target queries as savable unbound occurrences, never using a mismatched body', async () => {
  const f = await fixture()
  await writeFile(join(f.root, 'target.recall.md'), json(newNoteDocument('Other identity', 'wrong-note', 'wrong-block')))
  expect((await f.save('[[Research]]')).status).toBe('written')
  let graph = await f.services.owner.graph(await f.store.read(), {}); expect(graph.references[0]!.target).toEqual({ kind: 'unbound', text: 'Research' }); expect(graph.observations[0]!.status).toBe('identity-mismatch')
  await rm(join(f.root, 'target.recall.md')); expect((await f.save('[[Research #Decision]]')).status).toBe('written')
  graph = await f.services.owner.graph(await f.store.read(), { noteId: 'target' }); expect(graph.references[0]!.resolution).toBe('missing'); expect(graph.completeness).toBe('partial')
  expect((await f.services.owner.resolve(await f.store.read(), { mode: 'resolve', text: 'Research', maxBytes: 1 })).mode).toBe('resolve')
  expect(parsed(await readFile(join(f.root, 'source.recall.md'), 'utf8')).noteId).toBe('source')
})

it('indexes old raw tokens only as revision-bound text evidence with the exact nearest block, preserving code, escapes and original bytes', async () => {
  const f = await fixture(), note = newNoteDocument('x [[Research]]', 'source', 'inner-block')
  note.content.content = [{ type: 'blockquote', attrs: { blockId: 'outer-block' }, content: note.content.content! },
    { type: 'codeBlock', attrs: { blockId: 'code' }, content: [{ type: 'text', text: '[[Research]]' }] },
    { type: 'paragraph', attrs: { blockId: 'literals' }, content: [{ type: 'text', text: '[[Research]]', marks: [{ type: 'code' }] }, { type: 'text', text: ' \\[[Research]]' }] }]
  const raw = json(note); await writeFile(join(f.root, 'source.recall.md'), raw)
  const graph = await f.services.owner.graph(await f.store.read(), { noteId: 'target' }), source = graph.observations.find(o => o.noteId === 'source')!
  expect(graph.references).toHaveLength(1); expect(graph.references[0]).toMatchObject({ source: { noteId: 'source', blockId: 'inner-block' }, target: { kind: 'page', noteId: 'target' }, query: 'Research', occurrence: { kind: 'text', revision: source.revision, from: 2, to: 14 }, resolution: 'resolved' })
  expect(graph.references[0]!.occurrence).not.toHaveProperty('referenceId'); expect(await readFile(join(f.root, 'source.recall.md'), 'utf8')).toBe(raw)
  expect(await f.services.owner.graph(await f.store.read(), { noteId: 'target' })).toEqual(graph)
  const bad = structuredClone(graph); (bad.references[0]!.occurrence as { revision: string }).revision = 'another-revision'; expect(() => parseNotebookGraph(bad, { noteId: 'target' })).toThrow(expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' }))
  let allocated = 0; const prepared = prepareNoteWikiLinks(note, () => 'persistent-' + ++allocated)
  expect(allocated).toBe(1); expect(nodes(prepared.note, 'noteLink')).toHaveLength(1); expect(JSON.stringify(prepared.note)).toContain('[[Research]]')
  const knowledge = noteKnowledge([{ location: { workspaceId: 'notes', path: 'source.recall.md' }, document: { path: 'source.recall.md', revision: 'raw-rev', content: raw } }])
  expect(knowledge.references[0]!.blockId).toBe('inner-block')
})

it('treats duplicate headings and heading-versus-ID collisions as ambiguous, and rejects a forged different-heading RPC receipt', async () => {
  const f = await fixture(); f.target.content.content!.push({ type: 'heading', attrs: { blockId: 'second-heading' }, content: [{ type: 'text', text: 'Decision' }] }); await writeFile(join(f.root, 'target.recall.md'), json(f.target))
  const params: NotebookResolveParams = { mode: 'resolve', text: 'Research #Decision' }, ambiguous = await f.services.owner.resolve(await f.store.read(), params)
  expect(ambiguous).toMatchObject({ result: { status: 'ambiguous', stage: 'fragment' } })
  if (ambiguous.mode !== 'resolve') throw Error('Expected original query result')
  const hiddenDuplicate = { ...ambiguous, blocks: ambiguous.blocks.filter(block => block.blockId !== 'second-heading'), result: { status: 'resolved', target: { noteId: 'target', blockId: 'heading-stable' } } }
  expect(() => parseNotebookResolveResult(hiddenDuplicate, params)).toThrow(expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' }))
  const hiding = new ObjectCliProbe(() => hiddenDuplicate); await hiding.start()
  try { const result = await runCompiledObjectCli(['notebook', 'resolve', '--link', '[[Research #Decision]]'], hiding.environment({ AGENTMUX_RPC_ENDPOINT: 'unix:' + hiding.socketPath })); expect(result.code).not.toBe(0); expect(result.stdout + result.stderr).toContain('CONTROL_PROTOCOL_ERROR') } finally { await hiding.stop() }
  expect(await f.services.owner.resolve(await f.store.read(), { ...params, select: { noteId: 'target', blockId: 'second-heading' } })).toMatchObject({ result: { target: { noteId: 'target', blockId: 'second-heading' } } })
  f.target.content.content!.pop(); await writeFile(join(f.root, 'target.recall.md'), json(f.target))
  const good = await f.services.owner.resolve(await f.store.read(), params); if (good.mode !== 'resolve' || good.result.status !== 'resolved') throw Error('Original heading not resolved')
  const bad = { ...good, result: { status: 'resolved', target: { noteId: 'target', blockId: 'target-block' } } }
  expect(() => parseNotebookResolveResult(bad, params)).toThrow(expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' }))
  const probe = new ObjectCliProbe(() => bad); await probe.start()
  try { const result = await runCompiledObjectCli(['notebook', 'resolve', '--link', '[[Research #Decision]]'], probe.environment({ AGENTMUX_RPC_ENDPOINT: 'unix:' + probe.socketPath })); expect(result.code).not.toBe(0); expect(result.stdout + result.stderr).toContain('CONTROL_PROTOCOL_ERROR') } finally { await probe.stop() }
  const collision = newNoteDocument('ID collision', 'target', 'Decision'); collision.content.content!.push(f.target.content.content![1]!); await writeFile(join(f.root, 'target.recall.md'), json(collision))
  expect(await f.services.owner.resolve(await f.store.read(), params)).toMatchObject({ result: { status: 'ambiguous' } })
  expect(scanNoteWikiLinks('[[Research #^Decision]]')[0]!.query.fragment!.kind).toBe('block')
})

it('uses the actual Renderer/preload/Main resolver transport and cancels only its exact pending original reader', async () => {
  const f = await fixture(); let entered!: (signal: AbortSignal) => void; const reading = new Promise<AbortSignal>(accept => { entered = accept })
  const services = createNotebookObservationServices(f.store, { workspace: () => f.workspace, files: { read: async (workspace, path, options) => {
    const signal = options?.signal
    if (signal) { entered(signal); await new Promise<void>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })) }
    return f.files.read(workspace, path, options)
  } } })
  class Sender extends EventEmitter { isDestroyed() { return false } }
  const sender = new Sender(), calls: string[] = []
  const api = createRendererNotebookObservation(createPreloadNotebookObservation(async (channel, input) => {
    calls.push(channel)
    if (channel === 'notebook:resolve') return services.requests.resolve(sender, structuredClone(input))
    if (channel === 'notebook:cancelObservation') return services.requests.cancel(sender, input)
    throw Error('Unexpected transport')
  }))
  const controller = new AbortController(), reason = new Error('Picker hidden'), pending = api.resolve({ mode: 'resolve', text: 'Research' }, { signal: controller.signal }); void pending.catch(() => {})
  const original = await reading
  try {
    services.requests.cancel(new Sender(), 'same-looking-request'); expect(original.aborted).toBe(false)
    controller.abort(reason); expect(original.aborted).toBe(true); await expect(pending).rejects.toBe(reason)
    expect(calls).toEqual(['notebook:resolve', 'notebook:cancelObservation']); expect(sender.listenerCount('destroyed')).toBe(0)
    expect(await readFile(join(f.root, 'target.recall.md'), 'utf8')).toBe(json(f.target))
  } finally { services.requests.dispose(); await pending.catch(() => {}) }
})

it('resolves the complete visible heading and block excerpt including inline atom text through the original owner and CLI', async () => {
  const f = await fixture()
  f.target.content.content!.push({ type: 'heading', attrs: { blockId: 'linked-heading', level: 2 }, content: [
    { type: 'text', text: 'Before ' }, noteInlineLinkContent({ referenceId: 'heading-label-link', text: 'Source', target: { noteId: 'source' } }), { type: 'text', text: ' after' }
  ] })
  await writeFile(join(f.root, 'target.recall.md'), json(f.target))
  const result = await f.cli(['notebook', 'resolve', '--link', '[[Research #Before \\[\\[Source\\]\\] after]]'])
  expect(result.result).toEqual({ status: 'resolved', target: { noteId: 'target', blockId: 'linked-heading' } })
  expect(result.blocks.find((block: { blockId: string }) => block.blockId === 'linked-heading').text).toBe('Before [[Source]] after')
})
