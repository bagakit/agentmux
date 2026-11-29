// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import type { Root } from 'react-dom/client'
import type { Terminal as BrowserTerminal } from '@xterm/xterm'
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from 'vitest'
import { terminalHistoryBoundary } from '@agentmux/client-ui/terminal/replay'
import { createWorkspaceLayout } from '@agentmux/layout'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import type { RuntimeEvent, SessionAttachResult, SessionSnapshot } from '../src/shared/contracts'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'
import { composerConfig, composerSession } from './helpers/composer-dom-fixture'
import { TerminalView } from '../src/renderer/src/components/TerminalView'
import { AgentRegionHeader } from '../src/renderer/src/components/AgentRegionHeader'
import { RegionContextMenu } from '../src/renderer/src/components/RegionContextMenu'
import * as regionMenu from '../src/renderer/src/components/RegionContextMenu'
import { api } from '../src/renderer/src/lib/api'
import { formatRegionAddress, formatSessionAddress } from '../src/renderer/src/lib/agent-address'
import { readTerminalViewObservation } from '../src/renderer/src/lib/terminal-view-observation'
import * as store from '../src/renderer/src/store'

// Real browser xterm parser, buffers, selection, key handler and input subscriptions.
// Synthetic DOM geometry and graphical addons are controlled; neither product menu is mocked.
const fixture = vi.hoisted(() => ({ terminals: [] as BrowserTerminal[], listeners: new Set<(event: RuntimeEvent) => void>() }))
vi.mock('@agentmux/client-ui/terminal/replay', async importOriginal => {
  const actual = await importOriginal<typeof import('@agentmux/client-ui/terminal/replay')>()
  return { ...actual, terminalHistoryBoundary: vi.fn(actual.terminalHistoryBoundary) }
})
vi.mock('@xterm/xterm', async () => {
  const { Terminal } = await vi.importActual<typeof import('@xterm/xterm')>('@xterm/xterm')
  return { Terminal: class extends Terminal {
    constructor(options: ConstructorParameters<typeof Terminal>[0]) { super(options); fixture.terminals.push(this) }
    refresh() {}
    onRender = () => ({ dispose() {} })
  } }
})
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { activate() {} dispose() {} fit() {} proposeDimensions() { return { cols: 80, rows: 24 } } } }))
vi.mock('@xterm/addon-search', () => ({ SearchAddon: class { activate() {} dispose() {} clearDecorations() {} onDidChangeResults() { return { dispose() {} } } } }))
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class { activate() {} dispose() {} onContextLoss() { return { dispose() {} } } } }))
vi.mock('../src/renderer/src/lib/terminal-viewport-sync', async () => {
  const { TerminalViewportSynchronizer } = await vi.importActual<typeof import('../src/renderer/src/lib/terminal-viewport-sync')>('../src/renderer/src/lib/terminal-viewport-sync')
  return { TerminalViewportSynchronizer: class extends TerminalViewportSynchronizer { observeViewport() {} async startLiveSynchronization() {} } }
})

const initial = store.useAppStore.getState(), original = composerSession('original-menu-agent')
const origin = { workspaceId: 'workspace', tabGroupId: 'group', tabId: 'original-tab', regionId: 'original-region' }
const output = 'src/original.txt\r\nOriginal retained output\r\n'
let root: Root, container: HTMLDivElement
let copy: MockInstance<typeof api.ui.writeClipboardText>

