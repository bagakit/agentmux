// @vitest-environment happy-dom
import type { SearchAddon } from '@xterm/addon-search'
import { Terminal } from '@xterm/xterm'
import { act, type ReactNode } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'
import { TerminalView } from '../src/renderer/src/components/TerminalView'
import { api } from '../src/renderer/src/lib/api'
import type { RuntimeEvent, SessionAttachResult, SessionSnapshot } from '../src/shared/contracts'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'

vi.mock('@xterm/addon-webgl', () => ({
  WebglAddon: class { activate() {} dispose() {} onContextLoss() { return { dispose() {} } } }
}))
vi.mock('../src/renderer/src/components/TerminalContextMenu', () => ({
  TerminalContextMenu: ({ children }: { children: ReactNode }) => children
}))
vi.mock('../src/renderer/src/lib/terminal-viewport-sync', () => ({
  TerminalViewportSynchronizer: class {
    beginReplay() {} endReplay() {} acceptOwnerSize() {} setInteractiveResize() {}
    setVisible() {} observeViewport() {} async startLiveSynchronization() {} dispose() {}
  }
}))

const session = {
  id: 'search-terminal', kind: 'terminal', hostId: 'local', workspacePath: fixturePath('search'),
  providerId: null, label: 'Search terminal', createdAt: 1, updatedAt: 1, latestOutputBytes: 0,
  status: { state: 'running', source: 'run-process', observedAt: 1 },
  processState: 'running',
  control: { kind: 'terminal', hostId: 'local', runId: 'search-run', run: { runId: 'search-run' } }
} satisfies SessionSnapshot
const grid = { cols: 80, rows: 24 }
const encoder = new TextEncoder()
const history = Array.from({ length: 4_980 }, (_, row) => `row ${row} ordinary\r\n`).join('') + 'initial needle'
const historyBytes = encoder.encode(history)
const replay = {
  attachmentId: 'search-attachment', session, currentSize: grid, gap: null, resizeRevision: 0,
  terminal: { type: 'unknown', reason: 'origin_unknown' },
  replay: [{ type: 'data', runId: session.control.run.runId, startByte: 0,
    endByte: historyBytes.length, dataBytes: historyBytes }]
} satisfies SessionAttachResult

let root: Root
let receive: (event: RuntimeEvent) => void
let cursor: number

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  // Actual xterm opens its DOM renderer and selection service; happy-dom only lacks canvas metrics.
  vi.stubGlobal('OffscreenCanvas', undefined)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() =>
    ({ measureText: () => ({ width: 8 }) }) as unknown as CanvasRenderingContext2D)
  vi.spyOn(api.sessions, 'attach').mockResolvedValue(replay)
  vi.spyOn(api.sessions, 'detach').mockResolvedValue(undefined)
  vi.spyOn(api.sessions, 'resize').mockResolvedValue(grid)
  vi.spyOn(api.sessions, 'onEvent').mockImplementation(listener => {
    receive = listener
    return () => {}
  })
  cursor = historyBytes.length
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const render = (visible: boolean) => act(async () =>
  root.render(<TerminalView session={session} themeId="graphite" interactiveResize={false} visible={visible} />))
const count = () => document.querySelector('.terminal-search__count')?.textContent?.trim()
const notice = () => document.querySelector('.terminal-search__notice')?.textContent?.trim()
const allowSearchRefresh = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 240)) })

async function output(terminal: Terminal, text: string) {
  const dataBytes = encoder.encode(text)
  const startByte = cursor
  cursor += dataBytes.length
  await act(async () => {
    const parsed = new Promise<void>(resolve => {
      const listener = terminal.onWriteParsed(() => { listener.dispose(); resolve() })
    })
    receive({ type: 'core', hostId: session.hostId, event: {
      type: 'terminal-output', run: session.control.run, dataBytes,
      evidence: { source: 'terminal-output', observedAt: 2, outputByteRange: { startByte, endByte: cursor } }
    } })
    await parsed
  })
}

