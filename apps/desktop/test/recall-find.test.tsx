// @vitest-environment happy-dom
import { act, useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { newNoteDocument, serializeNoteDocument } from '@agentmux/client-ui/note/note-document'
import { LocalExecutionHost } from '@agentmux/core'
import { DEFAULT_NOTEBOOK_ID, type Notebook, type NotebookPage } from '@agentmux/core/notebook-catalog'
import { FileReadOwner } from '@agentmux/host/file-read-owner'
import { NotebookNavigation, NotebookHome } from '../src/renderer/src/components/NotebookNavigation'
import { WorkspaceFiles } from '../src/main/workspace-files'
import { api } from '../src/renderer/src/lib/api'
import * as spatial from '../src/renderer/src/lib/space-agent-control'
import { useAppStore } from '../src/renderer/src/store'
import { composerDOM, composerConfig } from './helpers/composer-dom-fixture'

vi.hoisted(() => vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true))
const dom = composerDOM()
const book: Notebook = { notebookId: 'field-notes', name: 'Field notes', createdAt: 1 }
const dailyBook: Notebook = { notebookId: DEFAULT_NOTEBOOK_ID, name: 'Journal notebook', createdAt: 1 }
const workspace = composerConfig.workspaces[0]!
const roots: string[] = []

function page(noteId: string, title: string, overrides?: Partial<NotebookPage>): NotebookPage {
  return { noteId, notebookId: book.notebookId, parentNoteId: null, title,
    resource: { hostId: workspace.hostId, workspaceId: workspace.id, workspacePath: workspace.path, path: noteId + '.recall.md' },
    createdAt: 1, updatedAt: 1, sources: [], topics: [], ...overrides }
}

afterEach(async () => {
  for (const path of roots.splice(0)) await rm(path, { recursive: true, force: true })
})

function renderSearch(pages: NotebookPage[], onOpen: (page: NotebookPage, blockId?: string) => void, options: {
  unconfirmed?: boolean; daily?: NotebookPage[]; home?: boolean; instance?: number
} = {}) {
  function Search() {
    const [query, setQuery] = useState(''), [archived, setArchived] = useState(false)
    const savedScope = options.daily ? { name: dailyBook.name, pages: options.daily } : undefined
    return options.home ? <NotebookHome notebook={book} pages={pages} pending={false} onCreate={() => {}} onOpen={onOpen} query={query}
      onQuery={setQuery} archived={archived} onArchivedChange={setArchived} directoryUnconfirmed={options.unconfirmed ?? false} /> :
      <NotebookNavigation notebooks={[book, dailyBook]} pages={pages} selectedId={book.notebookId} selectedNoteId={null}
        onSelect={() => {}} onOpen={onOpen} onCreateChild={() => {}} query={query} onQuery={setQuery} onCreate={() => {}}
        pending={false} actions={null} archived={archived} onArchivedChange={setArchived}
        directoryUnconfirmed={options.unconfirmed ?? false} savedScope={savedScope} />
  }
  return dom.render(<Search key={options.instance ?? 0} />)
}

const input = () => dom.container.querySelector<HTMLInputElement>('.recall-find-field input')!
async function query(value: string) {
  await act(async () => {
    const field = input()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function key(key: string, extra?: KeyboardEventInit) {
  await act(async () => { input().dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, ...extra })) })
}
function action(label: string) {
  const button = [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === label)
  if (!button) throw Error('Missing Recall action ' + label)
  return act(async () => button.click())
}

it('counts direct hits, keeps parent paths, supports exact keyboard opening, and leaves pre-search folding alone', async () => {
  const parent = page('parent', 'Research')
  const child = page('child', 'Flash review', { parentNoteId: parent.noteId })
  const sibling = page('sibling', 'Source notes', { parentNoteId: parent.noteId,
    sources: [{ sourceId: 'source', title: 'Article on Flash', url: 'https://example.test/clip', recordedAt: 1 }] })
  const archived = page('archived', 'Flash from last year', { archivedAt: 1 })
  const open = vi.fn(), read = vi.spyOn(api.files, 'readPublic')
  await renderSearch([parent, child, sibling, archived], open)
  await dom.click('[aria-label="Collapse Research"]')
  expect(dom.container.querySelector('[data-note-id="child"]')).toBeNull()

  await query('Flash')
  expect(dom.container.textContent).toContain('2 matching pages by title or web source.')
  expect(dom.container.querySelector('.recall-find-context')?.textContent).toContain('Research')
  expect(dom.container.querySelectorAll('.recall-find-mark')).toHaveLength(2)
  expect(dom.container.querySelector('[aria-expanded]')).toBeNull()
  expect(dom.container.querySelector('[data-note-id="archived"]')).toBeNull()

  input().focus()
  await act(async () => { input().dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })) })
  await key('ArrowDown', { isComposing: true })
  await key('Enter', { isComposing: true, keyCode: 229 })
  await key('Escape', { isComposing: true })
  expect(open).not.toHaveBeenCalled()
  expect(input().value).toBe('Flash')
  await act(async () => { input().dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })) })
  await key('Enter', { keyCode: 13 })
  expect(open).not.toHaveBeenCalled()
  await key('ArrowDown')
  await key('ArrowDown')
  await key('Enter', { keyCode: 13 })
  expect(open.mock.calls).toEqual([[sibling, undefined]])

  await key('Escape')
  expect(document.activeElement).toBe(input())
  expect(input().value).toBe('')
  expect(dom.container.querySelector('[aria-label="Expand Research"]')).not.toBeNull()
  expect(dom.container.querySelector('[data-note-id="child"]')).toBeNull()
  expect(read).not.toHaveBeenCalled()
})