function attachment(session: SessionSnapshot): SessionAttachResult {
  return { attachmentId: `attachment-${session.control.run.runId}`, session: { ...session, latestOutputBytes: output.length },
    currentSize: { cols: 80, rows: 24 }, resizeRevision: 0, terminal: { type: 'unknown', reason: 'origin_unknown' }, gap: null,
    replay: [{ type: 'data', runId: session.control.run.runId, data: output, dataBytes: new TextEncoder().encode(output), startByte: 0, endByte: output.length }] }
}
function scene(session: SessionSnapshot, readOnly = false, standalone = false, visible = true): ReactNode {
  const terminal = <TerminalView session={session} themeId="graphite" interactiveResize={false} visible={visible} autoFocus={false}
    readOnly={readOnly} linkOrigin={origin} />
  return standalone ? terminal : <RegionContextMenu tabId={origin.tabId} regionId={origin.regionId}
    agentSessionId={session.kind === 'agent' ? session.control.agentSessionId : null}
    writeClipboardText={api.ui.writeClipboardText} splitMenu={[{ kind: 'split', direction: 'right', label: 'Split Right', onSelect() {} }]} swapMenu={[]}>
    <section data-original-region="">
      <AgentRegionHeader name={session.label} executorLabel="Original executor" sessionId={session.id} sessionKind={session.kind}
        executionHost={{ id: session.hostId, label: 'Original Host', configured: true, kind: 'local', cwd: session.workspacePath }}
        regionId={origin.regionId} nativeSession={session.kind === 'agent' ? session : undefined} readOnly={readOnly} onHistory={undefined} />
      {terminal}
    </section>
  </RegionContextMenu>
}
async function mount(session: SessionSnapshot = original, readOnly = false, standalone = false) {
  const tab = createWorkbenchTab(origin.tabId, { regionId: origin.regionId, workspaceId: origin.workspaceId,
    kind: session.kind, phase: 'attached', sessionId: session.id })
  store.useAppStore.setState({ sessions: [session], tabs: { [tab.id]: tab },
    layouts: { [origin.workspaceId]: createWorkspaceLayout(origin.tabGroupId, [tab.id]) } })
  await act(async () => root.render(scene(session, readOnly, standalone)))
  await act(async () => await vi.waitFor(() => expect(readTerminalViewObservation({ regionId: origin.regionId,
    sessionId: session.id, runId: session.control.run.runId })?.liveReady).toBe(true)))
  const terminal = fixture.terminals.at(-1)!
  expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe('src/original.txt')
  return terminal
}
function body() { const found = container.querySelector<HTMLElement>('.xterm-screen'); expect(found).not.toBeNull(); return found! }
function menu() { return document.querySelector<HTMLElement>('[role="menu"][data-state="open"]') }
function item(label: string, root: ParentNode = menu()!) {
  const found = [...root.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find(node => (node.getAttribute('aria-label') ?? node.querySelector('span')?.textContent ?? node.textContent)?.trim() === label)
  expect(found, `Original ${label} action`).toBeDefined(); return found!
}
async function openBody(beforeMenu?: () => void) {
  await act(async () => {
    body().dispatchEvent(new PointerEvent('pointerdown', { button: 2, buttons: 2, pointerType: 'mouse', clientX: 20, clientY: 8, bubbles: true, cancelable: true }))
    beforeMenu?.()
    body().dispatchEvent(new MouseEvent('contextmenu', { button: 2, clientX: 20, clientY: 8, bubbles: true, cancelable: true }))
  })
  await vi.waitFor(() => expect(menu()).not.toBeNull())
  expect(document.querySelectorAll('[role="menu"][data-state="open"]')).toHaveLength(1)
  return menu()!
}
async function close() {
  if (menu()) await act(async () => menu()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  await vi.waitFor(() => expect(menu()).toBeNull())
}
async function terminalInfo(root: HTMLElement) {
  const trigger = item('Terminal info', root)
  await act(async () => { trigger.focus(); trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })) })
  let details: HTMLElement | null = null
  await vi.waitFor(() => { details = document.getElementById(trigger.getAttribute('aria-controls')!); expect(details).not.toBeNull() })
  return { details: details!, trigger, async back() {
    await act(async () => details!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true })))
    await vi.waitFor(() => expect(details!.isConnected).toBe(false))
    expect(document.activeElement).toBe(trigger)
  } }
}
async function openMore() {
  const trigger = container.querySelector<HTMLElement>('.agent-region-header__more')!
  expect(trigger).not.toBeNull()
  await act(async () => { trigger.focus(); trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })) })
  await vi.waitFor(() => expect(menu()).not.toBeNull())
  return menu()!
}
function dispatchMenuKey(target: HTMLElement, key: string) {
  return act(async () => target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })))
}
async function write(terminal: BrowserTerminal, text: string) { await act(async () => await new Promise<void>(done => terminal.write(text, done))) }
async function deliverOutput(startByte: number, data: string) {
  const dataBytes = new TextEncoder().encode(data), endByte = startByte + dataBytes.length
  const event: RuntimeEvent = { type: 'core', hostId: original.hostId, event: { type: 'terminal-output',
    agentSessionId: original.control.agentSessionId, run: original.control.run, dataBytes,
    evidence: { source: 'terminal-output', observedAt: 1, outputByteRange: { startByte, endByte } } } }
  expect(fixture.listeners.size, 'the original Run output consumer is subscribed').toBe(1)
  await act(async () => { for (const receive of fixture.listeners) receive(event) })
  return endByte
}
function watchFocusScopeClose(node: HTMLElement) {
  const events: Event[] = []
  node.addEventListener('focusScope.autoFocusOnUnmount', event => events.push(event))
  return async () => {
    await vi.waitFor(() => expect(events, 'the real Radix FocusScope unmount event is nonempty').toHaveLength(1))
    expect(events[0]!.defaultPrevented, 'terminal source retains responsibility for cancelling default focus').toBe(true)
  }
}
function laterChoice() {
  const button = document.createElement('button'); button.textContent = 'Later deliberate choice'; document.body.append(button); return button
}
function plainSession(): SessionSnapshot {
  return { ...original, id: 'original-terminal', kind: 'terminal', providerId: null,
    control: { kind: 'terminal', hostId: 'local', runId: 'original-terminal-run', run: { runId: 'original-terminal-run' } } }
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('OffscreenCanvas', undefined)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(vi.fn().mockReturnValue({ font: '',
    measureText: () => ({ width: 8, actualBoundingBoxDescent: 2, actualBoundingBoxAscent: 10 }) }))
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.classList.contains('xterm-char-measure-element') ? 256 : 640 })
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(16)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, top: 0, left: 0, width: 640, height: 384, right: 640, bottom: 384, toJSON() {} })
  fixture.terminals.length = 0; fixture.listeners.clear()
  vi.mocked(terminalHistoryBoundary).mockClear()
  vi.spyOn(api.sessions, 'attach').mockImplementation(async control => {
    const session = store.useAppStore.getState().sessions.find(row => row.hostId === control.hostId
      && row.control.kind === control.kind && row.control.run.runId === control.run.runId
      && (control.kind !== 'agent' || row.control.kind === 'agent' && row.control.agentSessionId === control.agentSessionId))
    expect(session, 'the fixture admits only its exact requested owner').toBeDefined()
    return attachment(session!)
  })
  vi.spyOn(api.sessions, 'detach').mockResolvedValue(undefined)
  vi.spyOn(api.sessions, 'onEvent').mockImplementation(listener => { fixture.listeners.add(listener); return () => { fixture.listeners.delete(listener) } })
  vi.spyOn(api.sessions, 'resize').mockResolvedValue({ cols: 80, rows: 24 })
  vi.spyOn(api.sessions, 'write').mockResolvedValue(undefined)
  vi.spyOn(api.sessions, 'paste').mockResolvedValue(undefined)
  vi.spyOn(api.ui, 'requestStorageFlush').mockResolvedValue(undefined)
  vi.spyOn(api.ui, 'readClipboardText').mockResolvedValue('original paste')
  copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  vi.spyOn(store, 'agentRegionExecution').mockReturnValue({ hostId: original.hostId, cwd: original.workspacePath })
  store.useAppStore.setState({ config: composerConfig, sessions: [original], agentNames: {}, agentComposerDrafts: { [original.id]: 'Original unsent draft' } })
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.replaceChildren(); store.useAppStore.setState(initial, true); fixture.listeners.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals()
})

