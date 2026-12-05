// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fixturePath } from '../../../test/fixture-values.mjs'
import { fileUploadRevision } from '@agentmux/core/files'
import type { NotebookActor } from '@agentmux/core/notebook-catalog'
import type { NoteProvenanceSnapshot } from '@agentmux/core/note-provenance'
import { api } from '../src/renderer/src/lib/api'
import { recallCardUpdate } from '../src/renderer/src/lib/recall-card-update'
import { useSavedNote } from '../src/renderer/src/lib/saved-note-read'

vi.mock('../src/renderer/src/lib/api', () => ({ api: { notebooks: { content: vi.fn() } } }))
vi.mock('../src/renderer/src/store', () => ({ useAppStore: {} }))
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true) })
afterEach(() => { vi.unstubAllGlobals() })

const noteId = 'original'
const resource = { hostId: 'host', workspaceId: 'workspace', workspacePath: fixturePath('notes'), path: 'daily.recall.md' }
const content = [
  '---', 'schema: agentmux.note.md.v1', 'note-id: "original"', '---', '',
  ':::card{#saved}', '', '### Renamed', '', 'Ordinary text.', '', '> Nested ^nested', '', 'Evidence ^detail', '', ':::',
  '', 'Another finding ^outside', ''
].join('\n')
const revision = fileUploadRevision(new TextEncoder().encode(content))
const agent: NotebookActor = { kind: 'agent', id: 'reader' }
const person: NotebookActor = { kind: 'user', id: 'reader' }
const device: NotebookActor = { kind: 'device', id: 'phone' }
const edit = (actor: NotebookActor, at: number) => ({ created: { actor: agent, at: 0 }, lastEdited: { actor, at } })

async function read(overrides: NoteProvenanceSnapshot['blocks'] = {}, mismatch?: 'resource' | 'revision' | 'note' | 'bytes' | 'unconfirmed' | 'missing') {
  const blocks = { saved: edit(agent, 10), nested: edit(person, 20), detail: edit(agent, 5), outside: edit(device, 40), ...overrides }
  const metadata: NoteProvenanceSnapshot = {
    noteId: mismatch === 'note' ? 'other' : noteId, revision, blocks,
    resource: mismatch === 'resource' ? { ...resource, hostId: 'other' } : resource,
    ...(mismatch === 'unconfirmed' ? { status: 'unconfirmed', reason: 'No trusted version' } as const : { status: 'recorded' } as const)
  }
  vi.mocked(api.notebooks.content).mockResolvedValueOnce({
    status: 'read', noteId, actualNoteId: noteId, resource, blockIds: Object.keys(blocks),
    content: mismatch === 'bytes' ? content + '\n' : content,
    revision: mismatch === 'revision' ? fileUploadRevision(new Uint8Array()) : revision,
    ...(mismatch === 'missing' ? {} : { noteProvenance: metadata })
  })
  const root = createRoot(document.createElement('div'))
  let result: ReturnType<typeof useSavedNote>['result']
  function Reader() { result = useSavedNote({ noteId, resource }).result; return null }
  try {
    await act(async () => root.render(createElement(Reader)))
    if (!result || 'issue' in result) throw Error(result?.issue ?? 'No saved Note')
    const source = result.knowledge.sources[0]!
    expect(source.blocks.get('saved')?.text).toContain('Ordinary text.')
    return source
  } finally { act(() => root.unmount()) }
}

it('reads the newest nested edit without attributing a later edit elsewhere in the same file', async () => {
  const source = await read()
  expect(recallCardUpdate(source, 'saved')).toEqual({ at: 20, actors: [person] })
  expect(recallCardUpdate(source, 'removed')).toBeUndefined()
})

it.each([1, 2000])('does not visit the bodies of %i unrelated indexed blocks', async count => {
  const source = await read()
  const blocks = new Map(source.blocks)
  const other = blocks.get('outside')!
  let visited = 0
  for (let i = 0; i < count; i++) {
    const blockId = 'other-' + i
    blocks.set(blockId, { blockId, text: other.text, get content() { visited++; return other.content } })
  }
  expect(recallCardUpdate({ ...source, blocks }, 'saved')).toEqual({ at: 20, actors: [person] })
  expect(visited).toBe(0)
})

it('includes edits to the card itself and ordinary unanchored text', async () => {
  expect(recallCardUpdate(await read({ saved: edit(device, 30) }), 'saved')).toEqual({ at: 30, actors: [device] })
})

it('keeps distinct actors tied for latest, deduplicating repeated edits by exact identity', async () => {
  const source = await read({ saved: edit(agent, 20), detail: edit({ ...agent }, 20) })
  expect(recallCardUpdate(source, 'saved')).toEqual({ at: 20, actors: [agent, person] })
})

it.each(['saved', 'nested'])('keeps the result unknown if %s has only a creator', async id => {
  const source = await read({ [id]: { created: { actor: device, at: 35 }, lastEdited: null } })
  expect(recallCardUpdate(source, 'saved')).toBeUndefined()
})

it.each(['resource', 'note', 'revision', 'bytes', 'unconfirmed', 'missing'] as const)(
  'keeps the saved body readable without claiming its editor on a %s mismatch or gap', async mismatch => {
    expect(recallCardUpdate(await read({}, mismatch), 'saved')).toBeUndefined()
  })
