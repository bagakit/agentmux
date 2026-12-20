const { fixtureEpoch: _reshape_fixtureEpoch } = await vi.hoisted(async () => await import("../../../test/fixture-values.mjs"))
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentMuxHostedClient } from '@agentmux/core/hosted'
import type { MobileTerminalReading } from '../src/terminal/reader'
import { MobileTerminalViewer } from '../src/terminal/MobileTerminalViewer'

const canvases = vi.hoisted(() => [] as Array<{ options: Record<string, unknown>; textarea: HTMLTextAreaElement; input(data: string): void }>)
const selectedText = vi.hoisted(() => ({ value: 'Retained terminal selection' }))
const unicodeRefusal = vi.hoisted(() => ({ active: false }))
const imageRefusal = vi.hoisted(() => ({ active: false }))
const readings = vi.hoisted(() => [] as Array<(reading: MobileTerminalReading) => void>)

// This mounted check isolates initial control ownership. Output parsing and
// actual xterm/Host transport retain their separate production-chain evidence.
vi.mock('@xterm/xterm', () => ({ Terminal: class {
  options: Record<string, unknown>
  unicode = { activeVersion: '6' }
  loadAddon() { if (unicodeRefusal.active) throw new Error('Width configuration unavailable') }
  textarea = document.createElement('textarea')
  rows = 24
  buffer = { active: { type: 'normal', baseY: 0, viewportY: 0 } }
  element: HTMLElement | undefined
  parser = { registerOscHandler: () => ({ dispose() {} }) }
  constructor(options: Record<string, unknown>) { this.options = options; canvases.push(this) }
  open(container: HTMLElement) { this.element = container; container.appendChild(this.textarea) }
  getSelection() { return selectedText.value }
  scrollToLine() {}
  focus() {}
  userInput?: () => void
  dataInput?: (data: string) => void
  onUserInput(listener: () => void) { this.userInput = listener; return { dispose() {} } }
  onData(listener: (data: string) => void) { this.dataInput = listener; return { dispose() {} } }
  input(data: string) { this.userInput?.(); this.dataInput?.(data) }
  onBinary() { return { dispose() {} } }
  dispose() { this.textarea.remove() }
} }))
vi.mock('../src/terminal/reader', () => ({ createMobileTerminalReader: ({ report }: { report: (reading: MobileTerminalReading) => void }) => {
  readings.push(report)
  return { setVisible() {}, dispose: async () => {}, retry: async () => {} }
} }))
vi.mock('@agentmux/client-ui/terminal/images', () => ({ activateTerminalImages: () => {
  if (imageRefusal.active) throw new Error('Graphics configuration unavailable')
} }))
const key = 'agentmux-mobile-terminal-intent-v2:["source","initial-original-session"]'
const connection = { state: 'connected' as const, message: '原连接' }
const platform = { copyText: async () => true, overlayContainer: () => document.body } as Parameters<typeof MobileTerminalViewer>[0]['platform']
const roots: ReturnType<typeof createRoot>[] = []
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  unicodeRefusal.active = false
  imageRefusal.active = false
  selectedText.value = 'Retained terminal selection'
})
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ''; localStorage.clear(); canvases.length = 0; readings.length = 0 })

function port() {
  const write = vi.fn(), resize = vi.fn()
  const client = { runtimeOwnerIdentity: () => ({ runtimeId: 'source' }), onEvent: vi.fn(), reattachAgent: vi.fn(), releaseRunAttachment: vi.fn(), runtimeIdentity: () => ({ hostId: 'original-host', instanceId: 'original-runtime' }),
    agentSession: () => ({ agentSessionId: 'initial-original-session', run: { runId: 'original-run' } }), writeAgent: write, resizeAgent: resize } as unknown as AgentMuxHostedClient
  return { client, write, resize }
}
async function mount(client: AgentMuxHostedClient) {
  const node = document.createElement('div'); document.body.appendChild(node)
  const root = createRoot(node); roots.push(root)
  const render = async (client: AgentMuxHostedClient, visible = true) => { await act(async () => {
    root.render(<MobileTerminalViewer client={client} agentSessionId="initial-original-session" connection={connection} platform={platform} visible={visible} />)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  }) }
  await render(client); return { node, render }
}