it('the real terminal body reaches its one Agent menu, compact original tools and exact link callbacks', async () => {
  await mount()
  const opened = await openBody()
  expect(opened.classList.contains('agent-region-menu')).toBe(true)
  expect(item('Split Right', opened)).toBeDefined()
  const links = [...opened.querySelectorAll('[role="menuitem"]')].filter(node => node.getAttribute('aria-label') === 'Copy Agent Link')
  expect(links).toHaveLength(1)
  expect(item('Copy Region Link', opened)).toBeDefined()
  for (const label of ['Copy', 'Copy visible output', 'Copy all output', 'Paste', 'Select all', 'Find', 'Scroll to bottom', 'Clear terminal']) expect(item(label, opened)).toBeDefined()
  expect(item('Copy', opened).hasAttribute('data-disabled')).toBe(true)
  await act(async () => item('Copy Agent Link', opened).click())
  expect(copy).toHaveBeenCalledExactlyOnceWith(formatSessionAddress(original.control.agentSessionId))
  await openBody(); await act(async () => item('Copy Region Link').click())
  expect(copy).toHaveBeenLastCalledWith(formatRegionAddress(origin.regionId))
  expect(store.useAppStore.getState().agentComposerDrafts[original.id]).toBe('Original unsent draft')
})

it('unknown spatial observation retains one exact Agent identity from the actual terminal source', async () => {
  vi.mocked(store.agentRegionExecution).mockReturnValue(null)
  await mount({ ...original, id: 'host-qualified-original-view' }); const opened = await openBody()
  expect(opened.classList.contains('agent-region-menu')).toBe(true)
  expect([...opened.querySelectorAll('[role="menuitem"]')].filter(node => node.getAttribute('aria-label') === 'Copy Agent Link')).toHaveLength(1)
  await act(async () => item('Copy Agent Link', opened).click())
  expect(copy).toHaveBeenCalledExactlyOnceWith(formatSessionAddress(original.control.agentSessionId))
  expect(api.sessions.write).not.toHaveBeenCalled(); expect(api.sessions.paste).not.toHaveBeenCalled()
})

it('reads mouse reporting and selection from the opened real terminal and retains visible-output copying', async () => {
  const terminal = await mount()
  await write(terminal, '\u001b[?1000h')
  let opened = await openBody()
  expect(item('Copy', opened).hasAttribute('data-disabled')).toBe(true)
  expect(opened.querySelector('[role="note"]')).toBeNull()
  const info = await terminalInfo(opened)
  expect(info.details.querySelector('[role="note"]')?.textContent).toMatch(/drag/i)
  await info.back()
  await act(async () => item('Copy visible output', opened).click())
  expect(copy).toHaveBeenCalledOnce(); expect(copy.mock.calls[0]![0]).toContain('Original retained output')
  await act(async () => terminal.select(0, 0, 'src/original.txt'.length))
  opened = await openBody(); expect(item('Copy', opened).hasAttribute('data-disabled')).toBe(false)
  await act(async () => item('Copy', opened).click())
  expect(copy).toHaveBeenLastCalledWith('src/original.txt')
})

