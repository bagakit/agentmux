// @vitest-environment happy-dom
import { act } from 'react'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Editor } from '@tiptap/core'
import { newNoteDocument, serializeNoteDocument } from '@agentmux/client-ui/note/note-document'
import { LocalExecutionHost } from '@agentmux/core'
import { applyNotebookChange, DEFAULT_NOTEBOOK_ID, emptyNotebookState, type NotebookChange } from '@agentmux/core/notebook-catalog'
import { FileReadOwner } from '@agentmux/host/file-read-owner'
import { NotebookObservationOwner } from '@agentmux/host/notebook-observation-owner'
import { createWorkspaceLayout } from '@agentmux/layout'
import { WorkspaceFiles } from '../src/main/workspace-files'
import { DesktopClientUiProvider } from '../src/renderer/src/components/DesktopClientUiProvider'
import { GlobalRecallSurface } from '../src/renderer/src/components/GlobalRecallSurface'
import { WorkspaceWorkbench } from '../src/renderer/src/components/WorkspaceWorkbench'
import { api } from '../src/renderer/src/lib/api'
import { useNotebookLibrary } from '../src/renderer/src/lib/notebook-library'
import { openRecallCardNote } from '../src/renderer/src/lib/recall-card-navigation'
import { recallDailyAddress } from '../src/renderer/src/lib/recall-daily'
import { spatialCatalog } from '../src/renderer/src/lib/space-agent-control'
import { surveyResolvedZoneSelection } from '../src/renderer/src/lib/survey-workface'
import type { WorkbenchViewTargets } from '../src/renderer/src/lib/workbench-presentation'
import { resolveWorkbenchZone, workbenchProjectionSlotId, workbenchRegionProjectionSlotId } from '../src/renderer/src/lib/workbench-projection'
import { createWorkbenchTab, documentKey } from '../src/renderer/src/lib/workbench-tabs'
import { useAppStore } from '../src/renderer/src/store'
import { directoryIdentity, homeZoneId } from '../src/shared/space-addresses'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'
import { installNoteCanvasGeometry } from './helpers/note-canvas-dom'

vi.mock('react-resizable-panels', async () => {
  const { createRequire } = await import('node:module')
  return createRequire(import.meta.url)('../node_modules/react-resizable-panels/dist/react-resizable-panels.browser.development.cjs.js')
})
vi.mock('../src/renderer/src/monaco', () => ({}))
vi.mock('@monaco-editor/react', () => ({ default: () => <textarea aria-label="Original source editor" /> }))

const dom = composerDOM()
const actor = { kind: 'user', id: 'recall-continuity-user' } as const
const workspaceId = composerConfig.workspaces[0]!.id
const researchId = 'research-book', archiveId = 'another-book'
const note = { noteId: 'research-note', path: 'research.recall.md' }
const today = { noteId: 'today-note', path: 'today.recall.md' }
const yesterday = { noteId: 'yesterday-note', path: 'yesterday.recall.md' }
const groupId = 'recall-continuity-group'
let catalog: ReturnType<typeof emptyNotebookState>
let directory: string, files: WorkspaceFiles, zoneId: string
let yesterdayDay: string

function apply(change: NotebookChange) {
  catalog = applyNotebookChange(catalog, { expectedRevision: catalog.revision, operationId: `fixture:${catalog.revision}`, change }, actor, Date.now())
}

