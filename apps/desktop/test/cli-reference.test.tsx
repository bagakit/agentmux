// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, onTestFinished, vi } from 'vitest'
vi.hoisted(() => vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true))
import * as deferred from '../src/renderer/src/hooks/useDeferredSurface'
import { readCliCatalog, readCliHelp } from '../src/main/cli-reference'
import { WindowUtilityBar } from '../src/renderer/src/components/WindowUtilityBar'
import { api } from '../src/renderer/src/lib/api'
import { composerDOM } from './helpers/composer-dom-fixture'
import { DocumentationTestOwner } from './helpers/documentation-owner'

const dom = composerDOM()
function find<T extends HTMLElement = HTMLElement>(selector: string) {
  const element = document.querySelector<T>(selector)
  expect(element, selector).not.toBeNull()
  return element!
}
async function type(value: string, selector = '[data-cli-search]') {
  const input = find<HTMLInputElement>(selector)
  await act(async () => {
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function key(key: string, isComposing = false) {
  await act(async () => {
    const event = new KeyboardEvent('keydown', { key, isComposing, bubbles: true })
    if (key === 'Enter') Object.defineProperty(event, 'keyCode', { value: 13 })
    find('[data-cli-search]').dispatchEvent(event)
  })
}
async function click(selector: string) {
  await act(async () => find<HTMLButtonElement>(selector).click())
}
async function toggle() {
  const button = find('.documentation-switch')
  await act(async () => { button.focus(); button.click() })
}
async function openDocument() {
  await dom.render(<DocumentationTestOwner><WindowUtilityBar /></DocumentationTestOwner>)
  await act(async () => {
    const opener = find('[data-documentation-open]')
    opener.focus()
    opener.click()
  })
  await act(() => vi.dynamicImportSettled())
}
async function open() {
  const catalog = vi.spyOn(api.ui, 'readCliCatalog').mockImplementation(readCliCatalog)
  const help = vi.spyOn(api.ui, 'readCliHelp').mockImplementation(readCliHelp)
  await openDocument()
  expect(document.querySelector('[data-documentation-search]')).not.toBeNull()
  expect(catalog).not.toHaveBeenCalled()
  expect(help).not.toHaveBeenCalled()
  return { catalog, help }
}

it('opens from the real document, copies Core help without executing, and preserves the protocol reader', async () => {
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const writes = [vi.spyOn(api.sessions, 'submitPrompt'), vi.spyOn(api.config, 'save'), vi.spyOn(api.ui, 'openObjectLink')]
  const { catalog, help } = await open()
  await type('msg', '[data-documentation-search]')
  await toggle()
  await act(() => vi.dynamicImportSettled())
  expect(document.activeElement).toBe(find('[data-cli-search]'))
  await vi.waitFor(() => expect(help).toHaveBeenCalledTimes(1))
  await type('amux --help storage restore inspect')
  expect(find('.cli-ref__preview h3').textContent).toBe('amux storage restore inspect')
  expect(help).toHaveBeenLastCalledWith('storage.restore.inspect', false)
  const usage = find('.cli-ref__syntax pre').textContent
  expect(usage).toContain('--operation ')
  expect(usage).not.toContain('--operation-id')
  await click('[aria-label="Copy syntax"]')
  expect(copy).toHaveBeenLastCalledWith(usage)
  await click('[aria-label="Copy help command"]')
  expect(copy).toHaveBeenLastCalledWith('amux --help storage restore inspect')
  await click('.cli-ref__kind button')
  expect(help).toHaveBeenLastCalledWith('storage.restore.inspect', true)
  const full = await readCliHelp('storage.restore.inspect', true)
  expect(full).toContain('Usage: ' + usage)
  expect(find('.cli-ref__notes').textContent).toBe(full)
  await click('[aria-label="Copy help command"]')
  expect(copy).toHaveBeenLastCalledWith('amux --help --full storage restore inspect')
  expect(catalog).toHaveBeenCalledTimes(1)
  await toggle()
  expect(find<HTMLInputElement>('[data-documentation-search]').value).toBe('msg')
  expect(document.activeElement).toBe(find('[data-documentation-search]'))
  await click('[aria-label="Close documentation"]')
  await vi.waitFor(() => expect(document.activeElement).toBe(find('[data-documentation-open]')))
  for (const write of writes) expect(write).not.toHaveBeenCalled()
}, 20_000)

it('bounds the initial result list and navigates with IME, keys and linked children without reading every manual', async () => {
  const { catalog, help } = await open()
  await toggle()
  await act(() => vi.dynamicImportSettled())
  await type('a')
  expect(document.querySelectorAll('.cli-ref__list [role=option]')).toHaveLength(40)
  await click('.cli-ref__results > button')
  expect(document.querySelectorAll('.cli-ref__list [role=option]')).toHaveLength(80)
  expect(help.mock.calls.length).toBeLessThanOrEqual(2)
  await type('storage.restore')
  expect(find('.cli-ref__preview h3').textContent).toBe('amux storage restore')
  await key('Enter', true)
  await key('Enter') // The same IME commit can redispatch one unmarked Enter.
  expect(document.activeElement).toBe(find('[data-cli-search]'))
  await key('ArrowDown')
  expect(find('[aria-selected=true][role=option]').getAttribute('aria-posinset')).toBe('2')
  await key('ArrowUp')
  await key('Enter')
  expect(document.activeElement).toBe(find('.cli-ref__preview'))
  const child = find('.cli-ref__children code').textContent
  await click('.cli-ref__children button')
  expect(find('.cli-ref__preview h3').textContent).toBe('amux storage restore ' + child)
  expect(find<HTMLInputElement>('[data-cli-search]').value).toBe('storage.restore')
  await click('.cli-ref__list [aria-selected=true]')
  expect(find('.cli-ref__preview h3').textContent).toBe('amux storage restore')
  await type('agent open --input-epoch')
  expect(find('.cli-ref__preview h3').textContent).toBe('amux agent open')
  await type('no-match-zxyzz')
  expect(document.querySelector('.cli-ref__preview')).toBeNull()
  await click('[aria-label="Clear command search"]')
  expect(find<HTMLInputElement>('[data-cli-search]').value).toBe('')
  expect(catalog).toHaveBeenCalledTimes(1)
})

it('keeps lookup usable on read errors and discards stale replies after selection changes', async () => {
  const { catalog, help } = await open()
  catalog.mockRejectedValueOnce(new Error('offline'))
  await toggle()
  await click('.cli-ref [role=alert] button')
  await act(() => vi.dynamicImportSettled())
  let resolve!: (text: string) => void
  help.mockImplementationOnce(() => new Promise(accept => { resolve = accept }))
  await type('agent.open')
  help.mockRejectedValueOnce(new Error('read failed'))
  await type('storage.restore.inspect')
  expect(find('.cli-ref__syntax pre').textContent).toContain('--operation ')
  await click('.cli-ref [role=alert] button')
  await act(async () => resolve('stale reply'))
  expect(find('.cli-ref__notes').textContent).toBe(await readCliHelp('storage.restore.inspect', false))
})

it('prioritizes exact flags and copies the command even when it needs no arguments', async () => {
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  await open()
  await toggle()
  await act(() => vi.dynamicImportSettled())
  await type('storage --operation')
  expect(find('.cli-ref__syntax pre').textContent).toMatch(/--operation\s/u)
  await type('storage --operat')
  expect(find('.cli-ref__syntax pre').textContent).toContain('--operation')
  await type('amux whoami')
  expect(find('.cli-ref__syntax pre').textContent).toBe('amux whoami')
  await click('[aria-label="Copy syntax"]')
  expect(copy).toHaveBeenLastCalledWith('amux whoami')
  await type('storage.restore')
  expect(find('.cli-ref__preview h3').textContent).toBe('amux storage restore')
  expect(document.querySelector('[aria-label="Copy syntax"]')).toBeNull()
})

it('keeps the original page and cursor through narrow child navigation, reading only visible details', async () => {
  const { catalog, help } = await open()
  let width = 390
  let resize!: () => void
  const bounds = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('cli-ref') ? new DOMRect(0, 0, width, 700) : bounds.call(this)
  })
  onTestFinished(() => { vi.unstubAllGlobals() })
  vi.stubGlobal('ResizeObserver', class extends ResizeObserver {
    constructor(private notify: ResizeObserverCallback) { super(notify) }
    override observe(target: Element, options?: ResizeObserverOptions) {
      if (target.classList.contains('cli-ref')) resize = () => this.notify([], this)
      else super.observe(target, options)
    }
  })
  await toggle()
  await act(() => vi.dynamicImportSettled())
  await type('a')
  await key('ArrowDown')
  await click('.cli-ref__results > button')
  const input = find<HTMLInputElement>('[data-cli-search]')
  const list = find('.cli-ref__list')
  const rows = [...list.querySelectorAll<HTMLButtonElement>('[role=option]')]
  expect(rows).toHaveLength(80)
  const group = rows.slice(1).find(row => row.querySelector('small'))
  expect(group).toBeDefined()
  expect(help).not.toHaveBeenCalled()
  expect(document.querySelector('.cli-ref__preview')).toBeNull()
  list.scrollTop = 480
  await act(async () => group!.click())
  expect(input.getAttribute('aria-expanded')).toBe('false')
  expect(input.hasAttribute('aria-activedescendant')).toBe(false)
  expect(find('.cli-ref__results').hidden).toBe(true)
  const parent = find('.cli-ref__preview h3').textContent
  const child = find('.cli-ref__children code').textContent
  await click('.cli-ref__children button')
  expect(find('.cli-ref__preview h3').textContent).toBe(parent + ' ' + child)
  expect(help).toHaveBeenCalledTimes(2)
  await click('.cli-ref__back')
  expect(document.activeElement).toBe(input)
  expect(input.value).toBe('a')
  expect(input.getAttribute('aria-expanded')).toBe('true')
  expect(input.getAttribute('aria-activedescendant')).toBe(group!.id)
  expect(find('.cli-ref__list [aria-selected=true]')).toBe(group)
  expect(find('.cli-ref__list').scrollTop).toBe(480)
  expect(list.querySelectorAll('[role=option]')).toHaveLength(80)
  expect(help).toHaveBeenCalledTimes(2)
  await act(async () => { width = 960; resize() })
  expect(find('.cli-ref__preview h3').textContent).toBe(parent)
  const disclosure = find('.cli-ref__kind button')
  await act(async () => disclosure.focus())
  await act(async () => { width = 390; resize() })
  expect(document.activeElement).toBe(disclosure)
  expect(find('.cli-ref__results').hidden).toBe(true)
  await click('.cli-ref__back')
  expect(document.querySelector('.cli-ref__preview')).toBeNull()
  await key('Enter')
  expect(find('.cli-ref__preview h3').textContent).toBe(parent)
  expect(document.activeElement).toBe(find('.cli-ref__preview'))
  expect(catalog).toHaveBeenCalledTimes(1)
})

it('retries the failed document import in the same overlay and restores search focus', async () => {
  const useSurface = deferred.useDeferredSurface
  let fail = true
  const reject = async () => { fail = false; throw new Error('document module unavailable') }
  vi.spyOn(deferred, 'useDeferredSurface').mockImplementation((kind, active, load) =>
    useSurface(kind, active, kind === 'documentation' && fail ? reject : load))
  await openDocument()
  const dialog = find('.documentation-dialog')
  await click('.documentation-guide[role=alert] button')
  await act(() => vi.dynamicImportSettled())
  expect(find('.documentation-dialog')).toBe(dialog)
  expect(document.activeElement).toBe(find('[data-documentation-search]'))
})