it('retains the file action resolved under the real context pointer in its original workspace', async () => {
  const reveal = vi.spyOn(api.files, 'reveal').mockResolvedValue(undefined)
  await mount(); const opened = await openBody()
  const path = opened.querySelector<HTMLElement>('[role="menuitem"][title*="src/original.txt"]')
  expect(path).not.toBeNull()
  await act(async () => path!.click())
  expect(reveal).toHaveBeenCalledExactlyOnceWith({ kind: 'workspace', workspaceId: origin.workspaceId, path: 'src/original.txt' })
})

it('the real artifact pointer opens the original file through its typed system seam', async () => {
  const openSystem = vi.spyOn(api.files, 'openSystem').mockResolvedValue(undefined)
  const terminal = await mount(); terminal.reset(); await write(terminal, 'dist/original.dmg\r\n')
  const opened = await openBody()
  expect(opened.querySelectorAll('[role="menuitem"][title*="dist/original.dmg"]')).toHaveLength(2)
  await act(async () => item('Open with system', opened).click())
  expect(openSystem).toHaveBeenCalledExactlyOnceWith({ kind: 'workspace', workspaceId: origin.workspaceId, path: 'dist/original.dmg' })
})

it.each([{ key: 'ContextMenu', code: 'ContextMenu', keyCode: 93, shiftKey: false }, { key: 'F10', code: 'F10', keyCode: 121, shiftKey: true }])(
  '$key opens from the actual xterm input without delivering a PTY key', async chord => {
    await mount(); const input = container.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')!
    expect(input).not.toBeNull(); input.focus()
    const event = new KeyboardEvent('keydown', { ...chord, bubbles: true, cancelable: true })
    await act(async () => input.dispatchEvent(event))
    await vi.waitFor(() => expect(menu()?.classList.contains('agent-region-menu')).toBe(true))
    expect(event.defaultPrevented).toBe(true); expect(item('Copy visible output')).toBeDefined()
    expect(menu()!.querySelector('[title*="src/original.txt"]')).toBeNull()
    expect(api.sessions.write).not.toHaveBeenCalled(); expect(api.sessions.paste).not.toHaveBeenCalled()
  })

it('an IME-owned menu chord does not open the terminal menu', async () => {
  await mount(); const input = container.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')!
  await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', keyCode: 121, shiftKey: true, isComposing: true, bubbles: true, cancelable: true })))
  expect(menu()).toBeNull()
})

it('More has no terminal residue after a body menu closes', async () => {
  await mount(); await openBody(); expect(item('Copy visible output')).toBeDefined(); await close()
  const opened = await openMore()
  expect([...opened.querySelectorAll('[role="menuitem"]')].some(node => node.getAttribute('aria-label') === 'Copy visible output')).toBe(false)
  expect(item('Copy Region Link', opened)).toBeDefined()
})

it('modal isolation and live output keep the original open terminal tools available', async () => {
  vi.mocked(api.sessions.attach).mockImplementation(async control => {
    expect(control).toEqual(original.control)
    return { ...attachment(original), terminal: { type: 'basic-vt', checkpoint: { runId: original.control.run.runId,
      throughByte: 0, resizeRevision: 0, size: { cols: 80, rows: 24 }, restoreSize: { cols: 80, rows: 24 },
      historyPolicy: { status: 'observed' as const, scrollbackRows: 10_000 }, restoreScrollbackRows: null, resizeAfterRestoreBytes: 0 }, restoreBytes: new TextEncoder().encode('\u001b[H'), resizes: [] } }
  })
  const terminal = await mount(), opened = await openBody()
  const source = container.querySelector<HTMLElement>('.terminal-context-source')!
  await vi.waitFor(() => expect(source.closest('[aria-hidden="true"]'), 'the actual Radix modal isolates its original surface').not.toBeNull())
  expect(source.closest('[hidden], [inert]')).toBeNull()
  const data = '\u001b[?1049h\u001b[HLive menu output\r\n', dataBytes = new TextEncoder().encode(data)
  await act(async () => {
    const event = { type: 'core', hostId: original.hostId, event: { type: 'terminal-output', run: original.control.run,
      dataBytes, evidence: { outputByteRange: { startByte: output.length, endByte: output.length + dataBytes.length } } } } as RuntimeEvent
    expect(fixture.listeners.size, 'the actual output consumer is subscribed').toBeGreaterThan(0)
    for (const listener of fixture.listeners) listener(event)
  })
  await act(async () => await vi.waitFor(() => expect(terminal.buffer.active.type).toBe('alternate')))
  await vi.waitFor(() => expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe('Live menu output'))
  expect(menu(), 'normal output preserves the same popup').toBe(opened)
  expect(opened.querySelector('[data-terminal-menu-tools]')).not.toBeNull()
  expect(opened.textContent).not.toContain('The full-screen buffer has no terminal scrollback.')
  const info = await terminalInfo(opened)
  expect(info.details.textContent).toContain('The full-screen buffer has no terminal scrollback.')
  await info.back()
  await act(async () => item('Copy visible output', opened).click())
  expect(copy).toHaveBeenCalledOnce(); expect(copy.mock.calls[0]![0]).toContain('Live menu output')
  expect(fixture.terminals).toHaveLength(1)
  expect(store.useAppStore.getState().agentComposerDrafts[original.id]).toBe('Original unsent draft')
})

