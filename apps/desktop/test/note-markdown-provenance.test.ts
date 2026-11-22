// @vitest-environment node
import { fixtureEpoch as _newTailFixtureEpoch } from "../../../test/fixture-values.mjs"
import { afterEach, expect, it, vi } from 'vitest'
import { chmod, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WorkspaceFiles } from '../src/main/workspace-files'
import { NoteFileWriter } from '@agentmux/host/note-file-writer'
import { FileReadOwner } from '@agentmux/host/file-read-owner'
import { NotebookObservationOwner } from '@agentmux/host/notebook-observation-owner'
import { AgentMuxNotebookStore } from '../../../packages/core/src/notebook-store'
import { AgentMuxRpcService } from '../../../packages/core/src/public-rpc-service'
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server'
import { objectCliEnvironment, runCompiledObjectCli } from '../../../packages/core/test/helpers/object-cli-rpc'
import { parseFileReadResult, fileUploadRevision } from '../../../packages/core/src/public-rpc-files'
import { newNoteDocument, serializeNoteDocument, readNoteDocument } from '@agentmux/client-ui/note/note-document'
import { parseNoteFile, noteKnowledge } from '@agentmux/client-ui/note/note-knowledge'
import { parseNoteContentObservation } from '../../../packages/core/src/notebook-observation'
import { reduceDocumentRead, type FileWorkbenchState } from '../src/renderer/src/lib/file-workbench-state'
import { documentKey } from '../src/renderer/src/lib/workbench-tabs'
import { parseMarkdownSource } from '../../../packages/client-ui/src/lib/markdown-source'
import type { WorkspaceRecord } from '../src/shared/contracts'

