// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentMarkdown, ConversationFormattedText } from '../src/components/AgentMarkdown.js'
import { ClientUiProvider, type ClientUiPlatform } from '../src/platform.js'

let host: HTMLDivElement, root: Root, resizes: (() => void)[], disconnects: ReturnType<typeof vi.fn>[]
beforeEach(() => {
  open.mockClear()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  resizes = []; disconnects = []
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private callback: IntersectionObserverCallback) {}
    observe(target: Element) { this.callback([{ target, isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver) }
    disconnect() {}
  })
  vi.stubGlobal('ResizeObserver', class {
    disconnect = vi.fn()
    constructor(callback: () => void) { resizes.push(callback); disconnects.push(this.disconnect) }
    observe() {}
  })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals() })
const content = '| Name | Link | Detail |\n| --- | --- | --- |\n| Original | [Open](https://example.com/original) | Complete original cell |'
const open = vi.fn()
async function render(visible = true) { await act(async () => root.render(<AgentMarkdown content={content} visible={visible} openHttpLink={open} />)) }

function tableControls(copyText: ClientUiPlatform['copyText'], prepareMarkdownPngCopy?: ClientUiPlatform['prepareMarkdownPngCopy']) {
  const platform: ClientUiPlatform = { copyText, ...(prepareMarkdownPngCopy && { prepareMarkdownPngCopy }), previewMarkdownPng: vi.fn(), overlayContainer: () => document.body,
    bindComposerFocus: () => () => {}, renderMessageAvatar: () => null, renderProjectIcon: () => null,
    renderProjectLabel: () => null, renderIcon: () => null }
  const show = (value: string, readOnly = false) => act(async () => root.render(<ClientUiProvider platform={platform}>
    <AgentMarkdown content={value} exportBlocks readOnly={readOnly} openHttpLink={open} />
  </ClientUiProvider>))
  const copy = () => host.querySelector<HTMLButtonElement>('[aria-label="复制 Markdown 源码"]')
  async function choose(format: string) {
    const trigger = host.querySelector<HTMLButtonElement>('[aria-label="更多复制格式"]')!
    await act(async () => { trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    const option = [...document.querySelectorAll<HTMLElement>('[role=menuitem]')].find(item => item.textContent?.includes(format))
    await act(async () => option!.click())
  }
  return { show, copy, choose, platform }
}

it('copies the original Markdown of only this table and ignores a late receipt for the previous table', async () => {
  let finish!: (ok: boolean) => void
  const copyText = vi.fn(() => new Promise<boolean>(resolve => { finish = resolve }))
  const { show, copy, platform } = tableControls(copyText)
  const original = '| **Label** |  Value | Empty |\r\n| :--- | ---: | :---: |\r\n| [Link](https://example.com) | a\\|b `c` | |'
  await show('Before\r\n\r\n' + original + '\r\n\r\nAfter')
  await act(async () => { copy()!.click(); copy()!.click() })
  expect(copyText).toHaveBeenCalledExactlyOnceWith(original, expect.any(Function))
  expect(copy()?.getAttribute('aria-busy')).toBe('true')
  expect(platform.previewMarkdownPng).not.toHaveBeenCalled()
  await show(content)
  await act(async () => finish(true))
  expect(copy()?.dataset.copyState).toBe('idle')
  await show(content, true)
  expect(copy()).toBeNull()
  expect(host.querySelector('[aria-label="Export table as PNG"]')).toBeNull()
})

it('keeps a nested table usable as standalone Markdown', async () => {
  const copyText = vi.fn(async () => true)
  const { show, copy } = tableControls(copyText)
  await show(content.split('\n').map(row => '> ' + row).join('\n'))
  await act(async () => copy()!.click())
  expect(copyText).toHaveBeenCalledExactlyOnceWith(content, expect.any(Function))
})

it('preserves spreadsheet field boundaries on request without changing the default', async () => {
  const copyText = vi.fn(async () => true)
  const { show, choose, copy } = tableControls(copyText)
  const source = '| Label | Value | Empty |\n| --- | --- | --- |\n| **[Link](https://example.com)** | a\tb"c | |'
  await show(source)
  await choose('TSV')
  expect(copyText).toHaveBeenCalledExactlyOnceWith('Label\tValue\tEmpty\nLink\t"a\tb""c"\t', expect.any(Function))
  await act(async () => copy()!.click())
  expect(copyText).toHaveBeenLastCalledWith(source, expect.any(Function))
})

it('discards a prepared image when the original table is replaced', async () => {
  let finish!: (write: () => Promise<boolean>) => void
  const write = vi.fn(async () => true)
  const prepare = vi.fn(() => new Promise<() => Promise<boolean>>(resolve => { finish = resolve }))
  const { show, choose, copy, platform } = tableControls(vi.fn(), prepare)
  await show(content)
  await choose('PNG')
  expect(copy()?.dataset.copyState).toBe('copying')
  await show(content.replace('Original', 'Updated'))
  await act(async () => finish(write))
  expect(write).not.toHaveBeenCalled()
  expect(platform.previewMarkdownPng).not.toHaveBeenCalled()
  expect(copy()?.dataset.copyState).toBe('idle')
})

it('adds native access only to an overflowing original table and retains every cell and link', async () => {
  await render()
  const scroller = host.querySelector<HTMLDivElement>('.md-table-scroll')!, table = scroller.querySelector('table')!
  Object.defineProperties(scroller, { clientWidth: { configurable: true, value: 300 }, scrollWidth: { configurable: true, value: 900 } })
  await act(async () => resizes.forEach(callback => callback()))
  expect(scroller.tabIndex).toBe(0); expect(scroller.dataset.scrollEnd).toBe('true')
  expect(table.querySelectorAll('td')).toHaveLength(3)
  expect(table.querySelectorAll('td')[2]!.textContent).toBe('Complete original cell')
  const link = table.querySelector<HTMLElement>('[role="link"]')!
  expect(link?.textContent).toBe('Open')
  await act(async () => link.click())
  expect(open).toHaveBeenCalledWith('https://example.com/original', expect.any(Object))
  await act(async () => { scroller.scrollLeft = 600; scroller.dispatchEvent(new Event('scroll')) })
  expect(scroller.dataset.scrollStart).toBe('true'); expect(scroller.dataset.scrollEnd).toBeUndefined()
  Object.defineProperty(scroller, 'scrollWidth', { configurable: true, value: 300 })
  await act(async () => resizes.forEach(callback => callback()))
  expect(scroller.hasAttribute('tabindex')).toBe(false)
  expect(scroller.hasAttribute('aria-label')).toBe(false)
  await render(false)
  expect(host.querySelector('table')).toBe(table)
  expect(host.querySelector('table [role="link"]')).toBe(link)
  expect(disconnects.every(disconnect => disconnect.mock.calls.length > 0)).toBe(true)
})

it('keeps the same table destination when switching from the conversation to a stored message', async () => {
  const original = 'https://example.com/original'
  const label = `[Open](${original})`
  const stored = vi.fn(async () => {})
  await render()
  await act(async () => host.querySelector<HTMLElement>('td [role="link"]')!.click())
  expect(open).toHaveBeenCalledExactlyOnceWith(original, expect.any(Object))
  const part = {header:['Name','Link','Detail'],rows:[['Original',label,label]],markdownColumns:[1]}
  await act(async () => root.render(<ConversationFormattedText part={part} openLink={stored} />))
  expect(host.querySelectorAll('td [role="link"]')).toHaveLength(1)
  expect(host.querySelector('td:last-child')?.textContent).toBe(label)
  expect(stored).not.toHaveBeenCalled()
  await act(async () => host.querySelector<HTMLElement>('td [role="link"]')!.click())
  expect(stored).toHaveBeenCalledExactlyOnceWith(original)
  expect(open).toHaveBeenCalledTimes(1)
})

it('honours column alignment for stored headers and values while retaining literal and formatted cells', async () => {
  const href = 'https://example.com/detail'
  const part = {
    header: ['Owner', 'Status', 'Count'], rows: [['**Bo**', '[Open](' + href + ')', '37']],
    align: [null, 'center', 'right'] as const, markdownColumns: [1]
  }
  const follow = vi.fn(async () => {})
  await act(async () => root.render(<ConversationFormattedText part={part} openLink={follow} />))
  const cells = (selector: string) => Array.from(host.querySelectorAll(selector), node => [node.textContent, node.getAttribute('data-align')])
  expect(cells('th')).toEqual([['Owner', null], ['Status', 'center'], ['Count', 'right']])
  expect(cells('td')).toEqual([['**Bo**', null], ['Open', 'center'], ['37', 'right']])
  await act(async () => host.querySelector<HTMLElement>('td [role=link]')!.click())
  expect(follow).toHaveBeenCalledExactlyOnceWith(href)
  await act(async () => root.render(<ConversationFormattedText part={{ ...part, align: ['left', null, null] }} openLink={follow} />))
  expect(cells('td')).toEqual([['**Bo**', 'left'], ['Open', null], ['37', null]])
})