it('keeps quick filter keyboard access in the main directory, with a clear unknown scope', async () => {
  const note = page('only', 'Review [a]')
  const open = vi.fn()
  await renderSearch([note], open, { home: true, unconfirmed: true })
  await query('elsewhere')
  expect(dom.container.textContent).toContain('Title and source coverage is unconfirmed.')
  expect(dom.container.textContent).not.toMatch(/No (?:matching pages|titles or web sources match)/)
  await query('[a]')
  expect(dom.container.textContent).toContain('1 known match')
  await key('Enter', { keyCode: 13 })
  expect(open).toHaveBeenCalledWith(note, undefined)
})

it('searches bounded batches of actual Files input, skips unconfirmed sources, and opens the exact Daily card', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amux-recall-find-')))
  roots.push(root)
  const notes = { ...workspace, path: root }
  useAppStore.setState({ config: { ...composerConfig, workspaces: [notes] } })
  const files = new WorkspaceFiles(() => new LocalExecutionHost())
  const read = vi.spyOn(files, 'read')
  const list = vi.spyOn(files, 'readDirectory')
  const payloads: number[] = []
  const originalCatalog = spatial.spatialCatalog(useAppStore.getState(), [])
  const projections = vi.spyOn(spatial, 'spatialCatalog')
  const original = new FileReadOwner({ catalog: async () => originalCatalog,
    workspace: id => id === notes.id ? notes : undefined, files: {
      read: (workspace, path, budget) => files.read(workspace, path, budget && { ...budget, onReadCost: cost => payloads.push(cost.payloadBytes) }),
      listFiles: files.listFiles.bind(files), write: files.write.bind(files)
    } })
  vi.spyOn(api.files, 'readPublic').mockImplementation(params => original.read(params))
  const notebookReads = vi.spyOn(api.notebooks, 'content')
  const open = vi.fn()
  const saved = (id: string, title: string, overrides?: Partial<NotebookPage>) =>
    page(id, title, { ...overrides, resource: { hostId: notes.hostId, workspaceId: notes.id, workspacePath: root, path: id + '.recall.md' } })
  const body = (item: NotebookPage, text: string, anchor: string) => writeFile(join(root, item.resource.path),
    serializeNoteDocument({ ...newNoteDocument(text, item.noteId, anchor, item.title), ...(item.journalDay ? { journalDay: item.journalDay } : {}) }))

  const pages = Array.from({ length: 13 }, (_, index) => saved('page-' + index, index === 1 || index === 12 ? 'Field review' : 'Trip report ' + index))
  const daily = saved('daily-note', 'Daily · 2025-03-07', { notebookId: dailyBook.notebookId, journalDay: '2025-03-07' })
  const card = serializeNoteDocument({ ...newNoteDocument('Journal introduction', daily.noteId, 'journal-intro', daily.title), journalDay: daily.journalDay! }) +
    '\n:::card{#original-card}\n\nNight reading mode\n\n:::\n'
  await writeFile(join(root, daily.resource.path), card)
  await Promise.all(pages.slice(1).map((note, index) => body(note, index === 11 || index === 0 ? 'Night reading mode feedback' : 'Other observations', 'saved-block')))
  const zoneId = originalCatalog.zones.find(zone => zone.workspaceId === notes.id)!.zoneId
  const { path, ...expectedResource } = pages[1]!.resource
  const probe = await original.read({ zoneId, path, expectedResource, maxBytes: 128 * 1024 })
  expect(probe.result, JSON.stringify(probe.result)).toMatchObject({ status: 'read' })
  // The first path is intentionally absent. The search must keep reading other pages,
  // and a missing path must never trigger discovery in the original workspace.
  let expectedPayloads: number[] | undefined
  for (const unrelatedCount of [0, 350]) {
    read.mockClear()
    projections.mockClear()
    payloads.length = 0
    const unrelated = Array.from({ length: unrelatedCount }, (_, index) => saved('unrelated-' + index, 'Unused note', { notebookId: 'another-book' }))
    await renderSearch([...pages, daily, ...unrelated], open, { daily: [daily], instance: unrelatedCount })
    await query('Night')
    await query('Night reading mode')
    expect(read).not.toHaveBeenCalled()
    expect(projections).not.toHaveBeenCalled()
    await action('Search saved contents')
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(dom.container.querySelector('.recall-find-saved [role="status"]')?.textContent, `After ${read.mock.calls.length} Files calls and ${payloads.length} worker payloads`).toMatch(/^Read /)
    }, { timeout: 30000 })
    expect(dom.container.textContent).toContain('Read 11 of 13 saved pages')
    expect(dom.container.textContent).toContain('1 could not be checked')
    expect(projections).toHaveBeenCalledTimes(1)
    expect(read.mock.calls.map(([, path]) => path)).toEqual(pages.slice(0, 12).map(page => page.resource.path))
    expect(read.mock.calls.reduce((total, [, , budget]) => total + (budget?.maxFileBytes ?? Infinity), 0)).toBe(12 * 128 * 1024)
    expect(dom.container.querySelector('.recall-find-saved-list')?.textContent).toContain('Night reading mode feedback')
    await action('Search more pages')
    await vi.waitFor(async () => { await act(async () => {}); expect(dom.container.querySelectorAll('.recall-find-saved-result')).toHaveLength(2) }, { timeout: 30000 })
    expect(read.mock.calls.at(-1)?.[1]).toBe(pages[12]!.resource.path)
    expect([...dom.container.querySelectorAll('.recall-find-saved-result .recall-find-path')].map(item => item.textContent))
      .toEqual(['page-1.recall.md', 'page-12.recall.md'])
    await key('ArrowUp')
    expect(dom.container.querySelector('.recall-find-scope-description[role="status"]')?.textContent).toBe('Field review · page-12.recall.md')
    await key('Enter', { keyCode: 13 })
    expect(open).toHaveBeenLastCalledWith(pages[12], 'saved-block')
    await action('Search Daily in Journal notebook')
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(dom.container.querySelector('.recall-find-saved-result mark')?.textContent, dom.container.textContent).toBe('Night reading mode')
    }, { timeout: 30000 })
    expect(dom.container.querySelector('.recall-find-saved-result small')?.textContent).toBe('Daily · 2025-03-07')
    await dom.click('.recall-find-saved-result')
    expect(open).toHaveBeenLastCalledWith(daily, 'original-card')
    expect(read.mock.calls.at(-1)?.[1]).toBe(daily.resource.path)
    expect(payloads).toHaveLength(13)
    expectedPayloads ??= [...payloads]
    expect(payloads).toEqual(expectedPayloads)
  }
  expect(list).not.toHaveBeenCalled()
  expect(notebookReads).not.toHaveBeenCalled()
}, 90000)

