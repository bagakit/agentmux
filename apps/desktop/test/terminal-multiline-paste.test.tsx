const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Terminal as BrowserTerminal } from '@xterm/xterm'
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from 'vitest'
import type { AppConfig, RuntimeEvent, SessionAttachResult, SessionSnapshot } from '../src/shared/contracts'
import { createWorkspaceLayout } from '@agentmux/layout'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { TerminalView } from '../src/renderer/src/components/TerminalView'
import { observeTerminalInputGeometry, readTerminalViewObservation } from '../src/renderer/src/lib/terminal-view-observation'
import { registerNativeDesktopIpc } from '../src/main/native-desktop-ipc'
import { copyTextToClipboard } from '../src/renderer/src/lib/clipboard-copy'

// The real public xterm parser, paste encoder, onData and DOM paste listeners run here.
// Canvas text measurement/addons and IPC transport are fixtures; there is no PTY/model call.
const fixture = vi.hoisted(() => ({ terminals: [] as BrowserTerminal[] }))
vi.mock('@xterm/xterm', async () => {
  const { Terminal } = await vi.importActual<typeof import('@xterm/xterm')>('@xterm/xterm')
  return { Terminal: class extends Terminal {
    constructor(options: ConstructorParameters<typeof Terminal>[0]) { super(options); fixture.terminals.push(this) }
  } }
})
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { activate() {} dispose() {} fit() {} proposeDimensions() { return { cols: 80, rows: 24 } } } }))
vi.mock('@xterm/addon-search', () => ({ SearchAddon: class { activate() {} dispose() {} onDidChangeResults() { return { dispose() {} } } } }))
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class { activate() {} dispose() {} onContextLoss() { return { dispose() {} } } } }))
vi.mock('../src/renderer/src/components/TerminalContextMenu', async () => {
  const { createElement } = await import('react')
  return { TerminalContextMenu: ({ children, onPaste }: { children: ReactNode; onPaste: () => void }) =>
    createElement('div', null, children, createElement('button', { onClick: onPaste, 'data-private-menu-paste': true }, 'Paste')) }
})

const ESC = String.fromCharCode(27)
const originalText = `first\nsecond\r\nthird${ESC}[201~`
const sanitizedText = 'first\nsecond\r\nthird␛[201~'
const normalizedText = 'first\rsecond\rthird␛[201~'
const initialState = useAppStore.getState()
const session: Extract<SessionSnapshot, { kind: 'agent' }> = {
  id: 'paste-agent', hostId: 'local', workspacePath: _hygiene_fixturePath("synthetic"), label: 'Paste Agent', createdAt: 1, updatedAt: 1, agentSessionUpdatedAt: 1,
  kind: 'agent', providerId: 'codex', executorId: 'codex', processState: 'running',
  status: { state: 'running', source: 'run-process', observedAt: 1 }, latestOutputBytes: 0,
  capabilities: { terminal: true, timeline: 'complete-events', permission: 'observe', providerResume: true, replyCorrelation: 'none' },
  control: { kind: 'agent', hostId: 'local', agentSessionId: 'paste-agent', run: { runId: 'paste-run' } }
}
const origin = { workspaceId: 'workspace', tabGroupId: 'group', tabId: 'tab', regionId: 'paste-region' }
let root: Root
let container: HTMLDivElement
let config: AppConfig
let attach: MockInstance<typeof api.sessions.attach>
let paste: MockInstance<typeof api.sessions.paste>
let raw: MockInstance<typeof api.sessions.write>
let recover: MockInstance<typeof api.sessions.recover>
let receive: (event: RuntimeEvent) => void
let nativeRead: ReturnType<typeof vi.fn>
let nativeWrite: ReturnType<typeof vi.fn>
const inputParent = (source: string) => ({ observerId: expect.any(String), source, sequence: expect.any(Number) })

