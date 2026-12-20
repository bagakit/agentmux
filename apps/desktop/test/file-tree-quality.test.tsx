const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { installFileTreeGeometry } from './helpers/file-tree-geometry'

const { readDirectory, refreshGit } = vi.hoisted(() => ({ readDirectory: vi.fn(), refreshGit: vi.fn(async () => true) }))
vi.mock('../src/renderer/src/lib/api', () => ({ api: { files: { readDirectory } } }))
vi.mock('../src/renderer/src/hooks/useGitStatus', () => ({ useGitStatus: () => ({ status: null, refresh: refreshGit }) }))
// Run the browser's original panel effects and keyboard registration in the DOM fixture.
vi.mock('react-resizable-panels', async () => vi.importActual<typeof import('react-resizable-panels')>(
  '../node_modules/react-resizable-panels/dist/react-resizable-panels.browser.development.esm.js'
))

import { FileExplorer } from '../src/renderer/src/components/FileExplorer'
import { WorkspaceFilesFrame } from '../src/renderer/src/components/WorkspaceFilesFrame'
import { useAppStore } from '../src/renderer/src/store'
import { CONFIG_VERSION, type AppConfig } from '../src/shared/contracts'
import { createSingleFileExplorerSelection } from '../src/renderer/src/lib/file-explorer-selection'
import { contentSlotPresentation } from '../src/renderer/src/lib/surface-tool-dock'

const initialStore = useAppStore.getState()
const workspace = { id: 'tree-quality', name: 'Project', hostId: 'local', path: _hygiene_fixturePath("repo"), kind: 'folder' as const }
const config: AppConfig = { version: CONFIG_VERSION, hosts: [{ id: 'local', label: 'Local', kind: 'local' }],
  executors: {}, workspaces: [workspace], appearance: { terminalTheme: 'graphite' },
  browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } } }
const entries = Array.from({ length: 1500 }, (_, index) => ({ name: `item-${String(index).padStart(4, '0')}.txt`,
  path: `item-${String(index).padStart(4, '0')}.txt`, isDirectory: false, isSymlink: false }))
let host: HTMLDivElement, root: Root
const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
async function settle() { await act(async () => { await nextFrame(); await nextFrame() }) }
function tree() { return host.querySelector<HTMLElement>('[role="tree"]')! }
function row(path: string) { return host.querySelector<HTMLElement>(`[data-tree-path="${CSS.escape(path)}"]`) }
async function key(target: HTMLElement, value: string, options: KeyboardEventInit = {}) {
  await act(async () => target.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true, ...options })))
  await settle()
}
async function scroll(top: number) {
  await act(async () => { tree().scrollTop = top; tree().dispatchEvent(new Event('scroll')) })
  await settle()
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  installFileTreeGeometry()
  readDirectory.mockResolvedValue(entries)
  useAppStore.setState({ ...initialStore, config, activeWorkspaceId: workspace.id, loading: false,
    sessions: [], tabs: {}, layouts: {}, fileExplorerStates: {}, workspaceFileRevisions: {},
    lastActiveFileByWorkspace: {}, dirtyDocuments: { retained: true }, agentComposerDrafts: { original: 'Keep draft' } }, true)
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove(); document.body.replaceChildren(); useAppStore.setState(initialStore, true)
  vi.restoreAllMocks(); vi.clearAllMocks()
})
async function mount() { await act(async () => root.render(<FileExplorer />)); await settle() }

async function showExplorer(active: boolean) {
  await act(async () => root.render(
    <div hidden={!active}>
      <WorkspaceFilesFrame workspace={workspace} visible={active} presentation={contentSlotPresentation(false)} title={workspace.name} explorer={{}}>
        <div>Workspace content</div>
      </WorkspaceFilesFrame>
    </div>
  ))
  await settle()
}