async function openReading(node: HTMLElement) {
  await act(async () => node.querySelector<HTMLButtonElement>('[aria-label="终端阅读与状态"]')!.click())
  return document.querySelector<HTMLElement>('.mobile-terminal-details')!
}

it('keeps normal watch information on demand across SDK replacement without submitting input', async () => {
  const first = port(), view = await mount(first.client)
  expect(view.node.querySelector('.mobile-terminal-notice')).toBeNull()
  const details = await openReading(view.node)
  expect(details.textContent).toContain('观看不发送输入')
  expect(details.textContent).not.toContain('连接已变化')
  const next = port(); await view.render(next.client)
  expect(view.node.querySelector('.mobile-terminal')?.getAttribute('data-control')).toBe('watch')
  expect(details.textContent).toContain('连接已变化')
  for (const p of [first, next]) { expect(p.write).not.toHaveBeenCalled(); expect(p.resize).not.toHaveBeenCalled() }
})

it('retains the exact durable unknown intent with a marked information entry and original recovery action', async () => {
  const original = JSON.stringify({ version: 1, intentId: 'original-intent', runId: 'original-run', kind: 'input', createdAt: _reshape_fixtureEpoch(0, 0, 12) })
  localStorage.setItem(key, original)
  const p = port(), view = await mount(p.client)
  expect(view.node.querySelector('.mobile-terminal-notice')?.textContent).toContain('重启前的终端操作还没确认送达')
  expect(view.node.querySelector('[aria-label="终端阅读与状态"]')?.getAttribute('data-notice')).toBe('true')
  const details = await openReading(view.node)
  expect(details.textContent).toContain('original-intent')
  expect([...details.querySelectorAll('button')].some(button => button.textContent === '已核对，继续输入')).toBe(true)
  expect(localStorage.getItem(key)).toBe(original)
  expect(p.write).not.toHaveBeenCalled(); expect(p.resize).not.toHaveBeenCalled()
  expect(view.node.querySelector<HTMLButtonElement>('.mobile-terminal-mode')?.disabled).toBe(true)
})

it('keeps one toolbar mode switch and exposes PTY size and keys only during explicit control', async () => {
  const p = port(), view = await mount(p.client)
  expect(view.node.querySelector('.mobile-terminal-toolbar .mobile-terminal-mode')?.textContent).toBe('控制终端')
  expect(view.node.querySelector('.mobile-terminal-actions')).toBeNull()
  expect(view.node.querySelector('.mobile-terminal-keys')).toBeNull()
  await act(async () => view.node.querySelector<HTMLButtonElement>('.mobile-terminal-mode')!.click())
  // Movement and stop keys lead the fixed keypad; PTY size is its last, quieter entry.
  const keys = [...view.node.querySelectorAll<HTMLButtonElement>('.mobile-terminal-keys > button')]
  expect(keys[0]?.getAttribute('aria-label')).toBe('终端 Esc')
  const size = keys.at(-1)!
  expect(size.textContent).toBe('终端大小'); expect(size.disabled).toBe(false)
  expect(view.node.querySelector('[aria-label="终端 Esc"]')).not.toBeNull()
  await act(async () => size.click())
  expect(view.node.querySelector('.mobile-terminal-size')).not.toBeNull()
  await act(async () => view.node.querySelector<HTMLButtonElement>('.mobile-terminal-mode')!.click())
  expect(view.node.querySelector('.mobile-terminal-size')).toBeNull()
  expect(view.node.querySelector('.mobile-terminal-keys')).toBeNull()
  expect(p.write).not.toHaveBeenCalled(); expect(p.resize).not.toHaveBeenCalled()
})