function state(current: SessionSnapshot) {
  const tab = createWorkbenchTab(origin.tabId, { regionId: origin.regionId, kind: current.kind,
    phase: 'attached', workspaceId: origin.workspaceId, sessionId: current.id })
  useAppStore.setState({ sessions: [current], tabs: { [tab.id]: tab },
    layouts: { workspace: createWorkspaceLayout(origin.tabGroupId, [tab.id]) },
    activeWorkspaceId: origin.workspaceId, config, closingWorkbenchViews: {}, regionCaretFocus: null, timelines: {},
    pendingAgentLaunches: {}, recoveryCandidates: [], runtimeOwnershipWarnings: [], viewModes: {}, agentNames: {} })
}
function snapshot(current: SessionSnapshot): SessionAttachResult {
  const data = 'live private screen'
  // A retained suffix cannot prove the earlier mode; report the missing continuation honestly.
  const firstAvailableByte = 64
  return { attachmentId: 'paste-attachment', session: { ...current, latestOutputBytes: firstAvailableByte + data.length },
    currentSize: { cols: 80, rows: 24 }, gap: { requestedAfterByte: 0, firstAvailableByte },
    terminal: { type: 'unknown', reason: 'origin_unknown' }, resizeRevision: 0,
    replay: [{ type: 'data', runId: current.control.run.runId, startByte: firstAvailableByte, endByte: firstAvailableByte + data.length,
      dataBytes: new TextEncoder().encode(data) }] }
}
async function render(current: SessionSnapshot, readOnly = false) {
  await act(async () => root.render(createElement(TerminalView, { session: current, readOnly,
    interactiveResize: false, visible: true, autoFocus: false, themeId: config.appearance.terminalTheme, linkOrigin: origin })))
}
async function ready(current: SessionSnapshot = session, readOnly = false) {
  state(current); attach.mockResolvedValue(snapshot(current)); await render(current, readOnly)
  await act(async () => await vi.waitFor(() => expect(readTerminalViewObservation({ regionId: origin.regionId,
    sessionId: current.id, runId: current.control.run.runId })).toMatchObject({ liveReady: true })))
  expect(fixture.terminals).toHaveLength(1)
  const terminal = fixture.terminals[0]!
  expect(terminal.textarea).toBeInstanceOf(HTMLTextAreaElement)
  const notice = container.querySelector('.terminal-service-window')
  expect(notice).toBeInstanceOf(HTMLElement)
  expect(notice!.getAttribute('title') ?? notice!.textContent).toContain('Earlier')
  return terminal
}
async function domPaste(terminal: BrowserTerminal, text = originalText) {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: { getData: (type: string) => type === 'text/plain' ? text : '' } })
  await act(async () => { terminal.textarea!.dispatchEvent(event) })
  expect(event.defaultPrevented).toBe(true)
}
async function menuPaste() {
  const button = container.querySelector<HTMLButtonElement>('[data-private-menu-paste]')
  expect(button).toBeInstanceOf(HTMLButtonElement)
  await act(async () => { button!.click() })
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  fixture.terminals.length = 0
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('OffscreenCanvas', undefined)
  // Only glyph measurement is mocked. xterm's actual open constructs its public textarea,
  // installs its paste listeners and owns encoding; no private Core fields are replaced.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(vi.fn().mockReturnValue({
    font: '', measureText: () => ({ width: 8, actualBoundingBoxDescent: 2, actualBoundingBoxAscent: 10 })
  }))
  attach = vi.spyOn(api.sessions, 'attach')
  vi.spyOn(api.sessions, 'detach').mockResolvedValue(undefined)
  vi.spyOn(api.sessions, 'onEvent').mockImplementation(listener => { receive = listener; return () => {} })
  vi.spyOn(api.sessions, 'resize').mockResolvedValue({ cols: 80, rows: 24 })
  paste = vi.spyOn(api.sessions, 'paste').mockResolvedValue(undefined)
  raw = vi.spyOn(api.sessions, 'write').mockResolvedValue(undefined)
  recover = vi.spyOn(api.sessions, 'recover')
  vi.spyOn(api.ui, 'requestStorageFlush').mockResolvedValue(undefined)
  nativeRead = vi.fn(async () => originalText)
  nativeWrite = vi.fn(async () => {})
  const handlers = new Map<string, (...args: any[]) => any>()
  registerNativeDesktopIpc({ capture: vi.fn(async () => null), native: () => ({ readClipboardText: nativeRead,
    captureScreenshot: vi.fn(), writeClipboardText: nativeWrite, writeClipboardImage: vi.fn() }),
    handle: (channel, handler) => { handlers.set(channel, handler) } })
  vi.spyOn(api.ui, 'readClipboardText').mockImplementation(() => handlers.get('ui:readClipboardText')!({}))
  vi.spyOn(api.ui, 'writeClipboardText').mockImplementation(text => handlers.get('ui:writeClipboardText')!({}, text))
  config = await api.config.get()
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  useAppStore.setState(initialState, true)
  document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals()
})