describe('actual FileExplorer visible window', () => {
  it('registers the original Files split handle only while its panel is visible', async () => {
    const computedStyle = window.getComputedStyle.bind(window)
    const panelDirectionReads: Element[] = []
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudoElement) => {
      const style = computedStyle(element, pseudoElement)
      if (!element.matches('.workspace-tools-split')) return style
      return new Proxy(style, { get(target, property) {
        if (property !== 'getPropertyValue') return Reflect.get(target, property, target)
        return (name: string) => {
          if (name === 'direction') panelDirectionReads.push(element)
          return target.getPropertyValue(name)
        }
      } })
    })
    const directionReads = (group: HTMLElement) => panelDirectionReads.filter(element => element === group).length
    const handle = () => host.querySelector<HTMLElement>('.workspace-tools-resize-handle')
    const down = async (separator: HTMLElement) => {
      const event = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
      await act(async () => separator.dispatchEvent(event))
      return event.defaultPrevented
    }

    await showExplorer(false)
    const separator = handle()!
    const group = separator.closest<HTMLElement>('.workspace-tools-split')!
    const panels = () => [...group.querySelectorAll<HTMLElement>('[data-panel]')]
    const [files, content] = panels()
    const sizes = () => panels().map(panel => panel.dataset.panelSize)
    expect(panels()).toHaveLength(2)
    expect(directionReads(group)).toBe(0)
    expect(separator.dataset.panelResizeHandleEnabled).toBe('false')
    expect(await down(separator)).toBe(false)

    await showExplorer(true)
    expect(handle()).toBe(separator)
    expect(directionReads(group)).toBeGreaterThan(0)
    expect(separator.dataset.panelResizeHandleEnabled).toBe('true')
    const before = sizes()
    expect(await down(separator)).toBe(true)
    const resized = sizes()
    expect(resized).not.toEqual(before)

    const reads = directionReads(group)
    await showExplorer(false)
    expect(handle()).toBe(separator)
    expect(await down(separator)).toBe(false)
    expect(directionReads(group)).toBe(reads)
    expect(sizes()).toEqual(resized)
    await showExplorer(true)
    expect(handle()).toBe(separator)
    expect(panels()[0]).toBe(files)
    expect(panels()[1]).toBe(content)
    expect(sizes()).toEqual(resized)
    expect(await down(separator)).toBe(true)

    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Hide file tree"]')!.click())
    expect(handle()).toBeNull()
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Show file tree"]')!.click())
    expect(handle()).not.toBeNull()
    expect(await down(handle()!)).toBe(true)
  })

  it('waits for a visible file tree before reading or observing its geometry', async () => {
    const viewportWidth = vi.mocked(Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')!.get!)
    const readPrefix = vi.spyOn(HTMLElement.prototype, 'getClientRects')
    const observe = vi.spyOn(ResizeObserver.prototype, 'observe')
    const unobserve = vi.spyOn(ResizeObserver.prototype, 'unobserve')
    const disconnect = vi.spyOn(ResizeObserver.prototype, 'disconnect')
    await showExplorer(false)
    const original = tree()
    const prefix = original.querySelector('.file-tree__prefix')!
    const rows = original.querySelector('.file-tree__rows')!
    expect(viewportWidth.mock.contexts.includes(original), 'hidden scrollport width read').toBe(false)
    expect(readPrefix.mock.contexts.includes(rows), 'hidden prefix geometry read').toBe(false)
    expect(observe.mock.calls.map(([target]) => target)).not.toContain(original)
    expect(observe.mock.calls.map(([target]) => target)).not.toContain(prefix)

    await showExplorer(true)
    expect(tree()).toBe(original)
    expect(viewportWidth.mock.contexts).toContain(original)
    expect(readPrefix.mock.contexts).toContain(rows)
    const prefixObserver = observe.mock.contexts[observe.mock.calls.findIndex(([target]) => target === prefix)]
    const scrollportObserver = observe.mock.contexts.find((observer, index) => observer !== prefixObserver && observe.mock.calls[index]?.[0] === original)
    expect(scrollportObserver).toBeDefined()
    expect(prefixObserver).toBeDefined()

    await showExplorer(false)
    expect(disconnect.mock.contexts.includes(scrollportObserver) || unobserve.mock.calls.some(([target], index) =>
      target === original && unobserve.mock.contexts[index] === scrollportObserver)).toBe(true)
    expect(disconnect.mock.contexts).toContain(prefixObserver)
  })

  it('consumes an original file reveal once and preserves later reading when the tree becomes active again', async () => {
    useAppStore.setState({ lastActiveFileByWorkspace: { [workspace.id]: entries[100]!.path } })
    await showExplorer(true)
    expect(tree().scrollTop).toBeGreaterThan(0)
    await scroll(12000)
    await act(async () => row(entries[504]!.path)!.focus())
    await key(row(entries[504]!.path)!, 'ArrowDown')
    const selectedPath = entries[505]!.path
    const selectedRow = row(selectedPath)!
    expect(selectedRow.getAttribute('aria-selected')).toBe('true')
    const original = tree(), top = original.scrollTop
    const originalCount = original.querySelectorAll('[data-tree-path]').length
    await showExplorer(false)
    expect(tree()).toBe(original)
    expect(row(selectedPath) === selectedRow, 'hide keeps the mounted selected row').toBe(true)
    Object.defineProperty(original, 'offsetHeight', { configurable: true, value: 480 })
    await showExplorer(true)
    expect(tree()).toBe(original)
    expect(tree().scrollTop).toBe(top)
    expect(row(selectedPath)).toBe(selectedRow)
    expect(selectedRow.getAttribute('aria-selected')).toBe('true')
    expect(useAppStore.getState().fileExplorerStates[workspace.id]!.selection.activePath).toBe(selectedPath)
    expect(original.querySelectorAll('[data-tree-path]').length).toBeGreaterThan(originalCount)
  })

  it('renders a bounded window of 1500 original paths and moves keyboard focus to an off-window item before opening its menu', async () => {
    const before = useAppStore.getState()
    await mount()
    const mounted = host.querySelectorAll('[data-tree-path]')
    expect(mounted.length).toBeGreaterThan(0)
    expect(mounted.length).toBeLessThan(40)
    expect(readDirectory).toHaveBeenCalledExactlyOnceWith(workspace.id, '')
    await act(async () => { row(entries[0]!.path)!.focus() })
    await key(row(entries[0]!.path)!, 'End')
    const last = entries.at(-1)!.path
    expect(row(last), 'keyboard destination must mount through the real projection').not.toBeNull()
    expect(document.activeElement).toBe(row(last))
    expect(tree().scrollTop).toBeGreaterThan(30000)
    expect(host.querySelectorAll('[data-tree-path]').length).toBeLessThan(40)
    await key(row(last)!, 'F10', { shiftKey: true })
    const menuItems = [...document.querySelectorAll('[role="menuitem"]')]
    expect(menuItems.length).toBeGreaterThan(0)
    expect(menuItems.some(item => item.textContent?.startsWith('Rename'))).toBe(true)
    const menuRow = row(last)
    await scroll(0)
    expect(row(last)).toBe(menuRow)
    expect(document.querySelectorAll('[role="menuitem"]').length).toBeGreaterThan(0)
    expect(useAppStore.getState().sessions).toBe(before.sessions)
    expect(useAppStore.getState().tabs).toBe(before.tabs)
    expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
    expect(useAppStore.getState().dirtyDocuments).toBe(before.dirtyDocuments)
  })

  it('keeps the same rename input and its draft mounted when it leaves the visible window', async () => {
    const rename = vi.fn(async () => { throw new Error('Original rename failed') })
    useAppStore.setState({ renamePath: rename })
    await mount()
    await act(async () => row(entries[0]!.path)!.focus())
    await key(row(entries[0]!.path)!, 'End')
    const path = entries.at(-1)!.path
    await key(row(path)!, 'F2')
    const input = host.querySelector<HTMLInputElement>(`[aria-label="Rename ${path}"]`)!
    expect(input).not.toBeNull()
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'my-draft.txt')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await scroll(0)
    expect(host.querySelector(`[aria-label="Rename ${path}"]`)).toBe(input)
    expect(input.value).toBe('my-draft.txt')
    expect(host.querySelectorAll('[data-tree-path]').length).toBeLessThan(40)
    await key(input, 'Enter')
    expect(rename).toHaveBeenCalledExactlyOnceWith(path, 'my-draft.txt', workspace.id, undefined)
    expect(host.querySelector(`[aria-label="Rename ${path}"]`)).toBe(input)
    expect(input.value).toBe('my-draft.txt')
    expect(host.textContent).toContain('Original rename failed')
    const wrapper = input.closest<HTMLElement>('.file-tree__virtual-row')!
    expect(wrapper.offsetHeight).toBeGreaterThan(24)
  })

  it('reveals a create field below an off-window directory and preserves it while scrolling elsewhere', async () => {
    const paths = entries.map((entry, index) => index === 1499 ? { ...entry, path: 'last-folder', name: 'last-folder', isDirectory: true } : entry)
    readDirectory.mockImplementation(async (_id, path) => path === '' ? paths : [])
    const create = vi.fn(async () => workspace.id)
    const open = vi.fn(async () => true)
    useAppStore.setState({ createPath: create, openFile: open })
    await mount()
    await act(async () => row(paths[0]!.path)!.focus())
    await key(row(paths[0]!.path)!, 'End')
    await act(async () => host.querySelector<HTMLButtonElement>('[title="New file"]')!.click())
    await settle()
    const input = host.querySelector<HTMLInputElement>('[aria-label="New file name"]')!
    expect(input).not.toBeNull()
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'created.txt')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await scroll(0)
    expect(host.querySelector('[aria-label="New file name"]')).toBe(input)
    expect(input.value).toBe('created.txt')
    await key(input, 'Enter')
    expect(create).toHaveBeenCalledExactlyOnceWith({ path: 'last-folder/created.txt', kind: 'file' }, workspace.id, undefined)
    expect(readDirectory.mock.calls.some(([, path]) => path === 'last-folder')).toBe(true)
  })

  it('retains original rows and provides retry when a refreshed root fails', async () => {
    await mount()
    const before = useAppStore.getState()
    readDirectory.mockRejectedValueOnce(new Error('Original directory unavailable'))
    await act(async () => host.querySelector<HTMLButtonElement>('[title="Refresh explorer"]')!.click())
    expect(host.textContent).toContain('Original directory unavailable')
    expect(host.querySelectorAll('[data-tree-path]').length).toBeGreaterThan(0)
    const retry = [...host.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Retry')!
    expect(retry).toBeDefined()
    await act(async () => retry.click())
    expect(host.textContent).not.toContain('Original directory unavailable')
    expect(host.querySelectorAll('[data-tree-path]').length).toBeGreaterThan(0)
    expect(useAppStore.getState().sessions).toBe(before.sessions)
    expect(useAppStore.getState().tabs).toBe(before.tabs)
  })

  it('opens the exact selected path menu even after scrolling that path out of view', async () => {
    await mount()
    const path = entries.at(-1)!.path
    await act(async () => useAppStore.getState().updateFileExplorerState(workspace.id, current => ({ ...current,
      selection: createSingleFileExplorerSelection(path) })))
    expect(row(path)).toBeNull()
    await act(async () => tree().focus())
    await key(tree(), 'F10', { shiftKey: true })
    expect(row(path)).not.toBeNull()
    expect(useAppStore.getState().fileExplorerStates[workspace.id]!.selection.activePath).toBe(path)
    expect(document.querySelectorAll('[role="menuitem"]').length).toBeGreaterThan(0)
  })

  it('keeps the real pointer drag source mounted across the window and drops through the original single-item Move owner', async () => {
    const paths = entries.map((entry, index) => index === 1499 ? { ...entry, path: 'last-folder', name: 'last-folder', isDirectory: true } : entry)
    readDirectory.mockImplementation(async (_id, path) => path === '' ? paths : [])
    const move = vi.fn(async () => {})
    useAppStore.setState({ renamePath: move })
    await mount()
    const source = row(paths[0]!.path)!
    const pointer = (type: string, x: number, y: number) => new PointerEvent(type, {
      bubbles: true, cancelable: true, isPrimary: true, button: 0, pointerId: 1, clientX: x, clientY: y
    })
    await act(async () => source.dispatchEvent(pointer('pointerdown', 100, 36)))
    await act(async () => document.dispatchEvent(pointer('pointermove', 115, 50)))
    await settle()
    expect(host.querySelector('.tree-row--dragging'), 'production PointerSensor must activate').toBe(source)
    await scroll(35880)
    expect(row(paths[0]!.path)).toBe(source)
    const destination = row('last-folder')!
    expect(destination, 'drop target must be a real newly mounted row').not.toBeNull()
    const targetY = destination.getBoundingClientRect().top + 12
    await act(async () => document.dispatchEvent(pointer('pointermove', 100, targetY)))
    await settle()
    await act(async () => document.dispatchEvent(pointer('pointerup', 100, targetY)))
    expect(move).toHaveBeenCalledExactlyOnceWith(paths[0]!.path, `last-folder/${paths[0]!.path}`, workspace.id)
    expect(useAppStore.getState().fileExplorerStates[workspace.id]!.selection.selectedPaths).toEqual(new Set([paths[0]!.path]))
  })
})