const cleanups: (() => Promise<unknown>)[] = []
const actor = { kind: 'agent' as const, id: 'trusted-original-session' }, human = { kind: 'user' as const, id: 'original-person' }
afterEach(async () => { vi.restoreAllMocks(); for (const clean of cleanups.splice(0).reverse()) await clean() })
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'note-md-metadata-'))); cleanups.push(() => rm(root, { recursive: true, force: true }))
  const workspace: WorkspaceRecord = { id: 'original-notes', hostId: 'local', kind: 'folder', name: 'Original notes', path: root }
  const files = new WorkspaceFiles(() => ({ kind: 'local', id: 'local' }) as never); cleanups.push(() => files.dispose())
  const store = new AgentMuxNotebookStore(join(root, 'notebooks.sqlite'))
  const observation = new NotebookObservationOwner({ files, workspace: () => workspace, metadata: store })
  const writer = new NoteFileWriter(files, { state: () => store.read(), owner: observation }, store)
  const path = 'original.recall.md', resource = { hostId: workspace.hostId, workspaceId: workspace.id, workspacePath: root, path }
  const note = newNoteDocument('Original finding', 'original-note', 'first-block')
  note.content.content!.push({ type: 'paragraph', attrs: { blockId: 'untouched-block' }, content: [{ type: 'text', text: 'Keep this source' }] })
  return { root, workspace, files, store, observation, writer, path, resource, note }
}
it('keeps a malformed Recall card byte-for-byte through the original writer and restores its address after repair', async () => {
  const f = await fixture()
  const raw = '---\nschema: agentmux.note.md.v1\nnote-id: original-note\n---\n\n:::card{#first-card}\n\nRead the whole paragraph.\n\n:::\n'
  const first = await f.writer.write(f.workspace, { path: f.path, content: raw, expectedRevision: null }, { actor })
  if (first.status !== 'written') throw new Error('The original card must be saved.')
  const broken = raw.replace(/:::\n$/u, '')
  const result = await f.writer.write(f.workspace, { path: f.path, content: broken, expectedRevision: first.revision }, { actor })
  expect(result).toMatchObject({ status: 'written', noteAttribution: { status: 'unconfirmed' } })
  if (result.status !== 'written') throw new Error('The malformed source must be retained.')
  expect(await readFile(join(f.root, f.path), 'utf8')).toBe(broken)
  const fixed = await f.writer.write(f.workspace, { path: f.path, content: raw, expectedRevision: result.revision }, { actor })
  expect(fixed.status).toBe('written')
  expect(readNoteDocument(await readFile(join(f.root, f.path), 'utf8'))).toMatchObject({ status: 'valid',
    note: { content: { content: [{ type: 'noteCard', attrs: { blockId: 'first-card' } }] } } })
})
it('preserves CommonMark reference links across card boundaries through the original writer', async () => {
  const f = await fixture()
  const raw = '---\nschema: agentmux.note.md.v1\nnote-id: original-note\n---\n\n[Read outside][inside]\n\n' +
    ':::card{#first-card}\n\nRead [the article][article], [article][] and [article].\n\n![Figure][image]\n\n' +
    '```md\n[example][article]\n:::\n```\n\n[inside]: https://example.org/inside\n\n:::\n\n' +
    '[article]: https://example.org/article "Original title"\n[image]: https://example.org/figure\n\nOutside the card. ^outside\n'
  const result = await f.writer.write(f.workspace, { path: f.path, content: raw, expectedRevision: null }, { actor })
  expect(result.status).toBe('written')
  const body = await readFile(join(f.root, f.path), 'utf8')
  const read = readNoteDocument(body)
  expect(read).toMatchObject({ status: 'valid', note: { content: { content: expect.arrayContaining([
    expect.objectContaining({ type: 'noteCard', attrs: { blockId: 'first-card' } }),
    expect.objectContaining({ type: 'paragraph', attrs: { blockId: 'outside' } })
  ]) } } })
  const links: string[] = [], code: string[] = []
  function visit(node: { type: string; children?: readonly unknown[]; url?: string; value?: string }) {
    if ((node.type === 'link' || node.type === 'image') && node.url) links.push(node.url)
    if (node.type === 'code' && node.value) code.push(node.value)
    node.children?.forEach(child => visit(child as Parameters<typeof visit>[0]))
  }
  visit(parseMarkdownSource(body))
  expect(links).toEqual(['https://example.org/inside', ...Array(3).fill('https://example.org/article'), 'https://example.org/figure'])
  expect(code).toEqual(['[example][article]\n:::'])
  expect(body).toContain('"Original title"')
})