it.each([false, true])('routes DOM and menu paste exactly once with real xterm bracketedPasteMode=%s, preserving the original text', async bracketed => {
  const terminal = await ready()
  await act(async () => await new Promise<void>(resolve => terminal.write(`${ESC}[?2004${bracketed ? 'h' : 'l'}`, resolve)))
  expect(terminal.modes.bracketedPasteMode).toBe(bracketed)
  const encoded = bracketed ? `${ESC}[200~${normalizedText}${ESC}[201~` : normalizedText
  await domPaste(terminal)
  expect(paste.mock.calls).toEqual([[session.control, sanitizedText, encoded, inputParent('paste')]])
  expect(raw).not.toHaveBeenCalled()
  paste.mockClear()
  await menuPaste()
  expect(api.ui.readClipboardText).toHaveBeenCalledOnce()
  expect(nativeRead).toHaveBeenCalledOnce()
  expect(paste.mock.calls).toEqual([[session.control, sanitizedText, encoded, inputParent('paste')]])
  expect(raw).not.toHaveBeenCalled()
  expect(recover).not.toHaveBeenCalled()
  await act(async () => terminal.input('z'))
  expect(raw.mock.calls).toEqual([[session.control, 'z', 'user', inputParent('user')]])
  expect(paste.mock.calls).toEqual([[session.control, sanitizedText, encoded, inputParent('paste')]])
})

it('a native clipboard failure is reported while the same live terminal keeps accepting user input', async () => {
  const report = vi.spyOn(useAppStore.getState(), 'reportError')
  const terminal = await ready(), failure = new Error('Original native clipboard unavailable')
  nativeRead.mockRejectedValueOnce(failure)
  await menuPaste()
  expect(report).toHaveBeenCalledWith(failure)
  expect(paste).not.toHaveBeenCalled()
  await act(async () => terminal.input('z'))
  expect(raw.mock.calls).toEqual([[session.control, 'z', 'user', inputParent('user')]])
  expect(fixture.terminals).toEqual([terminal])
  expect(recover).not.toHaveBeenCalled()
})

it('ordinary copy and real xterm OSC 52 write through the same native clipboard owner', async () => {
  await ready()
  const report = vi.fn()
  const text = 'Original text\r\n  中文 😀'
  expect(await copyTextToClipboard(text, report)).toBe(true)
  expect(nativeWrite).toHaveBeenCalledExactlyOnceWith(text)
  nativeWrite.mockClear()
  const startByte = snapshot(session).session.latestOutputBytes
  const dataBytes = new TextEncoder().encode('\x1b]52;c;' + Buffer.from(text).toString('base64') + '\x07')
  await act(async () => {
    receive({ type: 'core', hostId: session.hostId, event: {
      type: 'terminal-output', run: session.control.run, agentSessionId: session.id, dataBytes,
      evidence: { source: 'terminal-output', observedAt: 1, outputByteRange: { startByte, endByte: startByte + dataBytes.length } }
    } })
    await vi.waitFor(() => expect(nativeWrite).toHaveBeenCalledExactlyOnceWith(text))
  })
  expect(report).not.toHaveBeenCalled()
  expect(nativeRead).not.toHaveBeenCalled()
  expect(paste).not.toHaveBeenCalled()
})

it('consumes the paste source before a synchronous callback reenters with an ordinary key', async () => {
  const terminal = await ready()
  expect(terminal.modes.bracketedPasteMode).toBe(false)
  // Only this first callback injects the nested key: a broken consume guard produces a
  // second paste call and a real assertion failure, rather than recursion/stack overflow.
  paste.mockImplementationOnce(async () => { terminal.input('z') })
  await domPaste(terminal)
  expect(paste.mock.calls).toEqual([[session.control, sanitizedText, normalizedText, inputParent('paste')]])
  expect(raw.mock.calls).toEqual([[session.control, 'z', 'user', inputParent('user')]])
  await act(async () => terminal.input('q'))
  expect(raw.mock.calls).toEqual([[session.control, 'z', 'user', inputParent('user')], [session.control, 'q', 'user', inputParent('user')]])
  expect(paste.mock.calls).toEqual([[session.control, sanitizedText, normalizedText, inputParent('paste')]])
})