it.each([false, true])('only samples live history for a mounted terminal menu (standalone=%s)', async standalone => {
  const terminal = await mount(original, false, standalone)
  const boundary = vi.mocked(terminalHistoryBoundary)
  expect(boundary).not.toHaveBeenCalled()
  let offset = await deliverOutput(output.length, 'Visible closed-menu output\r\n')
  await act(async () => await vi.waitFor(() => expect(terminal.buffer.active.getLine(2)?.translateToString(true)).toBe('Visible closed-menu output')))
  expect(boundary).not.toHaveBeenCalled()

  await act(async () => root.render(scene(original, false, standalone, false)))
  const normal = terminal.buffer.active.length
  for (let index = 0; index < 6; index++) {
    const line = `Hidden output ${index}`
    offset = await deliverOutput(offset, `${line}\r\n`)
    await act(async () => await vi.waitFor(() => expect(terminal.buffer.normal.getLine(3 + index)?.translateToString(true)).toBe(line)))
  }
  expect(boundary).not.toHaveBeenCalled()
  await act(async () => root.render(scene(original, false, standalone, true)))
  expect(boundary).not.toHaveBeenCalled()
  expect(terminal.buffer.normal.length).toBe(normal)

  const opened = await openBody()
  expect(boundary).toHaveBeenCalledTimes(1)
  offset = await deliverOutput(offset, '\u001b[?1049h\u001b[HCurrent alternate buffer')
  await act(async () => await vi.waitFor(() => expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe('Current alternate buffer')))
  expect(menu()).toBe(opened)
  expect(boundary).toHaveBeenCalledTimes(2)
  const note = 'The full-screen buffer has no terminal scrollback.'
  if (standalone) {
    expect(opened.querySelector('[role="note"]')?.textContent).toContain(note)
  } else {
    const info = await terminalInfo(opened)
    expect(info.details.querySelector('[role="note"]')?.textContent).toContain(note)
    await info.back()
  }
  await close()
  await deliverOutput(offset, '\u001b[?1049lReturned to original history')
  await act(async () => await vi.waitFor(() => expect(terminal.buffer.active.type).toBe('normal')))
  expect(boundary).toHaveBeenCalledTimes(2)
  expect(terminal.buffer.active.getLine(8)?.translateToString(true)).toBe('Hidden output 5')
  expect(fixture.terminals).toEqual([terminal])
  expect(api.sessions.attach).toHaveBeenCalledExactlyOnceWith(original.control, 0, { kind: 'terminal-read' })
  expect(api.sessions.detach).not.toHaveBeenCalled()
  expect(api.sessions.write).not.toHaveBeenCalled()
})

it.each(['pointerup', 'pointercancel', 'pointermove'])(
  'a consumed context gesture retains its tools when %s precedes the React commit', async type => {
    await mount(); const target = body()
    await act(async () => {
      target.dispatchEvent(new PointerEvent('pointerdown', { button: 0, pointerType: 'touch', pointerId: 1,
        clientX: 20, clientY: 8, bubbles: true, cancelable: true }))
      target.dispatchEvent(new MouseEvent('contextmenu', { button: 2, clientX: 20, clientY: 8, bubbles: true, cancelable: true }))
      // The source has been read synchronously, but the opening render has not committed yet.
      target.dispatchEvent(new PointerEvent(type, { pointerType: 'touch', pointerId: 1, bubbles: true, cancelable: true }))
    })
    await vi.waitFor(() => expect(menu()).not.toBeNull())
    expect(document.querySelectorAll('[role="menu"][data-state="open"]')).toHaveLength(1)
    expect(menu()!.querySelector('[data-terminal-menu-tools]')).not.toBeNull()
    expect(item('Copy visible output')).toBeDefined()
    expect(api.sessions.write).not.toHaveBeenCalled(); expect(api.sessions.paste).not.toHaveBeenCalled()
  })

it('terminal tools and the original Session details share a root and keep selection and focus when reading details', async () => {
  const terminal = await mount(), input = container.querySelector<HTMLElement>('.xterm-helper-textarea')!
  input.focus()
  await act(async () => terminal.select(0, 0, 'src/original.txt'.length))
  const opened = await openBody(), details = item('Session details', opened)
  expect(item('Split Right', opened)).toBeDefined()
  expect(item('Copy Agent Link', opened)).toBeDefined()
  expect(item('Stop Agent', opened)).toBeDefined()
  expect(item('Copy visible output', opened)).toBeDefined()
  expect(item('Copy', opened).hasAttribute('data-disabled')).toBe(false)
  await act(async () => details.focus())
  await dispatchMenuKey(details, 'ArrowRight')
  const readout = await vi.waitFor(() => {
    const child = document.getElementById(details.getAttribute('aria-controls')!)
    expect(child?.textContent).toContain(original.control.agentSessionId)
    return child!
  })
  await dispatchMenuKey(readout, 'ArrowLeft')
  await vi.waitFor(() => expect(readout.isConnected).toBe(false))
  expect(menu()).toBe(opened)
  expect(document.activeElement).toBe(details)
  expect(terminal.getSelection()).toBe('src/original.txt')
  const closed = watchFocusScopeClose(opened)
  await close(); await closed()
  expect(document.activeElement).toBe(input)
  expect(fixture.terminals).toEqual([terminal])
  expect(api.sessions.write).not.toHaveBeenCalled()
  expect(api.sessions.paste).not.toHaveBeenCalled()
})