it('preserves CommonMark reference definitions beside local Source and keeps their original block anchors', () => {
  const raw = '---\nschema: agentmux.note.md.v1\nnote-id: original-note\n---\n\nFirst paragraph. ^existing\n\n' +
    '[shared]: /original\n\n^definition\n\n<span class="custom">[read][shared]</span> and [open][shared].\n\n' +
    '[shared]: /duplicate\n[unused]: /other\n'
  const observed = readNoteDocument(raw)
  if (observed.status !== 'valid') throw new Error(observed.message)
  expect(observed.note.content.content?.slice(0, 2)).toMatchObject([
    { type: 'paragraph', attrs: { blockId: 'existing' } },
    { type: 'noteRawBlock', attrs: { format: 'definition', blockId: 'definition' } }
  ])
  const saved = serializeNoteDocument(observed.note)
  expect(saved).toContain('[shared]: /original\n\n^definition')
  expect(saved).toContain('[read][shared]')
  expect(saved).toContain('[shared]: /duplicate')
  expect(saved).toContain('[unused]: /other')
})
it('persists trusted authors outside Markdown, preserves creation and untouched blocks after a real edit', async () => {
  const f = await fixture()
  const first = await f.writer.write(f.workspace, { path: f.path, content: serializeNoteDocument(f.note), expectedRevision: null }, { actor })
  expect(first).toMatchObject({ status: 'written', noteAttribution: { status: 'recorded' } }); if (first.status !== 'written') throw Error('Original create failed')
  const disk = await readFile(join(f.root, f.path), 'utf8')
  expect(disk).toContain('Original finding'); expect(disk).not.toContain(actor.id)
  const original = await f.writer.read(f.workspace, f.path); if (original.status !== 'read') throw Error('Original read failed')
  const parsed = parseNoteFile(original.document); if (parsed.status !== 'valid') throw Error(parsed.message)
  expect(parsed.note.content.content![0]!.attrs!.provenance).toMatchObject({ created: { actor }, lastEdited: { actor } })
  const candidate = structuredClone(parsed.note)
  candidate.content.content![0]!.content![0]!.text = 'Corrected original finding'
  candidate.content.content![1]!.attrs!.provenance = { created: { actor: { ...actor, id: 'forged' }, at: _newTailFixtureEpoch(0, 0, 1) }, lastEdited: null }
  const edit = await f.writer.write(f.workspace, { path: f.path, content: serializeNoteDocument(candidate), expectedRevision: first.revision }, { actor: human })
  expect(edit).toMatchObject({ status: 'written', noteAttribution: { status: 'recorded' } })
  const current = await f.writer.read(f.workspace, f.path); if (current.status !== 'read') throw Error('Original read failed')
  expect(current.document.noteProvenance?.blocks['first-block']).toMatchObject({ created: { actor }, lastEdited: { actor: human } })
  expect(current.document.noteProvenance?.blocks['untouched-block']).toEqual(original.document.noteProvenance?.blocks['untouched-block'])
  expect(current.document.content).not.toContain('forged')
  expect(await f.writer.write(f.workspace, { path: f.path, content: disk, expectedRevision: first.revision }, { actor })).toMatchObject({ status: 'conflict' })
})
it('external plain-text edits keep the known creator and do not claim an old Agent edited the new revision', async () => {
  const f = await fixture()
  await f.writer.write(f.workspace, { path: f.path, content: serializeNoteDocument(f.note), expectedRevision: null }, { actor })
  const changed = structuredClone(f.note); changed.content.content![0]!.content![0]!.text = 'External plain-text finding'
  await writeFile(join(f.root, f.path), serializeNoteDocument(changed))
  const read = await f.writer.read(f.workspace, f.path); if (read.status !== 'read') throw Error('Original read failed')
  expect(read.document.noteProvenance).toMatchObject({ status: 'unconfirmed', revision: read.document.revision, blocks: { 'first-block': { created: { actor }, lastEdited: null } } })
  const parsed = parseNoteFile(read.document); if (parsed.status !== 'valid') throw Error(parsed.message)
  expect(parsed.note.content.content![0]!.attrs!.provenance.lastEdited).toBeNull()
  const wrong = parseNoteFile({ ...read.document, noteProvenance: { ...read.document.noteProvenance!, resource: { ...f.resource, path: 'another.recall.md' } } })
  expect(wrong.status === 'valid' && wrong.note.content.content![0]!.attrs?.provenance).toBeFalsy()
})
it('returns written body and an honest recoverable attribution after SQLite recording fails', async () => {
  const f = await fixture()
  // Deny the actual SQLite write, including the history journal's attribution port.
  // Failing just the old provenance method leaves the new durable history port healthy.
  await f.store.apply({ expectedRevision: 0, operationId: 'initialize-metadata', change: { kind: 'register', noteId: f.note.noteId, title: 'Original', resource: f.resource } }, human)
  await chmod(f.store.path, 0o400)
  cleanups.push(() => chmod(f.store.path, 0o600))
  const result = await f.writer.write(f.workspace, { path: f.path, content: serializeNoteDocument(f.note), expectedRevision: null }, { actor })
  expect(result).toMatchObject({ status: 'written', noteAttribution: { status: 'unconfirmed' }, noteProvenance: { status: 'unconfirmed' } })
  if (result.status !== 'written') throw Error('The saved body must remain available')
  const bytes = await readFile(join(f.root, f.path), 'utf8')
  expect(fileUploadRevision(new TextEncoder().encode(bytes))).toBe(result.revision)
  expect(readNoteDocument(bytes).status).toBe('valid')
  const read = await f.writer.read(f.workspace, f.path)
  expect(read.status).toBe('read'); if (read.status !== 'read') throw Error('Readable saved body was taken away')
  expect(read.document.noteProvenance?.status).toBe('unconfirmed')
})
it('uses the original public File service and Notebook content for exact revision-bound metadata', async () => {
  const f = await fixture()
  const port = new FileReadOwner({ files: { read: f.writer.read.bind(f.writer), write: f.writer.write.bind(f.writer), listFiles: f.files.listFiles.bind(f.files) }, workspace: () => f.workspace,
    catalog: async () => ({ zones: [{ zoneId: 'original-zone', workspaceId: f.workspace.id, kind: 'directory', hostId: 'local', directoryPath: f.root }], bindings: [] }) as never })
  const service = new AgentMuxRpcService({ files: port, notebookStore: f.store, notebookObservation: f.observation,
    coreClients: () => [{ hostId: 'local', client: { authorizeRetainedAgentCaller: async () => ({ agentSessionId: actor.id, hostId: 'local', run: { runId: 'fixture-authenticated-run' } }) } } as never] })
  const params = { zoneId: 'original-zone', path: f.path, expectedResource: { hostId: 'local', workspaceId: f.workspace.id, workspacePath: f.root } }
  const absent = await service.call('file.read', params)
  await service.call('file.create', { ...params, expectedResource: absent.resource!, expectedRevision: null, content: serializeNoteDocument(f.note) }, { caller: { agentSessionId: actor.id, capability: 'fixture-original-authority' } })
  const read = await service.call('file.read', params); if (read.result.status !== 'read') throw Error('Original public read failed')
  expect(read.result.document.noteProvenance).toMatchObject({ status: 'recorded', blocks: { 'first-block': { created: { actor } } } })
  const tampered = structuredClone(read); if (tampered.result.status !== 'read') throw Error('Original read missing')
  tampered.result.document.noteProvenance!.revision = 'sha256:' + 'a'.repeat(64)
  expect(() => parseFileReadResult(tampered, params)).toThrow(/another original body/)
  const changedBody = structuredClone(read); if (changedBody.result.status !== 'read') throw Error('Original read missing')
  changedBody.result.document.content = changedBody.result.document.content.replace('Original finding', 'Changed body bytes')
  expect(() => parseFileReadResult(changedBody, params)).toThrow(/another original body/)
  await f.store.apply({ operationId: 'register-original', expectedRevision: (await f.store.read()).revision, change: { kind: 'register', noteId: f.note.noteId, title: 'Original', resource: f.resource } }, actor)
  const inspected = await service.call('notebook.inspect', { noteId: f.note.noteId, content: true })
  expect(inspected.content).toMatchObject({ status: 'read', noteProvenance: { status: 'recorded', revision: read.result.document.revision } })
  if (inspected.content?.status !== 'read') throw Error('Original content missing')
  expect(() => parseNoteContentObservation({ ...inspected.content, content: inspected.content.content.replace('Original finding', 'Changed body bytes') })).toThrow(/another original body/)
  const d = read.result.document, location = { workspaceId: f.workspace.id, path: f.path }
  expect(noteKnowledge([{ location, document: d }]).sources[0]!.blocks.get('first-block')!.content.attrs!.provenance.created.actor).toEqual(actor)
  const wrongWorkspace = noteKnowledge([{ location: { ...location, workspaceId: 'different-original-workspace' }, document: d }])
  expect(wrongWorkspace.sources[0]!.blocks.get('first-block')!.content.attrs?.provenance).toBeNull()
  const key = documentKey(f.workspace.id, f.path)
  const prior = { documents: { [key]: { ...d, noteProvenance: { ...d.noteProvenance!, status: 'unconfirmed', reason: 'Metadata confirmation unavailable' }, noteWriteAttribution: { status: 'unconfirmed', reason: 'Metadata confirmation unavailable' } } },
    documentObservationGenerations: {}, documentGenerations: { [key]: 7 }, documentIssues: {}, dirtyDocuments: { [key]: false } } as unknown as FileWorkbenchState
  const refreshed = reduceDocumentRead(prior, f.workspace.id, f.path, read.result)
  expect(refreshed.documents[key]).toMatchObject({ content: d.content, noteProvenance: { status: 'recorded' }, noteWriteAttribution: { status: 'recorded' } })
  expect(refreshed.documentGenerations[key]).toBe(7)
  const dirty = { ...prior, documents: { [key]: { ...prior.documents[key]!, content: d.content + '\nLater unsaved input' } }, dirtyDocuments: { [key]: true } }
  const kept = reduceDocumentRead(dirty, f.workspace.id, f.path, read.result)
  expect(kept.documents[key]!.content).toBe(dirty.documents[key]!.content); expect(kept.dirtyDocuments[key]).toBe(true)
  const metadataReads = vi.spyOn(f.store, 'readProvenance')
  const graph = await service.call('notebook.graph', { noteId: f.note.noteId })
  expect(graph.observations).toHaveLength(1); expect(metadataReads).not.toHaveBeenCalled()
  expect(graph.observations[0]).not.toHaveProperty('noteProvenance')
})
it('the actual executable CLI edits Markdown and observes the same saved authors, graph and exact target', async () => {
  const f = await fixture()
  const target = newNoteDocument('Original target finding', 'target-note', 'target-block')
  const targetPath = 'target.recall.md', targetResource = { ...f.resource, path: targetPath }
  await f.writer.write(f.workspace, { path: targetPath, content: serializeNoteDocument(target), expectedRevision: null }, { actor })
  await f.writer.write(f.workspace, { path: f.path, content: serializeNoteDocument(f.note), expectedRevision: null }, { actor })
  for (const [noteId, title, resource] of [[target.noteId, 'Target', targetResource], [f.note.noteId, 'Original', f.resource]] as const) {
    await f.store.apply({ operationId: 'register-' + noteId, expectedRevision: (await f.store.read()).revision, change: { kind: 'register', noteId, title, resource } }, actor)
  }
  const port = new FileReadOwner({ files: { read: f.writer.read.bind(f.writer), write: f.writer.write.bind(f.writer), listFiles: f.files.listFiles.bind(f.files) }, workspace: () => f.workspace,
    catalog: async () => ({ zones: [{ zoneId: 'original-zone', workspaceId: f.workspace.id, kind: 'directory', hostId: 'local', directoryPath: f.root }], bindings: [] }) as never })
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'control.sock'), files: port, notebookStore: f.store, notebookObservation: f.observation,
    coreClients: () => [{ hostId: 'local', client: { readAgentSession: async (id: string) => id === actor.id ? { agentSessionId: id } : null,
      authorizeRetainedAgentCaller: async () => ({ agentSessionId: actor.id, hostId: 'local', run: { runId: 'fixture-authenticated-run' } }) } } as never] })
  await server.start(); cleanups.push(() => server.stop())
  const cli = (args: string[], input = '') => runCompiledObjectCli(['--endpoint', 'unix:' + server.path, ...args], objectCliEnvironment(f.root, { AGENTMUX_AGENT_SESSION_ID: actor.id, AGENTMUX_AGENT_CAPABILITY: 'fixture-original-authority' }), input)
  const read = await cli(['file', 'read', '--zone', 'original-zone', '--path', f.path, '--host', 'local', '--workspace', f.workspace.id, '--workspace-path', f.root])
  expect(read.code).toBe(0)
  const original = JSON.parse(read.stdout).result
  const parsed = readNoteDocument(original.result.document.content); if (parsed.status !== 'valid') throw Error(parsed.message)
  parsed.note.content.content![0]!.content!.push({ type: 'text', text: ' CLI edit [[Target #^target-block]]' })
  const saved = await cli(['file', 'write', '--zone', 'original-zone', '--path', f.path, '--resource', JSON.stringify(original.resource), '--expected-revision', original.result.document.revision], serializeNoteDocument(parsed.note))
  expect(saved.code).toBe(0)
  const receipt = JSON.parse(saved.stdout).result.result
  expect(receipt).toMatchObject({ status: 'written', noteAttribution: { status: 'recorded' }, noteProvenance: { status: 'recorded' } })
  const inspected = await cli(['notebook', 'inspect', '--note', f.note.noteId, '--content'])
  expect(inspected.code).toBe(0)
  const body = JSON.parse(inspected.stdout).result.content
  expect(body).toMatchObject({ status: 'read', revision: receipt.revision, noteProvenance: { blocks: { 'first-block': { created: { actor }, lastEdited: { actor } } } } })
  expect(body.content).toContain('CLI edit'); expect(body.content).not.toContain(actor.id)
  const graph = await cli(['notebook', 'graph', '--note', f.note.noteId])
  expect(graph.code).toBe(0)
  expect(JSON.parse(graph.stdout).result.references).toContainEqual(expect.objectContaining({ source: { noteId: f.note.noteId, blockId: 'first-block' }, target: { kind: 'block', noteId: target.noteId, blockId: 'target-block' }, resolution: 'resolved' }))
  const resolved = await cli(['notebook', 'resolve', '--link', '[[Target #^target-block]]'])
  expect(resolved.code).toBe(0)
  expect(JSON.parse(resolved.stdout).result.result).toEqual({ status: 'resolved', target: { noteId: target.noteId, blockId: 'target-block' } })

  const card = [
    ':::card{#source-card}', '', '### On demand', '', 'See [[Target #^target-block]].', '',
    '- Original list', '  - Nested evidence', '', '> Quoted evidence.', '',
    'Independent finding. ^independent', '', ':::'
  ].join('\n')
  const cardSave = await cli(['file', 'write', '--zone', 'original-zone', '--path', f.path, '--resource', JSON.stringify(original.resource),
    '--expected-revision', receipt.revision], body.content + '\n' + card + '\n')
  expect(cardSave.code).toBe(0)
  expect(JSON.parse(cardSave.stdout).result.result.status).toBe('written')
  const cardRead = await cli(['notebook', 'inspect', '--note', f.note.noteId, '--content'])
  const cardBody = JSON.parse(cardRead.stdout).result.content
  expect(cardBody.blockIds).toEqual(['first-block', 'untouched-block', 'source-card', 'independent'])
  expect(cardBody.unanchoredBlockCount).toBe(0)
  expect(cardBody.content).toContain('- Original list\n  - Nested evidence')
  expect(cardBody.content).toContain('> Quoted evidence.')
  const cardGraph = JSON.parse((await cli(['notebook', 'graph', '--note', target.noteId])).stdout).result
  expect(cardGraph.completeness).toBe('complete')
  expect(cardGraph.references).toContainEqual(expect.objectContaining({ source: { noteId: f.note.noteId, blockId: 'source-card' },
    target: { kind: 'block', noteId: target.noteId, blockId: 'target-block' }, resolution: 'resolved' }))
  const nested = JSON.parse((await cli(['notebook', 'scan', '--workspace', f.workspace.id, '--path', '.', '--query', 'Nested evidence'])).stdout).result
  expect(nested.search.hits).toEqual([expect.objectContaining({ noteId: f.note.noteId, blockId: 'source-card' })])
  const anchored = JSON.parse((await cli(['notebook', 'resolve', '--link', '[[Original #^independent]]'])).stdout).result
  expect(anchored.result).toEqual({ status: 'resolved', target: { noteId: f.note.noteId, blockId: 'independent' } })
}, 30_000)