beforeEach(async () => {
  installNoteCanvasGeometry()
  directory = await realpath(await mkdtemp(join(tmpdir(), 'recall-continuity-')))
  const workspace = { ...composerConfig.workspaces[0]!, path: directory }
  const spaceId = directoryIdentity(workspace.hostId, workspace.path)
  zoneId = homeZoneId(spaceId)
  const workface = { zoneId, workspaceId }
  const resource = (path: string) => ({ workspaceId, hostId: workspace.hostId, workspacePath: directory, path })
  files = new WorkspaceFiles(() => new LocalExecutionHost())
  const owner = new NotebookObservationOwner({ files, workspace: () => workspace })
  catalog = emptyNotebookState()
  apply({ kind: 'create', notebookId: researchId, name: 'Research' })
  apply({ kind: 'create', notebookId: archiveId, name: 'Another notebook' })
  const earlier = new Date(); earlier.setDate(earlier.getDate() - 1)
  yesterdayDay = recallDailyAddress(earlier).day
  const entries = [
    { ...note, title: 'Research original', text: 'Original research', notebookId: researchId },
    { ...today, title: 'Today’s Journal', text: 'Long original daily', notebookId: DEFAULT_NOTEBOOK_ID, journalDay: recallDailyAddress().day },
    { ...yesterday, title: 'Yesterday’s Journal', text: 'Previously visible paragraph', notebookId: DEFAULT_NOTEBOOK_ID, journalDay: yesterdayDay }
  ]
  const tabs = {}, documents = {}
  for (const entry of entries) {
    const { noteId, path, title, text, notebookId } = entry
    const daily = 'journalDay' in entry ? { journalDay: entry.journalDay } : {}
    const document = { ...newNoteDocument(text, noteId, 'body-' + noteId, title), ...daily }
    if (noteId === yesterday.noteId) document.content.content!.unshift({
      type: 'paragraph', attrs: { blockId: 'covered-by-heading' }, content: [{ type: 'text', text: 'Preceding paragraph' }]
    })
    await writeFile(join(directory, path), serializeNoteDocument(document))
    apply({ kind: 'register', noteId, title, notebookId, resource: resource(path), workface, ...daily })
    const tab = createWorkbenchTab(noteId, { kind: 'file', workspaceId, regionId: 'region-' + noteId, path })
    tab.space = { spaceId, zoneId }
    Object.assign(tabs, { [tab.id]: tab })
    const read = await files.read(workspace, path)
    if (read.status !== 'read') throw new Error(`Fixture original was not readable: ${JSON.stringify(read)}`)
    Object.assign(documents, { [documentKey(workspaceId, path)]: read.document })
  }
  vi.spyOn(api.notebooks, 'actor').mockResolvedValue(actor)
  vi.spyOn(api.notebooks, 'read').mockImplementation(async () => catalog)
  vi.spyOn(api.notebooks, 'graph').mockImplementation(async (params, options) => ({ catalog, graph: await owner.graph(catalog, params, options) }))
  vi.spyOn(api.notebooks, 'content').mockImplementation(async (id, options) => owner.content(catalog, id, options))
  vi.spyOn(api.files, 'read').mockImplementation((_id, path) => files.read(workspace, path))
  vi.spyOn(api.files, 'write')
  vi.spyOn(api.files, 'observe').mockResolvedValue(undefined)
  vi.spyOn(api.files, 'unobserve').mockResolvedValue(undefined)
  useNotebookLibrary.setState({ state: catalog, issue: null })
  useAppStore.setState({ config: { ...composerConfig, workspaces: [workspace] }, loading: false, sessions: [],
    mainSurface: 'recall', activeWorkspaceId: workspace.id, recallNotebookId: researchId, recallNoteId: null,
    recallSidebarCollapsed: false, recallZoneSelection: null, tabs, layouts: { [workspace.id]: createWorkspaceLayout(groupId, Object.keys(tabs)) },
    documents, dirtyDocuments: {}, documentIssues: {}, noteBlockSelections: {}, documentRevealTargets: {},
    noteDirectorySources: {}, scratchTopicSnapshots: {}, spaceZoneBindings: {}, notebookRecoveries: [] })
})

afterEach(async () => {
  await files.dispose()
  await rm(directory, { recursive: true, force: true })
})

function Recall() {
  const state = useAppStore(), held = state.recallZoneSelection, spatial = spatialCatalog(state, [])
  const zone = held ? resolveWorkbenchZone(held.zoneId, spatial, state.layouts, state.tabs, 'recall-workbench', held.selection, () => {}) : null
  const active = held?.active
  const selected = active && zone?.selection.find(reference => reference.tabId === active.tabId && reference.regionId === active.regionId)
  const projection = zone && selected ? { ...zone, entity: { kind: 'region' as const, regionId: selected.regionId }, selection: [selected] } : zone
  const viewTargets: WorkbenchViewTargets = Object.fromEntries((projection?.selection ?? []).map(reference => [reference.tabId, [{
    hostId: (projection?.entity.kind === 'region' ? workbenchRegionProjectionSlotId : workbenchProjectionSlotId)('recall-workbench-slot', reference),
    active: true, visible: true, surface: 'recall', projection: projection!, reference
  }]]))
  return <DesktopClientUiProvider>
    <div hidden><WorkspaceWorkbench workspaceId={workspaceId} visible={false} viewTargets={viewTargets} /></div>
    <GlobalRecallSurface catalog={spatial} projection={projection} selection={held ? surveyResolvedZoneSelection(held, projection) : null} viewTargets={viewTargets} />
  </DesktopClientUiProvider>
}