async function openSearch() {
  const opens = vi.spyOn(Terminal.prototype, 'open')
  const loadAddon = vi.spyOn(Terminal.prototype, 'loadAddon')
  const keyboard = vi.spyOn(Terminal.prototype, 'attachCustomKeyEventHandler')
  await render(true)
  expect(opens).toHaveBeenCalledOnce()
  const terminal = opens.mock.instances[0]!
  await vi.waitFor(() => expect(terminal.buffer.active.getLine(4_980)?.translateToString(true)).toBe('initial needle'))
  await allowSearchRefresh()
  await act(async () => {
    const handle = keyboard.mock.lastCall![0]
    handle(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', metaKey: true }))
    handle(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, shiftKey: true }))
  })
  const input = document.querySelector<HTMLInputElement>('[aria-label="Find in terminal"]')!
  expect(input).not.toBeNull()
  const type = (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  return { opens, loadAddon, terminal, input, type }
}

it.each([1, 256])('bounds hidden scrollback trim work after a search with %i results', async matches => {
  const { terminal, type } = await openSearch()
  // Fill the ring and keep all matches far enough from its head to survive the trims.
  await output(terminal, '\r\nfiller'.repeat(300 - matches) + '\r\nmarked'.repeat(matches))
  const buffer = terminal.buffer.active
  expect(buffer.baseY).toBe(terminal.options.scrollback)
  const decorations = vi.spyOn(terminal, 'registerDecoration')
  await type('marked')
  expect(count()).toBe(`1 of ${matches}`)
  const highlights = decorations.mock.calls.map(([options]) => options)
    .filter(options => options.layer === 'bottom').map(options => options.marker)
  expect(highlights).toHaveLength(matches)
  const selected = terminal.getSelectionPosition()!.start.y
  terminal.scrollToLine(4200)
  await render(false)
  expect(highlights.every(marker => !marker.isDisposed)).toBe(true)
  await output(terminal, ' ')
  expect.soft(highlights.every(marker => marker.isDisposed)).toBe(true)

  decorations.mockClear()
  // Count actual index work. A paused search can still leave xterm copying one
  // bucket per highlighted row on every trim, without any new registrations.
  const { _core } = terminal as unknown as {
    _core: { _decorationService: { _lineCache: { _mergeLineBucket(): void } } }
  }
  const copies = vi.spyOn(_core._decorationService._lineCache, '_mergeLineBucket')
  const trims = 64
  await output(terminal, '\r\nmore'.repeat(trims))
  expect(copies.mock.calls.length).toBeLessThanOrEqual(trims)
  copies.mockRestore()
  expect(decorations).not.toHaveBeenCalled()
  expect(terminal.getSelectionPosition()?.start.y).toBe(selected - trims)
  expect(buffer.viewportY).toBe(4200 - trims)
  await render(true)
  await allowSearchRefresh()
  expect(count()).toBe(`1 of ${matches}`)
  expect(decorations.mock.calls.filter(([options]) => options.layer === 'bottom')).toHaveLength(matches)
  expect(terminal.getSelection()).toBe('marked')
  expect(terminal.getSelectionPosition()?.start.y).toBe(selected - trims)
  expect(buffer.viewportY).toBe(4200 - trims)
})

it('restores highlights during uninterrupted output, then coalesces ordinary visible updates', async () => {
  const { terminal, type } = await openSearch()
  await type('needle')
  expect(count()).toBe('1 of 1')
  terminal.scrollToLine(21)
  const selection = terminal.getSelectionSnapshot()
  expect(selection).toBeDefined()
  await render(false)
  await output(terminal, '\r\nhidden needle')
  const decorations = vi.spyOn(terminal, 'registerDecoration')
  const highlights = () => decorations.mock.calls.filter(([options]) => options.layer === 'bottom')
  // Advance the debounce clock only. Each real xterm write finishes before the next burst.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await render(true)
    for (let i = 0; i < 12; i++) {
      await output(terminal, i === 11 ? '\r\nvisible needle' : '.')
      await act(async () => { await vi.advanceTimersByTimeAsync(50) })
    }
    expect(highlights()).toHaveLength(2)
    expect(count()).toBe('1 of 2')
    expect(terminal.getSelectionSnapshot()).toEqual(selection)
    expect(terminal.buffer.active.viewportY).toBe(21)

    decorations.mockClear()
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(highlights()).toHaveLength(3)
    expect(count()).toBe('1 of 3')
    expect(terminal.getSelectionSnapshot()).toEqual(selection)
    expect(terminal.buffer.active.viewportY).toBe(21)
  } finally {
    vi.useRealTimers()
  }
})