it('keeps one toolbar row naming watch or control, and folds the keypad without touching the original grid or reader', async () => {
  const p = port(), view = await mount(p.client)
  const section = view.node.querySelector<HTMLElement>('.mobile-terminal')!
  const above = () => { const rows = [...section.children]; return rows.slice(0, rows.indexOf(section.querySelector('.mobile-terminal-canvas')!)).map(node => node.className) }
  const state = () => view.node.querySelector<HTMLElement>('.mobile-terminal-mode-state')!
  const keys = () => view.node.querySelector<HTMLButtonElement>('[aria-label="终端按键"]')
  expect(above()).toEqual(['mobile-terminal-toolbar'])
  expect(state().dataset.mode).toBe('watch'); expect(state().textContent).toContain('只读查看')
  expect(keys(), 'keys belong to control').toBeNull()
  await act(async () => view.node.querySelector<HTMLButtonElement>('.mobile-terminal-mode')!.click())
  expect(state().dataset.mode).toBe('control'); expect(state().textContent).toBe('正在控制')
  expect(keys()?.getAttribute('aria-expanded')).toBe('true')
  expect(above()).toEqual(['mobile-terminal-toolbar', 'mobile-terminal-keys'])
  await act(async () => keys()!.click())
  expect(keys()?.getAttribute('aria-expanded')).toBe('false')
  expect(above()).toEqual(['mobile-terminal-toolbar'])
  await act(async () => { window.dispatchEvent(new Event('resize')); window.dispatchEvent(new Event('orientationchange')) })
  await act(async () => keys()!.click())
  expect(view.node.querySelector('.mobile-terminal-keys')).not.toBeNull()
  // Local layout height changes keep the one canvas, its reader and the Run's grid; nothing asks the Mac to resize.
  expect(canvases).toHaveLength(1); expect(readings).toHaveLength(1)
  expect(canvases[0]!.options).toMatchObject({ cols: 80, rows: 24 })
  expect(p.resize).not.toHaveBeenCalled(); expect(p.write).not.toHaveBeenCalled()
})

it('uses explicit service facts rather than display wording and keeps full boundaries on demand', async () => {
  const p = port(), view = await mount(p.client)
  const report = readings.at(-1)!, message = '完全正常；也可能只是展示文案。'
  await act(async () => report({ phase: 'reading', message, historyBoundary: '原历史边界', notice: null }))
  expect(view.node.querySelector('.mobile-terminal-notice')).toBeNull()
  const details = await openReading(view.node)
  expect(details.textContent).toContain(message); expect(details.textContent).toContain('原历史边界')
  await act(async () => report({ phase: 'reading', message, historyBoundary: null, notice: '原输出连接未知' }))
  expect(view.node.querySelector('.mobile-terminal-notice')?.textContent).toContain('原输出连接未知')
  expect(details.textContent).toContain('原输出连接未知')
  expect(details.textContent).toContain(message)
  await act(async () => report({ phase: 'reading', message, historyBoundary: null, notice: null }))
  expect(view.node.querySelector('.mobile-terminal-notice')).toBeNull()
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="关闭终端阅读"]')!.click())
  vi.spyOn(p.client, 'runtimeIdentity').mockImplementation(() => { throw new Error('原 owner 身份仍未知') })
  await act(async () => view.node.querySelector<HTMLButtonElement>('.mobile-terminal-mode')!.click())
  expect(view.node.querySelector('.mobile-terminal')?.getAttribute('data-control')).toBe('watch')
  expect(view.node.querySelector('.mobile-terminal-notice')?.textContent).toContain('还没确认这个对话')
  expect(p.write).not.toHaveBeenCalled(); expect(p.resize).not.toHaveBeenCalled()
})