function button(selector: string) { return dom.container.querySelector<HTMLButtonElement>(selector) }
function currentView() { return dom.container.querySelector('[data-knowledge-surface="recall"]')?.getAttribute('data-recall-view') }
function editor() { return dom.container.querySelector<HTMLElement & { editor: Editor }>('.recall-preserved-workbench:not([hidden]) .note-block-content')?.editor }
async function originalEditor(text: string) {
  await vi.waitFor(() => expect(editor()?.getText() ?? '').toContain(text), { timeout: 15_000 })
  return editor()!
}

it('returns from the editor by either directory entrance with the grid, filter and original draft intact', async () => {
  await dom.render(<Recall />)
  await dom.click('[aria-label="Cards view"]')
  const input = dom.container.querySelector<HTMLInputElement>('input[aria-label="Find pages in Research"]')!
  await act(async () => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    setValue.call(input, 'Research')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await dom.click('.recall-note-card[data-note-id="research-note"]')
  const original = await originalEditor('Original research')
  await act(async () => { original.commands.insertContent('Unsaved observation'); original.commands.setTextSelection(6) })
  const state = useAppStore.getState(), key = documentKey(workspaceId, note.path)
  const savedDraft = state.documents[key], caret = original.state.selection.toJSON()
  const reads = vi.mocked(api.files.read).mock.calls.length
  for (const entrance of ['.notebook-breadcrumb', '[aria-label="Notebook directory: Research"]']) {
    await dom.click(entrance)
    expect(button('[aria-label="Cards view"]')?.getAttribute('aria-selected')).toBe('true')
    expect(button('.recall-note-card[data-note-id="research-note"]')).not.toBeNull()
    expect(input.value).toBe('Research')
    expect(useAppStore.getState().recallZoneSelection).toBe(state.recallZoneSelection)
    expect(useAppStore.getState().recallNoteId).toBe(note.noteId)
    expect(useAppStore.getState().documents[key]).toBe(savedDraft)
    expect(useAppStore.getState().dirtyDocuments[key]).toBe(true)
    await dom.click('.recall-return-note')
    expect(editor()).toBe(original)
    expect(original.state.selection.toJSON()).toEqual(caret)
  }
  expect(api.files.read).toHaveBeenCalledTimes(reads)
  expect(api.files.write).not.toHaveBeenCalled()
})

it('synchronizes both Graph entrances on first entry and opens the original editor through an explicit Recall link', async () => {
  await dom.render(<Recall />)
  const directoryEntry = '[aria-label="Notebook directory: Research"]', graphEntry = 'button[aria-label="Notebook graph"]'
  expect(button(directoryEntry)?.getAttribute('aria-current')).toBe('page')
  await dom.click('[aria-label="Graph view"]')
  expect(button('[aria-label="Graph view"]')?.getAttribute('aria-selected')).toBe('true')
  expect(button(directoryEntry)?.getAttribute('aria-current')).toBe('page')
  expect(button(graphEntry)).toBeNull()
  await dom.click('[aria-label="Tree view"]')
  await dom.click('.notebook-page-directory [data-note-id="research-note"]')
  await originalEditor('Original research')
  const original = useAppStore.getState(), location = original.recallZoneSelection?.active
  expect(location && original.tabs[location.tabId]?.regions[location.regionId]).toMatchObject({ kind: 'file', workspaceId, path: note.path })
  const shortcut = button(graphEntry)!
  await act(async () => { shortcut.focus(); shortcut.click() })
  expect(button('[aria-label="Graph view"]')?.getAttribute('aria-selected')).toBe('true')
  expect(button(graphEntry)).toBeNull()
  expect(document.activeElement).toBe(button('[aria-label="Graph view"]'))
  const content = catalog.pages[note.noteId]!
  await act(async () => { await openRecallCardNote(content, undefined, document) })
  expect(currentView()).toBe('note')
  await originalEditor('Original research')
  expect(useAppStore.getState().recallZoneSelection?.active).toEqual(location)
})

async function openDaily() {
  await dom.click('.recall-daily-tab')
  await act(async () => { await Promise.all(vi.mocked(api.notebooks.content).mock.results.map(read => read.value)) })
}

it('returns to today without losing focus, reopening the Note or rereading the visible journal', async () => {
  await dom.render(<Recall />)
  await dom.click('.notebook-page-directory [data-note-id="research-note"]')
  const original = await originalEditor('Original research')
  await act(async () => { original.commands.insertContent('Unsaved observation'); original.commands.setTextSelection(6) })
  const caret = original.state.selection.toJSON(), state = useAppStore.getState()
  await openDaily()
  const stream = dom.container.querySelector<HTMLElement>('.recall-daily-stream')!
  await vi.waitFor(() => expect(stream.textContent).toContain('Previously visible paragraph'))
  expect(button('.recall-daily-today')).toBeNull()
  expect(button('.recall-daily-toolbar .recall-return-note')?.textContent).toContain('Research original')
  const fileReads = vi.mocked(api.files.read).mock.calls.length
  const contentReads = vi.mocked(api.notebooks.content).mock.calls.length
  const journalAuthors = '.recall-daily-toolbar [aria-label="Show authors"]'
  expect(stream.querySelector('[data-author-block]')).toBeNull()
  await dom.click(journalAuthors)
  expect(stream.querySelector('[data-author-block]')).not.toBeNull()
  await dom.click(journalAuthors)
  expect(stream.querySelector('[data-author-block]')).toBeNull()
  expect(api.notebooks.content).toHaveBeenCalledTimes(contentReads)
  const scroll = (top: number) => act(async () => { stream.scrollTop = top; stream.dispatchEvent(new Event('scroll')) })
  await scroll(180)
  const back = button('.recall-daily-today')!
  expect(back.textContent).toContain('Back to today')
  await act(async () => { back.focus(); back.click() })
  expect(stream.scrollTop).toBe(0)
  expect(document.activeElement).toBe(stream)
  expect(button('.recall-daily-today')).toBeNull()
  await scroll(240)
  const directory = button('[aria-label="Open notebook directory: 随手记"]')!
  await act(async () => directory.focus())
  await scroll(0)
  expect(document.activeElement).toBe(directory)
  expect(button('.recall-daily-today')).toBeNull()
  expect(vi.mocked(api.notebooks.content).mock.calls.map(([id]) => id).sort()).toEqual([today.noteId, yesterday.noteId].sort())
  await dom.click('.recall-daily-toolbar .recall-return-note')
  expect(editor()).toBe(original)
  expect(original.state.selection.toJSON()).toEqual(caret)
  expect(useAppStore.getState().recallZoneSelection).toBe(state.recallZoneSelection)
  expect(api.files.read).toHaveBeenCalledTimes(fileReads)
  expect(api.files.write).not.toHaveBeenCalled()
})

it.each([0, 80])('restores the same Daily paragraph with %i unrelated Notes', async unrelated => {
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(600)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.matches(`article:has(time[datetime="${yesterdayDay}"])`) ? 900 : this.matches('article') ? 720 : 400
  })
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.matches('.recall-daily-stream') ? 1620 : 0
  })
  const rect = HTMLElement.prototype.getBoundingClientRect
  let movedDownBy = 0
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const stream = this.closest<HTMLElement>('.recall-daily-stream')
    if (this === stream) return new DOMRect(0, 0, 600, 400)
    if (this.matches('.recall-daily-heading')) return new DOMRect(0, 0, 600, 40)
    if (stream && this.dataset.blockId === 'covered-by-heading') return new DOMRect(0, 810 - stream.scrollTop, 600, 54)
    if (stream && this.dataset.blockId === 'body-' + yesterday.noteId) return new DOMRect(0, 870 + movedDownBy - stream.scrollTop, 600, 120)
    return rect.call(this)
  })
  for (let index = 0; index < unrelated; index++) apply({ kind: 'register', noteId: `unrelated-${index}`, title: `Unrelated ${index}`, notebookId: archiveId,
    resource: { ...catalog.pages[note.noteId]!.resource, path: `unrelated-${index}.recall.md` }, workface: { zoneId, workspaceId } })
  useNotebookLibrary.setState({ state: catalog })
  await dom.render(<Recall />)
  await openDaily()
  const viewport = () => dom.container.querySelector<HTMLElement>('.recall-daily-stream')
  expect(dom.container.querySelector('.recall-daily-toolbar')?.textContent).toContain('随手记')
  expect(useAppStore.getState().recallNotebookId).toBe(researchId)
  expect(button('[aria-label="Notebook directory: Research"]')?.getAttribute('aria-current')).toBeNull()
  await act(async () => { viewport()!.scrollTop = 835; viewport()!.dispatchEvent(new Event('scroll')) })
  await vi.waitFor(() => expect(viewport()?.textContent).toContain('Previously visible paragraph'))
  expect(viewport()?.querySelector('[data-block-id="covered-by-heading"]')?.getBoundingClientRect().bottom).toBe(29)
  await dom.click(`article:has(time[datetime="${yesterdayDay}"]) button`)
  expect(viewport()).toBeNull()
  const original = await originalEditor('Previously visible paragraph')
  await act(async () => { original.commands.insertContent('Unsaved addition') })
  const draft = useAppStore.getState().documents[documentKey(workspaceId, yesterday.path)]
  movedDownBy = 120
  await openDaily()
  await vi.waitFor(() => expect(viewport()?.scrollTop).toBe(955))
  expect(button('.recall-daily-today')).not.toBeNull()
  expect(button('.recall-daily-toolbar .recall-return-note')?.textContent).toContain('Yesterday’s Journal')
  expect(viewport()?.textContent).toContain('Previously visible paragraph')
  expect(viewport()?.textContent).not.toContain('Unsaved addition')
  const state = useAppStore.getState(), readCount = vi.mocked(api.notebooks.content).mock.calls.length
  await act(async () => state.setRecallZoneSelection({ ...state.recallZoneSelection! }))
  expect(currentView()).toBe('daily')
  expect(viewport()?.scrollTop).toBe(955)
  expect(api.notebooks.content).toHaveBeenCalledTimes(readCount)
  expect(vi.mocked(api.notebooks.content).mock.calls.map(([id]) => id).sort()).toEqual([today.noteId, today.noteId, yesterday.noteId, yesterday.noteId].sort())
  expect(useAppStore.getState().documents[documentKey(workspaceId, yesterday.path)]).toBe(draft)
  expect(api.files.write).not.toHaveBeenCalled()
})