it('retires a pending search when hidden and ignores results from an older Daily scope', async () => {
  const retained = page('retained', 'Original notes')
  const yesterday = page('yesterday', 'Yesterday', { notebookId: dailyBook.notebookId, journalDay: '2025-03-07' })
  const today = page('today', 'Today', { notebookId: dailyBook.notebookId, journalDay: '2025-03-08' })
  const pages = [retained, yesterday, today]
  const oldDaily = { name: dailyBook.name, pages: [yesterday] }, newDaily = { name: dailyBook.name, pages: [today] }
  type ReadResult = Awaited<ReturnType<typeof api.files.readPublic>>
  const deferred: ((result: ReadResult) => void)[] = []
  const read = vi.spyOn(api.files, 'readPublic').mockImplementation(() => new Promise(resolve => { deferred.push(resolve) }))
  const unavailable: ReadResult = { resource: null, result: { status: 'unknown', code: 'FILE_READ_UNCONFIRMED', message: 'The source was unavailable.' } }
  function Search() {
    const [query, setQuery] = useState('')
    const [active, setActive] = useState(true), [scope, setScope] = useState(oldDaily)
    return <>
      <button type="button" onClick={() => setActive(value => !value)}>Toggle surface</button>
      <button type="button" onClick={() => setScope(newDaily)}>Change Daily scope</button>
      <NotebookNavigation notebooks={[book]} pages={pages} selectedId={book.notebookId} selectedNoteId={null}
        onSelect={() => {}} onOpen={() => {}} onCreateChild={() => {}} query={query} onQuery={setQuery} onCreate={() => {}}
        pending={false} actions={null} archived={false} onArchivedChange={() => {}} savedScope={scope} active={active} />
    </>
  }
  await dom.render(<Search />)
  await query('Saved phrase')
  await action('Search saved contents')
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1))
  await action('Toggle surface')
  await action('Toggle surface')
  expect(dom.container.textContent).not.toContain('Searching saved contents')
  await action('Retry batch')
  expect(read).toHaveBeenCalledTimes(1)
  await act(async () => { deferred.shift()!(unavailable) })
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2))
  await act(async () => { deferred.shift()!(unavailable) })

  await action('Search Daily in Journal notebook')
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(3))
  expect(read.mock.calls[2]![0].path).toBe(yesterday.resource.path)
  await action('Change Daily scope')
  expect(dom.container.textContent).not.toContain('Searching saved contents')
  await action('Search Daily in Journal notebook')
  expect(read).toHaveBeenCalledTimes(3)
  await act(async () => { deferred.shift()!(unavailable) })
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(4))
  expect(read.mock.calls[3]![0].path).toBe(today.resource.path)
  await act(async () => { deferred.shift()!(unavailable) })
  expect(dom.container.textContent).toContain('1 could not be checked')
  expect(dom.container.textContent).not.toContain('No matches in the pages read')
})
