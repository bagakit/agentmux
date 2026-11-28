// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
vi.hoisted(() => vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true))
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
    find('[data-cli-search]').dispatchEvent(new KeyboardEvent('keydown', { key, isComposing, bubbles: true }))
  })
}
async function click(selector: string) {
  await act(async () => find<HTMLButtonElement>(selector).click())
}
async function toggle() {
  const button = find('.documentation-switch')
  await act(async () => { button.focus(); button.click() })
}
async function open() {
  const catalog = vi.spyOn(api.ui, 'readCliCatalog').mockImplementation(readCliCatalog)
  const help = vi.spyOn(api.ui, 'readCliHelp').mockImplementation(readCliHelp)
  await dom.render(<DocumentationTestOwner><WindowUtilityBar /></DocumentationTestOwner>)
  await act(async () => {
    const opener = find('[data-documentation-open]')
    opener.focus()
    opener.click()
  })
  await act(() => vi.dynamicImportSettled())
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
  expect(document.activeElement).toBe(find('[data-cli-search]'))
  await key('ArrowDown')
  expect(find('[aria-selected=true][role=option]').getAttribute('aria-posinset')).toBe('2')
  await key('ArrowUp')
  await key('Enter')
  expect(document.activeElement).toBe(find('.cli-ref__preview'))
  const child = find('.cli-ref__children code').textContent
  await click('.cli-ref__children button')
  expect(find('.cli-ref__preview h3').textContent).toBe('amux storage restore ' + child)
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