it('opens the explicitly created Notebook when the default directory is first read during creation', async () => {
  useAppStore.setState({ recallNotebookId: null })
  useNotebookLibrary.setState({ state: null })
  let release!: () => void
  const acknowledgement = new Promise<void>(resolve => { release = resolve })
  const write = vi.spyOn(api.notebooks, 'apply').mockImplementation(async input => {
    await acknowledgement
    catalog = applyNotebookChange(catalog, input, actor, Date.now())
    return catalog
  })
  try {
    await dom.render(<Recall />)
    const trigger = button('[aria-label="Switch notebook"]')!
    await act(async () => { trigger.focus(); trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })) })
    await vi.waitFor(() => expect(document.querySelector('[aria-label="New notebook"]')).not.toBeNull())
    const create = document.querySelector<HTMLButtonElement>('[aria-label="New notebook"]')!
    await act(async () => create.click())
    const field = document.querySelector<HTMLInputElement>('[aria-label="New notebook name"]')!
    await act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setValue.call(field, 'Newly created')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => field.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1))
    expect(useNotebookLibrary.getState().state?.notebooks[DEFAULT_NOTEBOOK_ID]).toBeDefined()
    await act(async () => release())
    expect(Object.values(catalog.notebooks).map(book => book.name)).toContain('Newly created')
    expect(button('[aria-label="Switch notebook"]')?.textContent).toContain('Newly created')
    expect(currentView()).toBe('directory')
  } finally { release() }
})