it.each(['read-only', 'permission'] as const)('keeps read-only input closed and a %s terminal request usable', async guard => {
  const current = guard === 'permission' ? { ...session, pendingInteraction: { id: 'private-permission', kind: 'permission' as const,
    agentSessionId: session.id, title: 'Private permission', options: [], evidence: { source: 'native-hook' as const, observedAt: 1 } } } : session
  const terminal = await ready(current, guard === 'read-only')
  await domPaste(terminal); await menuPaste(); await act(async () => terminal.input('z'))
  if (guard === 'read-only') {
    expect(paste).not.toHaveBeenCalled(); expect(raw).not.toHaveBeenCalled()
  } else {
    expect(paste.mock.calls).toEqual([
      [session.control, sanitizedText, normalizedText, inputParent('paste')],
      [session.control, sanitizedText, normalizedText, inputParent('paste')]
    ])
    expect(raw.mock.calls).toEqual([[session.control, 'z', 'user', inputParent('user')]])
  }
  expect(recover).not.toHaveBeenCalled()
  paste.mockClear(); raw.mockClear()
  state(session); await render(session)
  await domPaste(terminal)
  expect(fixture.terminals).toEqual([terminal])
  expect(paste.mock.calls).toEqual([[session.control, sanitizedText, normalizedText, inputParent('paste')]])
  expect(raw).not.toHaveBeenCalled()
})


it('can release a terminal mid-composition without touching a disposed renderer or sending preedit text', async () => {
  const terminal = await ready()
  const area = terminal.textarea!
  const dispose = vi.spyOn(terminal, 'dispose')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    area.dispatchEvent(new Event('compositionstart', { bubbles: true }))
    area.value = 'ni'
    area.dispatchEvent(Object.assign(new Event('compositionupdate', { bubbles: true }), { data: 'ni' }))
    expect(terminal.element!.querySelector('.composition-view.active')?.textContent).toContain('ni')
    await act(async () => root.render(null))
    expect(dispose).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(0)
    expect(raw).not.toHaveBeenCalled()
  } finally { vi.useRealTimers() }
})

it('tracks preedit-only width changes while a popup is subscribed without forcing synchronous measurement', async () => {
  const terminal = await ready()
  const area = terminal.textarea!
  const view = terminal.element!.querySelector<HTMLElement>('.composition-view')!
  const measure = vi.spyOn(view, 'getBoundingClientRect')
  const changed = vi.fn()
  const stop = observeTerminalInputGeometry({
    regionId: origin.regionId, sessionId: session.id, runId: session.control.run.runId
  }, changed)
  const compose = (type: string, data: string) => {
    area.value = data
    area.setSelectionRange(data.length, data.length)
    // This DOM does not populate CompositionEvent.data from its initializer.
    area.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { data }))
  }
  try {
    compose('compositionstart', '')
    compose('compositionupdate', 'n')
    expect(view.classList.contains('active')).toBe(true)
    expect(view.style.maxWidth).not.toBe('')
    changed.mockClear()
    compose('compositionupdate', 'nihao')
    expect(view.textContent).toContain('nihao')
    expect(changed).toHaveBeenCalled()
  } finally { stop() }
  changed.mockClear()
  compose('compositionupdate', '你好')
  expect(changed).not.toHaveBeenCalled()
  await act(async () => await new Promise(resolve => setTimeout(resolve, 10)))
  expect(raw).not.toHaveBeenCalled()
  expect(measure).not.toHaveBeenCalled()
  await act(async () => {
    compose('compositionend', '你好')
    await new Promise(resolve => setTimeout(resolve, 10))
  })
  expect(raw.mock.calls).toEqual([[session.control, '你好', 'user', inputParent('user')]])
  expect(view.classList.contains('active')).toBe(false)
})

it('attributes real xterm protocol replies, keyboard and delayed IME bytes by the library user-input fact', async () => {
  const pending: typeof session = { ...session, pendingInteraction: { kind: 'permission', id: 'pending-source',
    agentSessionId: session.id, title: 'Private request', options: [], evidence: { source: 'native-hook', observedAt: 1, run: session.control.run } } }
  const terminal = await ready(pending)
  await act(async () => await new Promise<void>(resolve => terminal.write('\x1b[5n', resolve)))
  expect(raw.mock.calls).toEqual([[session.control, '\x1b[0n', 'terminal-protocol', inputParent('protocol')]])
  raw.mockClear()
  await act(async () => terminal.textarea!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true })))
  expect(raw.mock.calls).toEqual([[session.control, '\x1b', 'user', inputParent('user')]])
  raw.mockClear()
  await act(async () => {
    terminal.textarea!.value = ''
    terminal.textarea!.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    terminal.textarea!.value = '测试'
    terminal.textarea!.dispatchEvent(new CompositionEvent('compositionupdate', { data: '测试', bubbles: true }))
    terminal.textarea!.dispatchEvent(new CompositionEvent('compositionend', { data: '测试', bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 10))
  })
  expect(raw.mock.calls).toEqual([[session.control, '测试', 'user', inputParent('user')]])
  expect(paste).not.toHaveBeenCalled()
  expect(recover).not.toHaveBeenCalled()
})