it('owns horizontal reading without leaking touch gestures to xterm protocol input, and resets when hidden', async () => {
  const p = port(), view = await mount(p.client), canvas = view.node.querySelector<HTMLDivElement>('.mobile-terminal-canvas')!
  const moves: Event[] = [], observe = (event: Event) => moves.push(event)
  document.addEventListener('touchmove', observe)
  const touch = async (type: string, x: number, y: number) => {
    const event = new Event(type, { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'touches', { value: type === 'touchend' || type === 'touchcancel' ? [] : [{ identifier: 7, clientX: x, clientY: y }] })
    await act(async () => canvas.dispatchEvent(event)); return event
  }
  try {
    canvas.scrollLeft = 20
    await touch('touchstart', 270, 300)
    expect((await touch('touchmove', 150, 302)).defaultPrevented).toBe(true)
    expect(canvas.scrollLeft).toBe(140)
    await touch('touchend', 150, 302)
    await touch('touchstart', 270, 300)
    expect((await touch('touchmove', 268, 180)).defaultPrevented).toBe(true)
    expect(canvas.scrollLeft).toBe(140)
    await touch('touchcancel', 268, 180)
    await touch('touchmove', 120, 300)
    expect(canvas.scrollLeft).toBe(140)
    await touch('touchstart', 270, 300)
    await view.render(p.client, false)
    await touch('touchmove', 150, 300)
    expect(canvas.scrollLeft).toBe(140)
    expect(moves).toHaveLength(1)
    expect(p.write).not.toHaveBeenCalled(); expect(p.resize).not.toHaveBeenCalled()
  } finally { document.removeEventListener('touchmove', observe) }
})


it('applies explicit Host terminal colors to the retained canvas without recreating output or gaining input', async () => {
  const p = port(), node = document.createElement('div'); document.body.append(node)
  const root = createRoot(node); roots.push(root)
  const first = { background: '#152537', red: '#aa3344' }, next = { background: '#f4efe5', red: '#bb2233' }
  const render = async (terminalPalette: typeof first) => act(async () => {
    root.render(<MobileTerminalViewer client={p.client} agentSessionId="initial-original-session" connection={connection} platform={platform} visible terminalPalette={terminalPalette} />)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  await render(first)
  const canvas = canvases[0]!, textarea = canvas.textarea
  textarea.value = 'Retained native buffer'
  expect(canvas.options.theme).toEqual(first)
  await render(next)
  expect(canvases).toHaveLength(1); expect(canvases[0]).toBe(canvas); expect(canvas.options.theme).toEqual(next)
  expect(canvas.textarea).toBe(textarea); expect(textarea.value).toBe('Retained native buffer')
  expect(canvas.options.disableStdin).toBe(true); expect(p.write).not.toHaveBeenCalled(); expect(p.resize).not.toHaveBeenCalled()
})

it('keeps the retained terminal and explicit control available when rendering configuration fails', async () => {
  unicodeRefusal.active = true
  imageRefusal.active = true
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const p = port(), view = await mount(p.client), original = canvases[0]
  expect(view.node.querySelector('.mobile-terminal-notice')?.textContent).toContain('终端字宽设置没有生效')
  const details = await openReading(view.node)
  expect(details.textContent).toContain('终端图片暂时无法显示')
  expect(details.textContent).toContain('输出和输入仍可使用')
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="关闭终端阅读"]')!.click())
  await act(async () => view.node.querySelector<HTMLButtonElement>('.mobile-terminal-mode')!.click())
  expect(view.node.querySelector('.mobile-terminal')?.getAttribute('data-control')).toBe('control')
  expect(canvases[0]).toBe(original); expect(canvases).toHaveLength(1)
  expect(p.write).not.toHaveBeenCalled(); expect(p.resize).not.toHaveBeenCalled()
  warn.mockRestore()
})

it('marks only actual clipboard failure and clears that mark after a confirmed retry without changing the retained terminal', async () => {
  const p = port(), view = await mount(p.client), original = canvases[0]
  const clipboard = vi.spyOn(platform, 'copyText').mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  const details = await openReading(view.node)
  const copy = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(button => button.textContent === '复制选中文字')!
  await act(async () => copy.click())
  expect(view.node.querySelector('[aria-label="终端阅读与状态"]')?.getAttribute('data-notice')).toBe('true')
  expect(details.textContent).toContain('复制未完成')
  await act(async () => copy.click())
  expect(details.textContent).toContain('选中文字已复制')
  expect(view.node.querySelector('[aria-label="终端阅读与状态"]')?.getAttribute('data-notice')).toBe('false')
  expect(view.node.querySelector('.mobile-terminal-notice')).toBeNull()
  expect(clipboard.mock.calls.map(call => call[0])).toEqual([selectedText.value, selectedText.value])
  expect(canvases[0]).toBe(original); expect(p.write).not.toHaveBeenCalled(); expect(p.resize).not.toHaveBeenCalled()
})

it('keeps original observation issues after successful copy and treats an empty selection as local guidance', async () => {
  const p = port(), view = await mount(p.client)
  const clipboard = vi.spyOn(platform, 'copyText').mockResolvedValue(true)
  await act(async () => readings.at(-1)!({ phase: 'reading', message: '原输出可继续读', historyBoundary: null, notice: '原输出核实未完成' }))
  const details = await openReading(view.node)
  const copy = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(button => button.textContent === '复制选中文字')!
  await act(async () => copy.click())
  expect(details.textContent).toContain('选中文字已复制')
  expect(view.node.querySelector('.mobile-terminal-notice')?.textContent).toBe('原输出核实未完成')
  await act(async () => readings.at(-1)!({ phase: 'reading', message: '已核实原输出', historyBoundary: null, notice: null }))
  selectedText.value = ''
  await act(async () => copy.click())
  expect(details.textContent).toContain('请先选中需要复制的终端文字')
  expect(view.node.querySelector('.mobile-terminal-notice')).toBeNull()
  expect(clipboard).toHaveBeenCalledTimes(1); expect(p.write).not.toHaveBeenCalled(); expect(p.resize).not.toHaveBeenCalled()
})


it('the mounted original Viewer forwards keyboard events to one coalesced original control queue', async () => {
  const p = port(), view = await mount(p.client)
  let release!: (value: unknown) => void
  p.write.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
  p.write.mockImplementation(async input => ({ runId: 'original-run', appliedByteRange: { startByte: 1, endByte: 3 }, acceptedThroughByte: 3 }))
  await act(async () => view.node.querySelector<HTMLButtonElement>('.mobile-terminal-mode')!.click())
  await act(async () => { const canvas = canvases.at(-1)!; canvas.input('a'); canvas.input('b'); canvas.input('c') })
  expect(p.write.mock.calls.map(([input]) => input.data)).toEqual(['a'])
  await act(async () => { release({ runId: 'original-run', appliedByteRange: { startByte: 0, endByte: 1 }, acceptedThroughByte: 1 }); for (let index = 0; index < 8; index++) await Promise.resolve() })
  expect(p.write.mock.calls.map(([input]) => input.data)).toEqual(['a', Uint8Array.of(98, 99)])
  expect(p.write.mock.calls.every(([input]) => input.agentSessionId === 'initial-original-session' && input.expectedRun.runId === 'original-run')).toBe(true)
  expect(p.resize).not.toHaveBeenCalled()
})

it('the keypad sends each key as its terminal encoding through the same control queue, without taking focus', async () => {
  const p = port(), view = await mount(p.client)
  // Each receipt continues the original byte stream, as the Host's own receipts do.
  let accepted = 0
  p.write.mockImplementation(async input => {
    const start = accepted; accepted += typeof input.data === 'string' ? new TextEncoder().encode(input.data).length : input.data.length
    return { runId: 'original-run', appliedByteRange: { startByte: start, endByte: accepted }, acceptedThroughByte: accepted }
  })
  expect(view.node.querySelector('.mobile-terminal-keys')).toBeNull()
  await act(async () => view.node.querySelector<HTMLButtonElement>('.mobile-terminal-mode')!.click())
  const keys = [...view.node.querySelectorAll<HTMLButtonElement>('.mobile-terminal-keys > .mobile-terminal-key:not(.mobile-terminal-key--quiet)')]
  expect(keys.map(key => key.getAttribute('aria-label'))).toEqual(['终端 Esc', '终端 ←', '终端 ↑', '终端 ↓', '终端 →', '终端 Tab', '终端 Enter', '终端 Ctrl-C'])
  const expected = { Esc: '\x1b', '←': '\x1b[D', '↑': '\x1b[A', '↓': '\x1b[B', '→': '\x1b[C', Tab: '\t', Enter: '\r', 'Ctrl-C': '\x03' } as Record<string, string>
  for (const key of keys) {
    const pointer = new Event('pointerdown', { bubbles: true, cancelable: true })
    key.dispatchEvent(pointer)
    expect(pointer.defaultPrevented, key.getAttribute('aria-label')!).toBe(true)
    p.write.mockClear()
    await act(async () => { key.click(); for (let index = 0; index < 8; index++) await Promise.resolve() })
    const label = key.getAttribute('aria-label')!.replace('终端 ', '')
    expect(p.write.mock.calls.map(([input]) => input.data), label).toEqual([expected[label]])
    expect(p.write.mock.calls[0]![0]).toMatchObject({ agentSessionId: 'initial-original-session', expectedRun: { runId: 'original-run' } })
  }
  expect(p.resize).not.toHaveBeenCalled()
})