it('Escape returns focus to the actual original xterm through its real FocusScope close event', async () => {
  await mount(); const input = container.querySelector<HTMLElement>('.xterm-helper-textarea')!
  input.focus(); const opened = await openBody(), closed = watchFocusScopeClose(opened)
  await close(); await closed()
  expect(document.activeElement).toBe(input)
})

it('a deliberate external focus after menu removal survives the deferred FocusScope callback', async () => {
  await mount(); const opened = await openBody(), closed = watchFocusScopeClose(opened), choice = laterChoice()
  await act(async () => {
    flushSync(() => opened.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(menu()).toBeNull(); choice.focus()
  })
  await closed(); expect(document.activeElement).toBe(choice)
})

it.each(['hidden', 'inert'])('clearing a %s source cannot release default FocusScope focus cancellation', async attribute => {
  await mount(); const opened = await openBody(), closed = watchFocusScopeClose(opened), choice = laterChoice()
  await act(async () => {
    const source = container.querySelector<HTMLElement>('[data-original-region]')!
    source.setAttribute(attribute, '')
    root.render(scene({ ...original, label: 'Current presentation' }))
  })
  expect(document.querySelector('[data-terminal-menu-tools]')).toBeNull()
  await act(async () => {
    flushSync(() => opened.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    choice.focus()
  })
  await closed(); expect(document.activeElement).toBe(choice)
})

it('More replacement clears the source while the previous real FocusScope still cancels default focus', async () => {
  await mount(); const opened = await openBody(), closed = watchFocusScopeClose(opened)
  expect(item('Stop Agent', opened)).toBeDefined()
  await openMore(); await closed()
  expect(menu()?.dataset.menuEntry).toBe('more')
  expect(document.querySelector('[data-terminal-menu-tools]')).toBeNull()
  expect(item('Stop Agent')).toBeDefined()
  await close(); await openBody()
  expect(item('Copy visible output')).toBeDefined()
  expect(item('Stop Agent')).toBeDefined()
})

it('touch long-press on the real terminal body uses the same Root and original tools', async () => {
  await mount()
  await act(async () => body().dispatchEvent(new PointerEvent('pointerdown', {
    button: 0, pointerId: 1, pointerType: 'touch', clientX: 20, clientY: 8, bubbles: true, cancelable: true
  })))
  await vi.waitFor(() => expect(menu()?.classList.contains('agent-region-menu')).toBe(true), { timeout: 1500 })
  expect(document.querySelectorAll('[role="menu"][data-state="open"]')).toHaveLength(1)
  expect(item('Copy visible output')).toBeDefined()
  await act(async () => body().dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, pointerType: 'touch', bubbles: true })))
  expect(api.sessions.write).not.toHaveBeenCalled()
})

