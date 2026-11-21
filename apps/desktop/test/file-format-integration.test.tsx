// @vitest-environment happy-dom
import { act } from 'react'
import { type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWorkspaceLayout } from '@agentmux/layout'
import { createClientUiRoot } from './helpers/client-ui-render'
import { composerConfig } from './helpers/composer-dom-fixture'
vi.mock('../src/renderer/src/monaco', () => ({}))
vi.mock('monaco-editor', () => ({}))
vi.mock('@monaco-editor/react', () => ({ default: ({ value, path }: { value: string; path: string }) => <textarea data-monaco-path={path} value={value} readOnly /> }))
import { FileSurfaceView } from '../src/renderer/src/components/FileSurfaceView'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { addWorkbenchRegion, createWorkbenchTab, documentKey, fileTabId, initialWorkbenchRegionId, type FileWorkbenchSurface } from '../src/renderer/src/lib/workbench-tabs'
import { readStructuredPreview } from '@agentmux/editor-extensions/engines/data-parse'
import { createNotebookReader } from '@agentmux/editor-extensions/engines/data-notebook'

const initial = useAppStore.getState(), workers: TestWorker[] = []
const pendingStructured = new Map<string, () => Promise<void>>()
let heldContent: string | undefined
class TestWorker {
  onmessage: ((event: MessageEvent) => void) | null = null; onerror = null; onmessageerror = null
  terminate = vi.fn()
  constructor(readonly url: URL) { workers.push(this) }
  postMessage(request: any) {
    if (request.type === 'open') queueMicrotask(() => this.onmessage?.({ data: { job: request.job, page: 0, result: createNotebookReader(request.content).page(0) } } as MessageEvent))
    else {
      const deliver = async () => {
        const parsed = await readStructuredPreview(request.kind, request.content)
        this.onmessage?.({ data: { id: request.id, parsed } } as MessageEvent)
      }
      if (request.content === heldContent) pendingStructured.set(request.content, deliver)
      else void deliver()
    }
  }
}
let root: Root, container: HTMLDivElement
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.stubGlobal('Worker', TestWorker); workers.length = 0
  heldContent = undefined; pendingStructured.clear()
  container = document.createElement('div'); document.body.append(container); root = createClientUiRoot(container)
  vi.spyOn(api.files, 'write'); vi.spyOn(api.files, 'readPreview'); vi.spyOn(api.files, 'observe').mockResolvedValue(undefined); vi.spyOn(api.files, 'unobserve').mockResolvedValue(undefined)
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); useAppStore.setState(initial, true); vi.restoreAllMocks(); vi.unstubAllGlobals() })
async function settle() { await act(async () => { await vi.dynamicImportSettled(); await new Promise(resolve => setTimeout(resolve, 10)) }) }
async function check(assertion: () => void) { for (let attempt = 0; attempt < 100; attempt++) { try { assertion(); return } catch { await settle() } }; assertion() }
async function click(text: string) { const button = [...container.querySelectorAll('button')].find(item => item.textContent === text)!; expect(button).toBeDefined(); await act(async () => button.click()); await settle() }
describe('File format integration keeps original current draft', () => {
  it('retains structured reading between two original File Regions through a same-draft reparse', async () => {
    const path = 'records.jsonl', id = fileTabId('workspace', path), key = documentKey('workspace', path)
    const source: FileWorkbenchSurface = { regionId: initialWorkbenchRegionId(id), workspaceId: 'workspace', path, kind: 'file' }
    const preview = { ...source, regionId: 'structured-reading-region' }
    const tab = addWorkbenchRegion(createWorkbenchTab(id, source), source.regionId, 'right', preview)
    const content = (label: string, count = 60, lastKey = 'details') => Array.from({ length: count }, (_, index) =>
      JSON.stringify({ record: index + 1, [index === 59 ? lastKey : 'details']: { label: index === 59 ? label : 'same' } })).join('\n')
    const original = { path, content: content('original'), revision: 'structured-original-revision' }
    useAppStore.setState({ config: composerConfig, tabs: { [id]: tab }, layouts: { workspace: createWorkspaceLayout('group', [id]) },
      activeWorkspaceId: 'workspace', mainSurface: 'workbench', documents: { [key]: original }, dirtyDocuments: {}, documentIssues: {},
      editorRegionModes: {}, documentGenerations: {}, savingDocuments: {} })
    const render = (surface: FileWorkbenchSurface) => act(async () => root.render(<>
      <section data-reading-source><FileSurfaceView tabId={id} surface={source} /></section>
      <section data-reading-preview><FileSurfaceView tabId={id} surface={surface} /></section>
    </>))
    await render(preview)
    const reader = () => container.querySelector('[data-reading-preview]')!
    const page = () => reader().querySelector('[aria-label="Record pages"] output')?.textContent
    const mode = () => reader().querySelector('[aria-label="Record view"] [aria-pressed=true]')?.textContent
    const action = async (label: string) => {
      const target = [...reader().querySelectorAll('button')].find(button => button.getAttribute('aria-label') === label || button.textContent === label)
      expect(target).toBeDefined()
      await act(async () => target!.click())
      await settle()
    }
    const branch = (name = 'details') => [...reader().querySelectorAll<HTMLDetailsElement>('.structured-preview__record:last-child details')]
      .find(node => node.firstElementChild?.querySelector('.json-key')?.textContent === name + ': ')
    const readDraft = async (draft: string, hold = false) => {
      heldContent = hold ? draft : undefined
      await act(async () => useAppStore.getState().updateDocument(id, draft, source.regionId))
      if (hold) {
        await check(() => expect(pendingStructured.has(draft)).toBe(true))
        expect(reader().textContent).toContain('Reading structured data')
        expect(reader().querySelector('.structured-preview__record,table')).toBeNull()
        await act(async () => pendingStructured.get(draft)!())
      }
      await check(() => expect(reader().querySelector('[aria-label="Record pages"]')).not.toBeNull())
      expect(container.querySelector<HTMLTextAreaElement>('[data-reading-source] textarea')?.value).toBe(draft)
    }
    await check(() => expect(reader().querySelector('textarea')).not.toBeNull())
    await action('Preview')
    await check(() => expect(page()).toBe('1 / 2'))
    await action('Next record page')
    await act(async () => { branch()!.open = true; branch()!.dispatchEvent(new Event('toggle')) })
    expect(reader().textContent).toContain('original')
    await action('Table')
    expect(page()).toBe('2 / 2')
    await readDraft(content('after parsing'), true)
    expect(mode()).toBe('Table')
    expect(page()).toBe('2 / 2')
    await action('Tree')
    expect(branch()?.open).toBe(true)
    expect(reader().textContent).toContain('after parsing')
    await readDraft(content('replacement', 60, 'new-details'), true)
    expect(branch()).toBeUndefined()
    expect(branch('new-details')?.open).toBe(false)
    await readDraft(content('reintroduced'))
    expect(page()).toBe('2 / 2')
    expect(branch()?.open).toBe(false)
    await readDraft(content('shorter', 15))
    expect(page()).toBe('1 / 1')
    await readDraft(content('final'))
    expect(page()).toBe('1 / 2')

    const other = { ...preview, path: 'another.jsonl' }
    const otherKey = documentKey(other.workspaceId, other.path)
    const beforeSwitch = useAppStore.getState()
    expect(beforeSwitch.tabs[id]?.regions[preview.regionId]).toBe(preview)
    expect(beforeSwitch.tabs[id]?.regions[source.regionId]).toBe(source)
    const draft = beforeSwitch.documents[key]
    expect(draft).toMatchObject({ content: content('final'), revision: original.revision })
    expect(beforeSwitch.dirtyDocuments[key]).toBe(true)
    await action('Table')
    await action('Next record page')
    await act(async () => useAppStore.setState(state => ({
      tabs: { ...state.tabs, [id]: { ...tab, regions: { ...tab.regions, [other.regionId]: other } } },
      documents: { ...state.documents, [otherKey]: { path: other.path, content: content('independent'), revision: 'other-revision' } }
    })))
    await render(other)
    if (reader().querySelector('textarea')) await action('Preview')
    await check(() => expect(page()).toBe('1 / 2'))
    expect(mode()).toBe('Tree')
    expect(useAppStore.getState().documents[key]).toBe(draft)
    expect(useAppStore.getState().dirtyDocuments[key]).toBe(true)
    expect(api.files.write).not.toHaveBeenCalled()
    expect(api.files.readPreview).not.toHaveBeenCalled()
  })

  it.each([
    ['records.jsonl', '{"name":"current-draft"}\n{bad}\nfalse', 'current-draft', 'Line 2, column'],
    ['settings.yaml', 'name: current-draft\n---\nname: second', 'current-draft', '2 documents'],
    ['settings.toml', 'name = "current-draft"\ncount = 9223372036854775807', 'current-draft', '9223372036854775807'],
    ['analysis.ipynb', JSON.stringify({ nbformat: 4, nbformat_minor: 5, metadata: {}, cells: [{ cell_type: 'raw', metadata: {}, source: 'current-draft' }] }), 'current-draft', 'raw']
  ])('routes %s through actual source/preview consumers and releases hidden work without saving', async (path, draft, expected, detail) => {
    const id = fileTabId('workspace', path), file: FileWorkbenchSurface = { regionId: initialWorkbenchRegionId(id), workspaceId: 'workspace', path, kind: 'file' }, tab = createWorkbenchTab(id, file), key = documentKey('workspace', path)
    useAppStore.setState({ config: composerConfig, tabs: { [id]: tab }, layouts: { workspace: createWorkspaceLayout('group', [id]) }, activeWorkspaceId: 'workspace', mainSurface: 'workbench', documents: { [key]: { path, content: 'original source', revision: 'native-original' } }, dirtyDocuments: {}, documentIssues: {}, editorRegionModes: {}, documentGenerations: {}, savingDocuments: {} })
    await act(async () => root.render(<FileSurfaceView tabId={id} surface={file} />)); await settle()
    await check(() => expect(container.querySelector('textarea')).not.toBeNull())
    const modelPath = container.querySelector('textarea')?.dataset.monacoPath; expect(modelPath).toBeTruthy(); expect(workers).toHaveLength(0)
    await act(async () => useAppStore.getState().updateDocument(id, draft, file.regionId)); await click('Preview')
    await check(() => { expect(container.textContent).toContain(expected); expect(container.textContent).toContain(detail) })
    expect(workers).toHaveLength(1); expect(workers[0]?.url.pathname).toContain(path.endsWith('.ipynb') ? 'data-notebook.worker.ts' : 'data-structured.worker.ts')
    const archive = process.env.EDITOR_EXTENSION_ARCHIVE
    if (archive && path.endsWith('.ipynb')) expect(workers[0]?.url.pathname).toContain(archive + '/src/engines/')
    expect(useAppStore.getState().tabs[id]?.regions[file.regionId]).toBe(file); expect(useAppStore.getState().documents[key]).toMatchObject({ content: draft, revision: 'native-original' }); expect(useAppStore.getState().dirtyDocuments[key]).toBe(true)
    await click('Source'); expect(container.querySelector('textarea')?.value).toBe(draft); expect(container.querySelector('textarea')?.dataset.monacoPath).toBe(modelPath); expect(workers[0]?.terminate).toHaveBeenCalled()
    await click('Preview'); await check(() => expect(workers).toHaveLength(2)); await act(async () => root.render(<FileSurfaceView tabId={id} surface={file} visible={false} />)); await settle()
    expect(workers[1]?.terminate).toHaveBeenCalled(); expect(container.querySelector('.notebook-preview,.file-data-preview')).toBeNull(); expect(api.files.write).not.toHaveBeenCalled(); expect(api.files.readPreview).not.toHaveBeenCalled()
  })

  it.each([
    { path: 'sample.csv', draft: 'Name;Value\n"Ada";001\n"Bo";002', initial: 'auto', recovery: ';' },
    { path: 'sample.tsv', draft: 'Name,Value\n"Ada",001\n"Bo",002', initial: '\t', recovery: ',' }
  ])('recovers $path in the same table preview without writing the original draft', async ({ path, draft, initial, recovery }) => {
    const id = fileTabId('workspace', path)
    const file: FileWorkbenchSurface = { regionId: initialWorkbenchRegionId(id), workspaceId: 'workspace', path, kind: 'file' }
    const key = documentKey('workspace', path)
    useAppStore.setState({
      config: composerConfig, tabs: { [id]: createWorkbenchTab(id, file) }, layouts: { workspace: createWorkspaceLayout('group', [id]) },
      activeWorkspaceId: 'workspace', mainSurface: 'workbench', documents: { [key]: { path, content: 'saved source', revision: 'native-original' } },
      dirtyDocuments: {}, documentIssues: {}, editorRegionModes: {}, documentGenerations: {}, savingDocuments: {}
    })
    await act(async () => root.render(<FileSurfaceView tabId={id} surface={file} />))
    await check(() => expect(container.querySelector('textarea')).not.toBeNull())
    await act(async () => useAppStore.getState().updateDocument(id, draft, file.regionId))
    const original = useAppStore.getState().documents[key]
    await click('Preview')

    const selector = 'select[aria-label="Table separator"]'
    await check(() => {
      if (initial === 'auto') expect(container.querySelector('table')).not.toBeNull()
      else expect(container.querySelector('[role="alert"]')?.textContent).toContain('Trailing quote')
    })
    const select = container.querySelector<HTMLSelectElement>(selector)!
    expect(select?.value).toBe(initial)
    select.focus()
    const choose = async (value: string) => {
      await act(async () => {
        select.value = value
        select.dispatchEvent(new Event('change', { bubbles: true }))
      })
    }
    if (initial === 'auto') await choose(',')
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Trailing quote')
    expect(container.querySelector('table')).toBeNull()
    expect(container.querySelector(selector)).toBe(select)
    expect(select.value).toBe(initial === 'auto' ? ',' : initial)
    expect(document.activeElement).toBe(select)

    await choose(recovery)
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect([...container.querySelectorAll('td')].map(cell => cell.textContent)).toEqual(['Ada', '001', 'Bo', '002'])
    expect(container.querySelector(selector)).toBe(select)
    expect(document.activeElement).toBe(select)
    expect(useAppStore.getState().documents[key]).toBe(original)
    expect(useAppStore.getState().dirtyDocuments[key]).toBe(true)
    expect(useAppStore.getState().tabs[id]?.regions[file.regionId]).toBe(file)
    expect(api.files.write).not.toHaveBeenCalled()
    expect(api.files.readPreview).not.toHaveBeenCalled()
    await click('Source')
    expect(container.querySelector('textarea')?.value).toBe(draft)
  })
})