it('keeps one saved search through directory, original block, sidebar and back without rereading the batch', async () => {
  const searchReads: string[] = []
  const workspace = useAppStore.getState().config!.workspaces[0]!
  const owner = new FileReadOwner({ catalog: async () => spatialCatalog(useAppStore.getState(), []),
    workspace: id => id === workspace.id ? workspace : undefined, files })
  vi.spyOn(api.files, 'readPublic').mockImplementation(async params => {
    if (params.maxBytes) searchReads.push(params.path)
    return owner.read(params)
  })
  await dom.render(<Recall />)
  const field = dom.container.querySelector<HTMLInputElement>('.notebook-find--sidebar input')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'Original research')
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(searchReads).toEqual([])
  await dom.click('[aria-label="Search saved contents in Research"]')
  const saved = '.recall-directory-content .recall-find-saved-result'
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(button(saved)?.querySelector('mark')?.textContent, dom.container.querySelector('.recall-directory-content')?.textContent).toBe('Original research')
  }, { timeout: 10000 })
  const main = dom.container.querySelector('.recall-directory-content')!
  expect(main.textContent).toContain('Read 1 of 1 saved pages in Research.')
  expect(main.textContent).not.toContain('No matching pages')
  expect(dom.container.querySelector('.survey-notebook-pages .recall-find-status')?.textContent).toContain('1 saved text match.')
  expect(dom.container.querySelectorAll('.recall-find-saved-result')).toHaveLength(1)
  expect(searchReads).toEqual([note.path])
  await act(async () => useAppStore.getState().setRecallSidebarCollapsed(true))
  expect(button(saved)?.dataset.noteId).toBe(note.noteId)
  expect(dom.container.querySelectorAll('.recall-find-saved-result')).toHaveLength(1)
  await act(async () => useAppStore.getState().setRecallSidebarCollapsed(false))
  await dom.click(saved)
  await originalEditor('Original research')
  expect(useAppStore.getState().recallNoteId).toBe(note.noteId)
  expect(button('.survey-notebook-pages .recall-find-saved-result')?.dataset.noteId).toBe(note.noteId)
  await dom.click('.notebook-breadcrumb')
  expect(button(saved)?.dataset.noteId).toBe(note.noteId)
  expect(searchReads).toEqual([note.path])
  await dom.click('[aria-label="Archived pages"]')
  expect(button('.recall-find-saved-result')).toBeNull()
  expect(useAppStore.getState().documents[documentKey(workspaceId, note.path)]?.content).toContain('Original research')
  expect(api.files.write).not.toHaveBeenCalled()
})