it('replacing the exact Run clears the prior terminal source before another gesture', async () => {
  const first = await mount(), opened = await openBody(), closed = watchFocusScopeClose(opened)
  expect(item('Copy visible output')).toBeDefined()
  const replacement = { ...original, control: { ...original.control, run: { runId: 'replacement-menu-run' } } }
  const current = await mount(replacement)
  expect(current).not.toBe(first)
  expect(fixture.terminals).toHaveLength(2)
  expect(document.querySelector('[data-terminal-menu-tools]')).toBeNull()
  const choice = laterChoice()
  await act(async () => {
    flushSync(() => opened.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    choice.focus()
  })
  await closed(); expect(document.activeElement).toBe(choice)
  await openBody()
  expect(item('Copy visible output')).toBeDefined()
  expect(api.sessions.write).not.toHaveBeenCalled()
})

it('the writable compact Paste action reaches only its original exact control with the clipboard text', async () => {
  await mount(); const opened = await openBody()
  await act(async () => item('Paste', opened).click())
  await vi.waitFor(() => expect(api.sessions.paste).toHaveBeenCalledOnce())
  const [control, text, terminalData] = vi.mocked(api.sessions.paste).mock.calls[0]!
  expect(control).toEqual(original.control)
  expect(text).toBe('original paste'); expect(terminalData).toBe('original paste')
  expect(api.sessions.write).not.toHaveBeenCalled()
})

it('read-only body menus retain reading tools and cannot paste into the healthy original Run', async () => {
  await mount(original, true); const opened = await openBody()
  expect(item('Copy all output', opened)).toBeDefined()
  await act(async () => item('Paste', opened).click())
  await act(async () => await Promise.resolve())
  expect(api.sessions.write).not.toHaveBeenCalled(); expect(api.sessions.paste).not.toHaveBeenCalled()
  expect(store.useAppStore.getState().sessions[0]!.control).toEqual(original.control)
})

it.each([false, true])('a plain terminal preserves its tools without manufacturing Agent actions (standalone=%s)', async standalone => {
  await mount(plainSession(), false, standalone); const opened = await openBody()
  expect(item('Copy visible output', opened)).toBeDefined()
  expect(opened.textContent).not.toContain('Agent actions')
  expect([...opened.querySelectorAll('[role="menuitem"]')].some(node => node.getAttribute('aria-label') === 'Copy Agent Link' || node.textContent?.trim() === 'Stop Agent')).toBe(false)
  await act(async () => item('Copy visible output', opened).click())
  expect(copy).toHaveBeenCalledOnce(); expect(copy.mock.calls[0]![0]).toContain('Original retained output')
})

it('closed live output reaches the real buffer without publishing terminal tools through the Region parent', async () => {
  const terminal = await mount(), entries = vi.spyOn(regionMenu, 'useRegionMenuEntries')
  await openMore(); expect(entries, 'the observer sees the actual Header consumer').toHaveBeenCalled(); await close()
  entries.mockClear()
  let afterByte = output.length
  for (let i = 0; i < 12; i++) {
    const data = `live-${i}\r\n`, startByte = afterByte; afterByte += data.length
    await act(async () => {
      const event = { type: 'core', hostId: original.hostId, event: { type: 'terminal-output', run: original.control.run,
        dataBytes: new TextEncoder().encode(data), evidence: { outputByteRange: { startByte, endByte: afterByte } } } } as RuntimeEvent
      for (const listener of fixture.listeners) listener(event)
    })
  }
  await act(async () => await vi.waitFor(() => expect(Array.from({ length: terminal.buffer.active.length }, (_, i) => terminal.buffer.active.getLine(i)?.translateToString(true)).join('\n')).toContain('live-11')))
  expect(entries, 'closed terminal output does not render its sibling Header menu').not.toHaveBeenCalled()
  expect(menu()).toBeNull(); expect(api.sessions.write).not.toHaveBeenCalled()
})

it.each([false, true])('copies only this menu snapshot through focus loss (standalone=%s)', async standalone => {
  const terminal = await mount(plainSession(), false, standalone)
  const read = vi.spyOn(terminal, 'getSelection')
  await act(() => terminal.select(0, 0, 16))
  expect(read).not.toHaveBeenCalled()
  const opened = await openBody(() => terminal.clearSelection())
  expect(terminal.hasSelection()).toBe(false)
  expect(item('Copy', opened).hasAttribute('data-disabled')).toBe(false)
  await act(() => terminal.select(0, 1, 8))
  await act(async () => item('Copy', opened).click())
  expect(copy).toHaveBeenCalledExactlyOnceWith('src/original.txt')
  expect(read).toHaveBeenCalledOnce()
  await close()

  // A different gesture on trailing blank cells has a range but no copyable text.
  await act(() => terminal.select(40, 0, 4))
  expect(terminal.hasSelection()).toBe(true)
  const blank = await openBody()
  expect(item('Copy', blank).hasAttribute('data-disabled')).toBe(true)
  await act(async () => item('Copy', blank).click())
  expect(read).toHaveBeenCalledTimes(2)
  expect(copy).toHaveBeenCalledOnce()
  expect(api.sessions.write).not.toHaveBeenCalled()
})

it.each([false, true])('uses a single read per copy chord and sends empty Ctrl+C to the original Run (mac=%s)', async mac => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(mac ? 'Macintosh' : 'Linux')
  const session = plainSession(), terminal = await mount(session)
  const read = vi.spyOn(terminal, 'getSelection')
  const input = container.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')!
  const send = (modifiers: KeyboardEventInit) => act(() => {
    for (const type of ['keydown', 'keyup']) input.dispatchEvent(new KeyboardEvent(type, {
      key: 'c', code: 'KeyC', keyCode: 67, bubbles: true, cancelable: true, ...modifiers }))
  })
  await act(() => terminal.select(0, 0, 16))
  await send(mac ? { metaKey: true } : { ctrlKey: true, shiftKey: true })
  expect(copy).toHaveBeenCalledExactlyOnceWith('src/original.txt')
  expect(read).toHaveBeenCalledOnce()
  expect(api.sessions.write).not.toHaveBeenCalled()
  await act(() => terminal.select(40, 0, 4))
  expect(terminal.hasSelection()).toBe(true)
  await send({ ctrlKey: true })
  expect(read).toHaveBeenCalledTimes(2)
  expect(copy).toHaveBeenCalledOnce()
  expect(api.sessions.write).toHaveBeenCalledOnce()
  expect(vi.mocked(api.sessions.write).mock.calls[0]?.slice(0, 3)).toEqual([session.control, '\x03', 'user'])
})