it('only scans for visible search, and catches up without replacing the original reading or draft', async () => {
  const { terminal, type, input, opens, loadAddon } = await openSearch()
  const decorations = vi.spyOn(terminal, 'registerDecoration')
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Use regular expression"]')!.click())
  await type('[n]eedle')
  expect(count()).toBe('1 of 1')
  expect(terminal.getSelection()).toBe('needle')
  const addon = loadAddon.mock.calls.map(([loaded]) => loaded).find(
    (loaded): loaded is SearchAddon => 'findNext' in loaded && 'onDidChangeResults' in loaded
  )!
  expect(addon).toBeDefined()
  const refreshes = vi.fn()
  addon.onAfterSearch(refreshes)
  const findNext = vi.spyOn(addon, 'findNext')
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 229, bubbles: true }))
  })
  expect(findNext).not.toHaveBeenCalled()
  expect(document.querySelector('[aria-label="Find in terminal"]')).toBe(input)
  const buffer = terminal.buffer.active
  const readLine = vi.spyOn(buffer, 'getLine')

  await type('[needle')
  expect(notice()).toBe('Incomplete regular expression')
  expect(count()).toBe('1 of 1')
  expect(refreshes).not.toHaveBeenCalled()

  terminal.scrollToLine(21)
  await act(async () => terminal.select(7, 21, 8))
  expect(terminal.getSelection()).toBe('ordinary')
  const selection = terminal.getSelectionSnapshot()
  expect(selection).toBeDefined()

  // Cover an already scheduled refresh, then give each hidden output burst enough time to fire it.
  const highlight = decorations.mock.calls.find(([options]) => options.layer === 'bottom')![0].marker
  expect(highlight.isDisposed).toBe(false)
  await output(terminal, '\r\nqueued needle')
  await render(false)
  expect(highlight.isDisposed).toBe(true)
  readLine.mockClear()
  await allowSearchRefresh()
  await output(terminal, '\r\nhidden needle')
  await allowSearchRefresh()
  await output(terminal, '\r\nlast hidden line')
  await allowSearchRefresh()
  expect(refreshes).not.toHaveBeenCalled()
  expect(readLine).not.toHaveBeenCalled()
  expect(count()).toBe('1 of 1')
  expect(terminal.getSelectionSnapshot()).toEqual(selection)
  expect(buffer.getLine(4_983)?.translateToString(true)).toBe('last hidden line')

  readLine.mockClear()
  await render(true)
  await allowSearchRefresh()
  expect(refreshes).toHaveBeenCalledOnce()
  expect(readLine.mock.calls.length).toBeGreaterThan(4_900)
  expect(terminal.getSelection()).toBe('ordinary')
  expect(terminal.getSelectionSnapshot()).toEqual(selection)
  expect(count()).toBe('3 matches')
  expect(buffer.viewportY).toBe(21)
  expect(document.querySelector('[aria-label="Find in terminal"]')).toBe(input)
  expect(input.value).toBe('[needle')
  expect(notice()).toBe('Incomplete regular expression')

  refreshes.mockClear()
  readLine.mockClear()
  await render(false)
  await render(true)
  await allowSearchRefresh()
  expect(refreshes).not.toHaveBeenCalled()
  expect(readLine).not.toHaveBeenCalled()

  await output(terminal, '\r\nvisible needle')
  await allowSearchRefresh()
  expect(refreshes).toHaveBeenCalledOnce()
  expect(count()).toBe('4 matches')
  expect(terminal.getSelectionSnapshot()).toEqual(selection)
  expect(buffer.viewportY).toBe(21)

  const scrollLines = vi.spyOn(terminal, 'scrollLines')
  await type('[n]eedle')
  expect(count()).toBe('1 of 4')
  expect(terminal.getSelection()).toBe('needle')
  expect(terminal.getSelectionPosition()?.start.y).toBe(4_980)
  expect(scrollLines).toHaveBeenCalledOnce()
  expect(scrollLines.mock.lastCall![0]).toBeGreaterThan(0)
  await output(terminal, '\r\nlast visible line')
  await allowSearchRefresh()
  expect(count()).toBe('1 of 4')
  expect(terminal.getSelection()).toBe('needle')
  expect(scrollLines).toHaveBeenCalledOnce()
  expect(opens).toHaveBeenCalledOnce()
  expect(api.sessions.attach).toHaveBeenCalledOnce()
  expect(api.sessions.detach).not.toHaveBeenCalled()
})