it.each(['tree', 'cards'])('returns to the original %s row at its reading offset and keyboard focus', async view => {
  const original = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function(this: HTMLElement) {
    const viewport = this.closest<HTMLElement>('.recall-directory-content')
    if (viewport && this.matches('button[data-note-id="research-note"]')) {
      return new DOMRect(0, 680 - viewport.scrollTop, 200, 40)
    }
    return original.call(this)
  })
  await dom.render(<Recall />)
  if (view === 'cards') await dom.click('[aria-label="Cards view"]')
  const scroller = () => dom.container.querySelector<HTMLElement>('.recall-directory-content')!
  const selector = '.recall-directory-content button[data-note-id="research-note"]'
  scroller().scrollTop = 531
  const row = button(selector)!
  row.focus()
  await act(async () => row.click())
  await originalEditor('Original research')
  await dom.click('[aria-label="Notebook directory: Research"]')
  expect(scroller().scrollTop).toBe(531)
  expect(document.activeElement).toBe(button(selector))
  await act(async () => button(selector)!.click())
  await originalEditor('Original research')
  await dom.click('[aria-label="Archived pages"]')
  await dom.click('.notebook-breadcrumb')
  expect(button(selector)).toBeNull()
  expect(scroller().scrollTop).toBe(0)
  expect(api.files.write).not.toHaveBeenCalled()
})