it.each([false, true])('expires the previous Run’s menu snapshot (standalone=%s)', async standalone => {
  const first = await mount(original, false, standalone)
  await act(() => first.select(0, 0, 16))
  expect(item('Copy', await openBody()).hasAttribute('data-disabled')).toBe(false)
  const replacement = { ...original, control: { ...original.control, run: { runId: 'replacement-menu-run' } } }
  const current = await mount(replacement, false, standalone)
  expect(current).not.toBe(first)
  if (standalone) {
    expect(item('Copy').hasAttribute('data-disabled')).toBe(true)
    await act(async () => item('Copy').click())
  } else expect(document.querySelector('[data-terminal-menu-tools]')).toBeNull()
  expect(copy).not.toHaveBeenCalled()
  await close()
  await act(() => current.select(0, 1, 8))
  await openBody()
  await act(async () => item('Copy').click())
  expect(copy).toHaveBeenCalledExactlyOnceWith('Original')
})

it.each([false, true])('allows release before contextmenu and forgets an abandoned press (standalone=%s)', async standalone => {
  const terminal = await mount(plainSession(), false, standalone)
  const read = vi.spyOn(terminal, 'getSelection')
  const trigger = { button: 2, pointerType: 'mouse', clientX: 20, clientY: 8, bubbles: true, cancelable: true }
  await act(() => terminal.select(0, 0, 16))
  const release = () => {
    terminal.clearSelection()
    body().dispatchEvent(new PointerEvent('pointerup', trigger))
  }
  const opened = await openBody(release)
  await act(async () => item('Copy', opened).click())
  expect(copy).toHaveBeenCalledExactlyOnceWith('src/original.txt')
  expect(read).toHaveBeenCalledOnce()
  await close()

  await act(() => {
    terminal.select(0, 0, 16)
    body().dispatchEvent(new PointerEvent('pointerdown', { ...trigger, buttons: 2 }))
    release()
    body().dispatchEvent(new MouseEvent('auxclick', trigger))
  })
  expect(menu()).toBeNull()
  await act(() => {
    terminal.select(0, 1, 8)
    body().dispatchEvent(new MouseEvent('contextmenu', trigger))
  })
  await vi.waitFor(() => expect(menu()).not.toBeNull())
  await act(async () => item('Copy').click())
  expect(copy.mock.calls).toEqual([['src/original.txt'], ['Original']])
  expect(read).toHaveBeenCalledTimes(3)
})

for (const standalone of [false, true]) {
  it.each(['move', 'control', 'blur', 'cancel', 'late cancel', 'foreign pointer'] as const)(
    'binds the menu snapshot to its pointer lifetime: %s (standalone=' + standalone + ')', async scenario => {
      const control = scenario === 'control'
      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(control ? 'Macintosh' : 'Linux')
      const terminal = await mount(plainSession(), false, standalone)
      const reads = vi.spyOn(terminal, 'getSelection')
      const pointer = { button: control ? 0 : 2, ctrlKey: control, pointerType: 'mouse', pointerId: 9,
        clientX: 20, clientY: 8, bubbles: true, cancelable: true }
      const release = { ...pointer, clientX: scenario === 'move' ? 21 : 20 }
      const original = scenario === 'move' || control
      await act(() => {
        terminal.select(0, 0, 16)
        body().dispatchEvent(new PointerEvent('pointerdown', { ...pointer, buttons: control ? 1 : 2 }))
        terminal.clearSelection()
        if (scenario === 'move') body().dispatchEvent(new PointerEvent('pointermove', { ...release, buttons: 2 }))
        body().dispatchEvent(new PointerEvent('pointerup', release))
        if (scenario === 'blur') window.dispatchEvent(new Event('blur'))
        if (scenario === 'cancel') body().dispatchEvent(new PointerEvent('pointercancel', pointer))
        if (!original) terminal.select(0, 1, 8)
        if (scenario === 'late cancel') {
          body().dispatchEvent(new PointerEvent('pointerdown', { ...pointer, pointerId: 10, buttons: 2 }))
          terminal.clearSelection()
          body().dispatchEvent(new PointerEvent('pointercancel', pointer))
        }
        const menuEvent = { ...release, button: 2 }
        body().dispatchEvent(scenario === 'foreign pointer' || scenario === 'late cancel'
          ? new PointerEvent('contextmenu', { ...menuEvent, pointerId: 10 })
          : new MouseEvent('contextmenu', menuEvent))
      })
      await vi.waitFor(() => expect(menu()).not.toBeNull())
      // The open menu owns the snapshot now, including while it takes focus.
      await act(() => item('Copy').focus())
      await act(async () => item('Copy').click())
      expect(copy).toHaveBeenCalledExactlyOnceWith(original ? 'src/original.txt' : 'Original')
      expect(reads).toHaveBeenCalledTimes(original ? 1 : 2)
      expect(api.sessions.write).not.toHaveBeenCalled()
    })
}
