import { fixtureEpoch as _tailFixtureEpoch } from "../../../test/fixture-values.mjs"
const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IBufferCell, IBufferLine, ILink, ILinkHandler, ILinkProvider } from '@xterm/xterm'
import { createWorkspaceLayout } from '@agentmux/layout'

// Mount the product owner; only xterm's canvas/parser and the private API are fixtures.
// This proves provider callbacks and rendered menus, not native hit testing or a real Run.
const renderer = vi.hoisted(() => {
  const disposable = () => ({ dispose: vi.fn() })
  class Terminal {
    static instances: Terminal[] = []
    options: { linkHandler?: ILinkHandler; scrollback: number }
    cols = 80
    rows = 24
    element?: HTMLElement
    selection = ''
    cellLines: IBufferLine[] = []
    nullCell!: IBufferCell
    _core?: { _oscLinkService: { getLinkData(id: number): { uri: string } | undefined } }
    provider?: ILinkProvider
    readonly selectionListeners = new Set<() => void>()
    readonly scrollListeners = new Set<() => void>()
    selectionChanged() { this.selectionListeners.forEach(listener => listener()) }
    scrolled() { this.scrollListeners.forEach(listener => listener()) }
    data = (_data: string) => {}
    userInput = () => {}
    modes = { mouseTrackingMode: 'none' }
    buffer = { active: { type: 'normal', viewportY: 0, baseY: 0, length: 24, getLine: (index: number) => this.cellLines[index], getNullCell: () => this.nullCell } }
    constructor(options: Terminal['options']) { this.options = options; Terminal.instances.push(this) }
    loadAddon() {}
    open(root: HTMLElement) { this.element = root; root.innerHTML = '<div class="xterm-screen"></div>' }
    registerLinkProvider(provider: ILinkProvider) {
      this.provider = provider
      return { dispose: () => { if (this.provider === provider) this.provider = undefined } }
    }
    onSelectionChange = vi.fn((callback: () => void) => {
      this.selectionListeners.add(callback)
      return { dispose: () => this.selectionListeners.delete(callback) }
    })
    onScroll = vi.fn((callback: () => void) => {
      this.scrollListeners.add(callback)
      return { dispose: () => this.scrollListeners.delete(callback) }
    })
    onRender() { return disposable() }
    onData(callback: (data: string) => void) { this.data = callback; return disposable() }
    onUserInput(callback: () => void) { this.userInput = callback; return disposable() }
    onBinary() { return disposable() }
    parser = { registerOscHandler: disposable, registerCsiHandler: disposable, registerEscHandler: disposable }
    attachCustomKeyEventHandler() {}
    getSelection() { return this.selection }
    hasSelection() { return this.selection.length > 0 }
    write = vi.fn((_data: unknown, callback: () => void) => { callback() })
    focus = vi.fn()
    dispose = vi.fn()
    refresh() {}
    scrollToBottom() {}
    scrollToLine() {}
    clear() {}
    resize() {}
    paste() {}
  }
  return { Terminal, disposable }
})
vi.mock('@xterm/xterm', () => ({ Terminal: renderer.Terminal }))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {}; proposeDimensions() { return { cols: 80, rows: 24 } } } }))
vi.mock('@xterm/addon-search', () => ({ SearchAddon: class { onDidChangeResults = renderer.disposable } }))
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class { onContextLoss = renderer.disposable; dispose() {} } }))
vi.mock('../src/renderer/src/lib/terminal-theme.js', async (original) => ({
  ...await original<typeof import('../src/renderer/src/lib/terminal-theme.js')>(),
  activateTerminalUnicodeWidth: () => '11'
}))
vi.mock('../src/renderer/src/lib/terminal-viewport-sync.js', () => ({ TerminalViewportSynchronizer: class {
  beginReplay() {}; endReplay() {}; setInteractiveResize() {}; setVisible() {}; observeViewport() {}
  acceptOwnerSize() {}; dispose() {}; synchronizeCellMetrics() {}
  async startLiveSynchronization() {}
} }))
import { TerminalView } from '../src/renderer/src/components/TerminalView.js'
import { api } from '../src/renderer/src/lib/api.js'
import { useAppStore } from '../src/renderer/src/store.js'
import { terminalResourceOwnerCounts } from '../src/renderer/src/lib/terminal-resource-owners.js'
import { WorkbenchPresentationContext, type WorkbenchPresentation } from '../src/renderer/src/lib/workbench-presentation.js'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs.js'
import { moveSessionViewToWorkspace } from '../src/renderer/src/lib/move-session-view.js'
import * as sessionLinkOpening from '../src/renderer/src/lib/session-link-opening.js'
import * as navigation from '../src/renderer/src/lib/workbench-navigation-catalog.js'
import { CONFIG_VERSION, type RuntimeEvent, type SessionSnapshot } from '../src/shared/contracts.js'
import { SCRATCH_WORKSPACE_ID, scratchTopicDirectoryName } from '@agentmux/host/mote-model'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots.js'

const initial = useAppStore.getState()
const origin = { workspaceId: 'private-workspace', tabGroupId: 'private-group', tabId: 'private-tab', regionId: 'private-region' }
const session = {
  id: 'private-session', kind: 'terminal', hostId: 'local', workspacePath: _hygiene_fixturePath("private/project"),
  providerId: null, label: 'Private terminal', createdAt: _tailFixtureEpoch(0, 0, 1), updatedAt: _tailFixtureEpoch(0, 0, 1), latestOutputBytes: 0,
  status: { state: 'running', source: 'run-process', observedAt: _tailFixtureEpoch(0, 0, 1) },
  processState: 'running', control: { kind: 'terminal', hostId: 'local', runId: 'private-run', run: { runId: 'private-run' } }
} satisfies SessionSnapshot
const range = { start: { x: 1, y: 1 }, end: { x: 12, y: 1 } }
let root: Root
let element: HTMLElement
let host: HTMLElement
let terminal: InstanceType<typeof renderer.Terminal>
let openHttp: ReturnType<typeof vi.fn>
let openFile: ReturnType<typeof vi.fn>
let reportError: ReturnType<typeof vi.fn>
let receive: (event: RuntimeEvent) => void
let resized: () => void

async function installCells(text: string, cols = 80) {
  const { Terminal: NativeTerminal } = await vi.importActual<typeof import('@xterm/xterm')>('@xterm/xterm')
  const { Unicode11Addon } = await import('@xterm/addon-unicode11')
  const parsed = new NativeTerminal({ cols, rows: 24, allowProposedApi: true })
  parsed.loadAddon(new Unicode11Addon()); parsed.unicode.activeVersion = '11'
  const written = new Promise<void>(resolve => parsed.write(text, resolve))
  if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(1)
  await written
  terminal.cols = cols; terminal.nullCell = parsed.buffer.active.getNullCell()
  const native = (parsed as unknown as { _core: NonNullable<typeof terminal._core> })._core
  const declared = new Map<number, { uri: string }>()
  terminal.cellLines = Array.from({ length: parsed.buffer.active.length }, (_, y) => {
    const row = parsed.buffer.active.getLine(y)!, cells = Array.from({ length: row.length }, (_, x) => row.getCell(x)!)
    for (const cell of cells) {
      const id = (cell as { extended?: { urlId?: number } }).extended?.urlId
      const value = id ? native._oscLinkService.getLinkData(id) : undefined
      if (id && value) declared.set(id, value)
    }
    const content = row.translateToString(false)
    return { isWrapped: row.isWrapped, length: row.length, getCell: (x: number) => cells[x], translateToString: (trim = false) => trim ? content.trimEnd() : content }
  })
  terminal._core = { _oscLinkService: { getLinkData: id => declared.get(id) } }
  parsed.dispose()
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Macintosh')
  renderer.Terminal.instances = []
  let attachments = 0
  vi.spyOn(api.sessions, 'attach').mockImplementation(async () => ({
    attachmentId: `private-attachment-${++attachments}`, session,
    terminal: { type: 'unavailable', reason: 'source_gap' }, replay: [], resizeRevision: 0,
    currentSize: { cols: 80, rows: 24 }, gap: null
  }))
  vi.spyOn(api.sessions, 'detach').mockResolvedValue(undefined)
  vi.spyOn(api.sessions, 'onEvent').mockImplementation(listener => { receive = listener; return () => {} })
  vi.spyOn(api.sessions, 'write').mockResolvedValue(undefined)
  vi.spyOn(api.files, 'openSystem').mockResolvedValue(undefined)
  vi.spyOn(api.ui, 'openExternal').mockResolvedValue(undefined)
  vi.spyOn(api.ui, 'openObjectLink').mockResolvedValue(undefined)
  vi.spyOn(window, 'open').mockReturnValue(null)
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resized = callback }
    observe() {}; unobserve() {}; disconnect() {}
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const readout = this.classList.contains('terminal-link-preview')
    const x = readout ? 4 : 0, y = readout ? (this.dataset.placement === 'top' ? 4 : 436) : 0
    const width = readout ? 200 : 240, height = readout ? 40 : 480
    return { x, y, left: x, top: y, width, height, right: x + width, bottom: y + height, toJSON: () => ({}) }
  })
  openHttp = vi.fn().mockResolvedValue(undefined)
  reportError = vi.fn()
  openFile = vi.fn<typeof initial.openFile>().mockImplementation(async (_path, _group, _location, _workspace, _preview, placement) => {
    placement?.onResult?.({ placement: { status: 'created', tabId: 'file-result', regionId: 'file-result-region' },
      data: { kind: 'text', reason: null }, navigation: 'applied' })
    return true
  })
  const tab = createWorkbenchTab(origin.tabId, { regionId: origin.regionId, workspaceId: origin.workspaceId,
    kind: 'terminal', phase: 'attached', sessionId: session.id })
  useAppStore.setState({ openHttpLink: openHttp, openFile, reportError, config: {
    version: CONFIG_VERSION, hosts: [{ id: 'local', kind: 'local', label: 'Local' }], executors: {},
    appearance: { terminalTheme: 'graphite' },
    browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } },
    workspaces: [{ id: origin.workspaceId, hostId: 'local', name: 'Source project', kind: 'folder', path: session.workspacePath }]
  }, sessions: [session], tabs: { [tab.id]: tab },
    layouts: { [origin.workspaceId]: createWorkspaceLayout(origin.tabGroupId, [tab.id]) } })
  element = document.createElement('div'); host = document.createElement('div')
  host.id = 'agentmux-window-overlay-host'; host.className = 'window-overlay-host'; host.dataset.overlayHost = ''
  document.body.append(element, host); root = createRoot(element)
  await act(async () => { root.render(<TerminalView session={session} themeId="graphite" interactiveResize={false} linkOrigin={origin} autoFocus={false} />) })
  expect(renderer.Terminal.instances).toHaveLength(1)
  terminal = renderer.Terminal.instances[0]!
  await installCells('src/example.ts:3')
  expect(terminal.options.linkHandler?.activate).toBeTypeOf('function')
  expect(element.querySelector('.terminal-view__xterm--hydrating')).toBeNull()
})
afterEach(async () => {
  await act(async () => { root.unmount() })
  element.remove(); host.remove()
  expect(terminalResourceOwnerCounts()).toEqual({ terminalViews: 0, terminalAddons: 0, terminalListeners: 0 })
  vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); useAppStore.setState(initial, true)
})

function pointer(button = 0, x = 50, y = 80) {
  const event = new MouseEvent('mouseup', { button, clientX: x, clientY: y })
  element.querySelector('.terminal-view__xterm')!.dispatchEvent(new PointerEvent('pointerdown', { button, clientX: x, clientY: y, bubbles: true }))
  return event
}
async function fileLink(path = 'src/example.ts:3'): Promise<ILink> {
  await installCells(path)
  let links: ILink[] | undefined
  terminal.provider!.provideLinks(1, (result) => { links = result })
  expect(links).toHaveLength(1)
  return links![0]!
}

// Project a single bare URI through the provider registered by TerminalView.
// Only this small test fixture fabricates cells; the buffer/range tests use xterm.
function bareLink(uri: string): ILink {
  const previous = terminal.cellLines
  terminal.cellLines = [{ length: uri.length, isWrapped: false, getCell: (column: number) => ({
    getWidth: () => 1, getChars: () => uri[column] ?? ''
  }) }] as IBufferLine[]
  let found: ILink[] | undefined
  try { terminal.provider!.provideLinks(1, links => { found = links }) }
  finally { terminal.cellLines = previous }
  expect(found).toHaveLength(1)
  return found![0]!
}

const web = {
  activate: (event: MouseEvent, uri: string) => bareLink(uri).activate(event, uri),
  callbacks: {
    hover: (event: MouseEvent, uri: string) => bareLink(uri).hover?.(event, uri),
    leave: () => bareLink('https://example.test/path').leave?.(new MouseEvent('mouseleave'), 'https://example.test/path')
  }
}

it('reads imperative actions only for the terminal operation that uses them', async () => {
  await act(async () => root.render(<>
    <TerminalView session={session} themeId="graphite" interactiveResize={false} linkOrigin={origin} autoFocus={false} />
    {Array.from({ length: 7 }, (_, index) =>
      <TerminalView key={index} session={session} themeId="graphite" visible={false}
        interactiveResize={false} linkOrigin={{ ...origin, regionId: `retained-region-${index}` }} autoFocus={false} />
    )}
  </>))
  expect(renderer.Terminal.instances).toHaveLength(8)

  const onOpen = vi.fn<typeof initial.openHttpLink>().mockResolvedValue(undefined)
  await act(async () => useAppStore.setState({ openHttpLink: onOpen }))
  const state = useAppStore.getState()
  const actions = {
    openHttpLink: state.openHttpLink, reportError: state.reportError, clearRegionCaretFocus: state.clearRegionCaretFocus,
    refreshSession: state.refreshSession, recoverSession: state.recoverSession
  }
  const actionReads = vi.fn()
  await act(async () => {
    for (let publication = 0; publication < 12; publication++) {
      const next = { ...state, errorDismissed: publication % 2 === 0 }
      for (const [name, action] of Object.entries(actions)) {
        // Zustand persistence spreads enumerable state. Count consumers of the command itself.
        Object.defineProperty(next, name, { enumerable: false, get: () => { actionReads(name); return action } })
      }
      useAppStore.setState(next, true)
    }
  })
  expect(actionReads).not.toHaveBeenCalled()

  const destination = 'https://example.test/original-terminal'
  await act(async () => terminal.options.linkHandler!.activate(new MouseEvent('mouseup', { metaKey: true }), destination, range))
  expect(actionReads.mock.calls).toEqual([['openHttpLink']])
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(origin, destination, 'system', expect.objectContaining({ active: true }))
  expect(openHttp).not.toHaveBeenCalled()
})

describe('mounted Terminal object-link activation', () => {
  const source = { occurrence: { displayWorkspaceId: origin.workspaceId, groupId: origin.tabGroupId, tabId: origin.tabId, regionId: origin.regionId } }

  it('opts declared links into the same application-owned handler', () => {
    expect(terminal.options.linkHandler?.allowNonHttpProtocols).toBe(true)
  })

  it('opens the exact Ticket from parenthesized prose across a soft wrap', async () => {
    const uri = `amux://goal/original-goal#T-${'A'.repeat(43)}`
    const prefix = 'Ticket ('
    const cols = 36
    const endIndex = prefix.length + uri.length - 1
    const lastRow = Math.floor(endIndex / cols) + 1
    await installCells(`${prefix}${uri})。继续`, cols)
    const receive = vi.fn<(links: ILink[] | undefined) => void>()
    terminal.provider!.provideLinks(lastRow, receive)
    const link = receive.mock.lastCall?.[0]?.[0]
    expect(link).toMatchObject({ text: uri, range: {
      start: { x: prefix.length + 1, y: 1 }, end: { x: endIndex % cols + 1, y: lastRow }
    } })
    await act(async () => link!.activate(pointer(), link!.text, link!.range))
    expect(api.ui.openObjectLink).toHaveBeenCalledExactlyOnceWith(uri, source)
    expect(api.sessions.write).not.toHaveBeenCalled()
  })

  for (const provider of ['bare URI', 'OSC 8'] as const) {
    it(`${provider}: opens original object URIs without HTTP destinations or input`, async () => {
      const activate = provider === 'bare URI' ? web.activate : terminal.options.linkHandler!.activate
      const uri = 'amux://agent/original%2FSID%20%E4%B8%AD%E6%96%87'
      for (const modifier of [false, true]) {
        await act(async () => {
          pointer()
          activate(new MouseEvent('mouseup', { button: 0, clientX: 50, clientY: 80, metaKey: modifier }), uri, range)
        })
      }
      expect(api.ui.openObjectLink).toHaveBeenCalledTimes(2)
      expect(api.ui.openObjectLink).toHaveBeenNthCalledWith(1, uri, source)
      expect(api.ui.openObjectLink).toHaveBeenNthCalledWith(2, uri, source)
      expect(openHttp).not.toHaveBeenCalled(); expect(host.querySelector('[role="dialog"]')).toBeNull()
      expect(api.ui.openExternal).not.toHaveBeenCalled(); expect(window.open).not.toHaveBeenCalled()
      expect(api.sessions.write).not.toHaveBeenCalled(); expect(api.sessions.detach).not.toHaveBeenCalled()
      expect(renderer.Terminal.instances).toEqual([terminal])
    })

    it(`${provider}: drag, selection and right-click preserve the original workface`, async () => {
      const activate = provider === 'bare URI' ? web.activate : terminal.options.linkHandler!.activate
      const uri = 'amux://region/original-region'
      await act(async () => { pointer(); activate(new MouseEvent('mouseup', { button: 0, clientX: 140, clientY: 80 }), uri, range) })
      terminal.selection = 'selected text'
      await act(async () => activate(pointer(), uri, range))
      terminal.selection = ''
      await act(async () => activate(pointer(2), uri, range))
      await act(async () => { pointer(); activate(new MouseEvent('mouseup', { button: 0, clientX: 50, clientY: 80, ctrlKey: true }), uri, range) })
      await act(async () => { pointer(); activate(new MouseEvent('mouseup', { button: 0, clientX: 50, clientY: 80, altKey: true }), uri, range) })
      await act(async () => {
        element.querySelector('.terminal-view__xterm')!.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: 50, clientY: 80, altKey: true, bubbles: true }))
        activate(new MouseEvent('mouseup', { button: 0, clientX: 50, clientY: 80 }), uri, range)
      })
      expect(api.ui.openObjectLink).not.toHaveBeenCalled(); expect(openHttp).not.toHaveBeenCalled()
      expect(api.sessions.write).not.toHaveBeenCalled(); expect(api.ui.openExternal).not.toHaveBeenCalled()
    })

    it(`${provider}: shows object ownership in the existing passive readout`, async () => {
      const hover = provider === 'bare URI' ? web.callbacks.hover : terminal.options.linkHandler!.hover!
      await act(async () => { hover(new MouseEvent('mousemove', { clientX: 50, clientY: 80 }), 'amux://tab/original-tab', range); await vi.advanceTimersByTimeAsync(350) })
      expect(element.querySelector('.terminal-link-preview__url')?.textContent).toBe('amux://tab/original-tab')
      expect(element.querySelector('.terminal-link-preview__hint')?.textContent).toBe('AgentMux link · Click to open in AgentMux')
      expect(api.ui.openObjectLink).not.toHaveBeenCalled()
    })
  }

  it('reports an unsupported declared protocol without opening it or sending input', async () => {
    for (const uri of ['javascript:alert(1)', ('file://' + (new URL('file:///').pathname + "private/file")), 'customapp://target']) {
      await act(async () => terminal.options.linkHandler!.activate(pointer(), uri, range))
    }
    expect(reportError).toHaveBeenCalledTimes(3)
    expect(reportError.mock.calls.every(([error]) => error instanceof Error && error.message.includes('unsupported protocol'))).toBe(true)
    expect(api.ui.openObjectLink).not.toHaveBeenCalled(); expect(api.ui.openExternal).not.toHaveBeenCalled()
    expect(window.open).not.toHaveBeenCalled(); expect(api.sessions.write).not.toHaveBeenCalled()
  })

  it('keeps the exact malformed URI for the original parser and surfaces an unavailable opening', async () => {
    const unavailable = new Error('Original object navigation is unavailable')
    vi.mocked(api.ui.openObjectLink).mockRejectedValueOnce(unavailable)
    const uri = 'amux://agent/original?command=stop'
    await act(async () => terminal.options.linkHandler!.activate(pointer(), uri, range))
    expect(api.ui.openObjectLink).toHaveBeenCalledExactlyOnceWith(uri, source)
    expect(reportError).toHaveBeenCalledExactlyOnceWith(unavailable)
    expect(api.sessions.write).not.toHaveBeenCalled(); expect(api.sessions.detach).not.toHaveBeenCalled()
  })
})

const focusOrigin = { ...origin, sessionId: session.id }
const otherFocusOrigin = { workspaceId: 'private-other-display', tabGroupId: 'private-other-group',
  tabId: 'private-other-tab', regionId: 'private-other-region', sessionId: session.id }
const focusReference = (source: typeof focusOrigin | typeof otherFocusOrigin) => ({ displayWorkspaceId: source.workspaceId,
  groupId: source.tabGroupId, tabId: source.tabId, regionId: source.regionId })
async function focusTerminal(destination: 'region' | 'tab' = 'region') {
  const original = createWorkbenchTab(origin.tabId, { regionId: origin.regionId, kind: 'terminal', phase: 'attached',
    workspaceId: origin.workspaceId, sessionId: session.id }, 'Original terminal')
  const other = createWorkbenchTab(otherFocusOrigin.tabId, { regionId: otherFocusOrigin.regionId, kind: 'terminal', phase: 'attached',
    workspaceId: origin.workspaceId, sessionId: session.id }, 'Other occurrence')
  await act(async () => {
    const state = useAppStore.getState()
    useAppStore.setState({ mainSurface: 'agents', sessions: [session], agentComposerDrafts: { [session.id]: 'Original unsent input' },
      config: { ...state.config!, focus: { recentActivityHours: state.config?.focus?.recentActivityHours ?? 48, linkDestination: destination },
        workspaces: [...state.config!.workspaces, { id: otherFocusOrigin.workspaceId, name: 'Other display', kind: 'folder', hostId: 'local', path: _hygiene_fixturePath("private/display") }] },
      tabs: { [original.id]: original, [other.id]: other }, layouts: {
        [origin.workspaceId]: createWorkspaceLayout(origin.tabGroupId, [origin.tabId]),
        [otherFocusOrigin.workspaceId]: createWorkspaceLayout(otherFocusOrigin.tabGroupId, [otherFocusOrigin.tabId]) },
      agentFocus: { execution: { sessionId: session.id, reference: focusReference(focusOrigin),
        history: [{ sessionId: session.id, focusedAt: _tailFixtureEpoch(0, 0, 1) }] }, pmo: { sessionId: null } } })
    root.render(<TerminalView session={session} themeId="graphite" interactiveResize={false} linkOrigin={focusOrigin} autoFocus={false} />)
  })
}

describe('mounted Topic and Mote Terminal file references', () => {
  it.each(['topic', 'mote'] as const)('opens %s physical and relative paths through its confirmed logical resource without changing the Run', async kind => {
    const topicId = 'view:terminal-files', logicalDirectory = scratchTopicDirectoryName(topicId)
    const workspace = { id: SCRATCH_WORKSPACE_ID, hostId: 'local', name: 'Topics', kind: 'folder' as const,
      path: _hygiene_fixturePath('terminal-home/scratch') }
    const physical = _hygiene_fixturePath(`terminal-home/${kind === 'mote' ? 'motes' : 'topics'}/${logicalDirectory}`)
    const originalSession = { ...session, workspacePath: physical }, source = { ...origin, workspaceId: workspace.id }
    const tab = { ...createWorkbenchTab(source.tabId, { regionId: source.regionId, workspaceId: workspace.id,
      kind: 'terminal', phase: 'attached', sessionId: originalSession.id }), topicId }
    await act(async () => {
      useAppStore.setState(state => ({ config: { ...state.config!, workspaces: [workspace] }, sessions: [originalSession],
        mainSurface: 'workbench', tabs: { [tab.id]: tab }, layouts: { [workspace.id]: createWorkspaceLayout(source.tabGroupId, [tab.id]) },
        agentComposerDrafts: { [session.id]: 'ORIGINAL UNSENT INPUT' },
        scratchTopicSnapshots: { [workspace.id]: { scope: scratchTopicsScope(workspace), revision: 1, error: null, reading: false,
          topics: [{ id: topicId, kind, title: 'Original resource', summary: '', directoryPath: logicalDirectory,
            physicalDirectoryPath: physical, identityDirectoryPath: physical, confirmedDirectoryPaths: [physical],
            topicPath: `${logicalDirectory}/topic.md`, collaborators: [],
            ...(kind === 'mote' ? { readError: 'Optional SOUL detail could not be read.' } : {}) }] } } }))
      root.render(<TerminalView session={originalSession} themeId="graphite" interactiveResize={false} linkOrigin={source} autoFocus={false} />)
    })
    terminal = renderer.Terminal.instances.at(-1)!
    const mounted = [...renderer.Terminal.instances], attachments = vi.mocked(api.sessions.attach).mock.calls.length
    const path = 'outcome/knowledge/README.md', logicalPath = `${logicalDirectory}/${path}`
    for (const text of [`${physical}/${path}:12:3`, `知识库总入口 (${path}:12:3)`]) {
      const link = await fileLink(text)
      await act(async () => link.activate(pointer(), link.text))
    }
    expect(openFile.mock.calls.map(call => [call[0], call[2], call[3]])).toEqual(Array.from({ length: 2 }, () =>
      [logicalPath, { line: 12, column: 3 }, workspace.id]))
    expect(useAppStore.getState().sessions).toEqual([originalSession])
    expect(useAppStore.getState().tabs[tab.id]!.regions[source.regionId]).toBe(tab.regions[source.regionId])
    expect(useAppStore.getState().agentComposerDrafts[session.id]).toBe('ORIGINAL UNSENT INPUT')
    await act(async () => { terminal.userInput(); terminal.data('still usable') })
    expect(vi.mocked(api.sessions.write).mock.calls.at(-1)?.slice(0, 3)).toEqual([originalSession.control, 'still usable', 'user'])
    expect(renderer.Terminal.instances).toEqual(mounted)
    expect(api.sessions.attach).toHaveBeenCalledTimes(attachments)
    expect(api.files.openSystem).not.toHaveBeenCalled()
  })
})

describe('mounted Focus Terminal destinations', () => {
  it('plain HTTP from both real provider callbacks waits for the explicit destination in Focus', async () => {
    await focusTerminal()
    for (const destination of ['region', 'tab'] as const) {
      await act(async () => useAppStore.setState(state => ({ config: { ...state.config!, focus: { recentActivityHours: state.config?.focus?.recentActivityHours ?? 48, linkDestination: destination } } })))
      for (const activate of [web.activate, terminal.options.linkHandler!.activate]) {
        await act(async () => activate(pointer(), 'https://example.test/focus', range))
        expect(host.querySelector('[role="dialog"]')).not.toBeNull()
        const target = destination === 'region' ? 'right' : 'tab'
        const before = openHttp.mock.calls.length
        await act(async () => host.querySelector<HTMLButtonElement>(`button[data-destination="${target}"]`)!.click())
        expect(openHttp).toHaveBeenCalledTimes(before + 1)
        expect(openHttp).toHaveBeenLastCalledWith(focusOrigin, 'https://example.test/focus', target, expect.objectContaining({ active: true }))
      }
    }
    expect(openHttp).toHaveBeenCalledTimes(4)
    expect(renderer.Terminal.instances).toEqual([terminal]); expect(api.sessions.detach).not.toHaveBeenCalled()
  })

  it('Alt chooser belongs to its full same-Session occurrence and cannot drift after that reference changes', async () => {
    await focusTerminal('tab')
    const drafts = useAppStore.getState().agentComposerDrafts
    const callback = terminal.data, provider = terminal.provider, owners = terminalResourceOwnerCounts()
    const alt = () => { pointer(); return new MouseEvent('mouseup', { button: 0, clientX: 50, clientY: 80, altKey: true }) }
    await act(async () => web.activate(alt(), 'https://example.test/explicit'))
    expect(openHttp).not.toHaveBeenCalled()
    expect(host.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('Choose where to open the link')
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-destination="left"]')!.click())
    expect(openHttp).toHaveBeenCalledExactlyOnceWith(focusOrigin, 'https://example.test/explicit', 'left', expect.objectContaining({ active: true }))
    await act(async () => terminal.options.linkHandler!.activate(alt(), 'https://example.test/stale', range))
    const oldChoice = host.querySelector<HTMLButtonElement>('button[data-destination="tab"]')!
    expect(oldChoice).not.toBeNull(); terminal.selection = 'Original terminal selection'
    // Focus selects the other occurrence while the original Region keeps its own terminal.
    await act(async () => {
      expect(useAppStore.getState().focusExecutionSession(session.id, focusReference(otherFocusOrigin), { navigate: false })).toBe(true)
      root.render(<TerminalView session={session} themeId="graphite" interactiveResize={false} linkOrigin={focusOrigin} visible={false} autoFocus={false} />)
    })
    expect(useAppStore.getState().agentFocus.execution.reference).toEqual(focusReference(otherFocusOrigin))
    expect(host.querySelector('[role="dialog"]')).not.toBeNull()
    await act(async () => oldChoice.click())
    expect(openHttp).toHaveBeenCalledTimes(2)
    expect(openHttp).toHaveBeenLastCalledWith(focusOrigin, 'https://example.test/stale', 'tab', expect.objectContaining({ active: true }))
    expect(host.querySelector('[role="dialog"]')).toBeNull()
    expect(useAppStore.getState().agentFocus.execution.reference).toEqual(focusReference(otherFocusOrigin))
    expect(useAppStore.getState().agentFocus.execution.sessionId).toBe(session.id)
    expect(terminal.getSelection()).toBe('Original terminal selection')
    expect(useAppStore.getState().agentComposerDrafts).toBe(drafts)
    expect(terminal.data).toBe(callback); expect(terminal.provider).toBe(provider)
    await act(async () => {
      expect(useAppStore.getState().focusExecutionSession(session.id, focusReference(focusOrigin), { navigate: false })).toBe(true)
      root.render(<TerminalView session={session} themeId="graphite" interactiveResize={false} linkOrigin={focusOrigin} autoFocus={false} />)
    })
    await act(async () => { terminal.userInput(); terminal.data('Input remains usable') })
    expect(vi.mocked(api.sessions.write).mock.calls.map(call => call.slice(0, 3))).toEqual([[session.control, 'Input remains usable', 'user']])
    expect(renderer.Terminal.instances).toEqual([terminal]); expect(terminalResourceOwnerCounts()).toEqual(owners)
    expect(api.sessions.attach).toHaveBeenCalledOnce(); expect(api.sessions.detach).not.toHaveBeenCalled()
  })

  it('Focus preserves Cmd HTTP and system artifact exits and drag or selected-text protection with the original input owner', async () => {
    await focusTerminal()
    for (const activate of [web.activate, terminal.options.linkHandler!.activate]) {
      await act(async () => activate(new MouseEvent('mouseup', { button: 0, metaKey: true }), 'https://example.test/system', range))
      expect(openHttp).toHaveBeenLastCalledWith(focusOrigin, 'https://example.test/system', 'system', expect.objectContaining({ active: true }))
      await act(async () => { pointer(); activate(new MouseEvent('mouseup', { button: 0, clientX: 150, clientY: 80 }), 'https://example.test/drag', range) })
      terminal.selection = 'Keep selected text'
      await act(async () => activate(pointer(), 'https://example.test/selection', range))
      expect(terminal.getSelection()).toBe('Keep selected text'); terminal.selection = ''
    }
    expect(openHttp).toHaveBeenCalledTimes(2)
    const file = await fileLink('release/Example.dmg')
    await act(async () => file.activate(new MouseEvent('mouseup', { button: 0, metaKey: true }), file.text))
    expect(api.files.openSystem).toHaveBeenCalledExactlyOnceWith({ kind: 'workspace', workspaceId: origin.workspaceId, path: 'release/Example.dmg' })
    expect(openFile).not.toHaveBeenCalled(); expect(host.querySelector('[role="dialog"]')).toBeNull()
    expect(renderer.Terminal.instances).toEqual([terminal]); expect(api.sessions.detach).not.toHaveBeenCalled()
  })
})

describe('mounted Terminal link exits', () => {
  it('projects the original file scope only when the mounted terminal reads a link', async () => {
    const projection = vi.spyOn(navigation, 'workbenchNavigationCatalog')
    await act(async () => root.render(<TerminalView session={session} themeId="graphite" interactiveResize={false} linkOrigin={origin} visible={false} autoFocus={false} />))
    for (const name of ['Updated project', 'Same project renamed']) {
      await act(async () => useAppStore.setState(state => ({ config: {
        ...state.config!, workspaces: state.config!.workspaces.map(workspace => ({ ...workspace, name }))
      } })))
    }
    await act(async () => root.render(<TerminalView session={session} themeId="graphite" interactiveResize={false} linkOrigin={origin} visible autoFocus={false} />))
    expect(projection).not.toHaveBeenCalled()

    const link = await fileLink()
    expect(projection).toHaveBeenCalled()
    await act(async () => link.activate(pointer(), link.text, link.range))
    expect(openFile).toHaveBeenCalledExactlyOnceWith('src/example.ts', origin.tabGroupId, { line: 3 }, origin.workspaceId,
      undefined, expect.objectContaining({ resource: { hostId: session.hostId, path: session.workspacePath } }), undefined)
    expect(renderer.Terminal.instances).toEqual([terminal])
    expect(api.sessions.detach).not.toHaveBeenCalled()
  })

  it('rechecks a captured file link before using it in the same Store update', async () => {
    const link = await fileLink()
    await act(async () => {
      const release = pointer()
      useAppStore.setState(state => ({ config: { ...state.config!, workspaces: [] } }))
      link.activate(release, link.text, link.range)
    })
    expect(openFile).not.toHaveBeenCalled()
    expect(reportError).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('original file resource changed') }))
    expect(api.sessions.detach).not.toHaveBeenCalled()
    expect(renderer.Terminal.instances).toEqual([terminal])
  })

  it.each(['text', 'OSC 8'] as const)('opens a root filename from %s in the original Workspace', async representation => {
    const filename = 'summary-report.md'
    const visible = representation === 'text' ? filename : 'Full report'
    const content = representation === 'text' ? filename
      : `\x1b]8;;file://${session.workspacePath}/${filename}\x07${visible}\x1b]8;;\x07`
    const link = await fileLink(`Report (${content}).`)
    expect(link.range).toEqual({ start: { x: 9, y: 1 }, end: { x: 8 + visible.length, y: 1 } })
    expect(openFile).not.toHaveBeenCalled()
    await act(async () => link.activate(pointer(), link.text))
    expect(openFile).toHaveBeenCalledExactlyOnceWith(filename, origin.tabGroupId, undefined, origin.workspaceId,
      undefined, expect.objectContaining({ resource: { hostId: session.hostId, path: session.workspacePath } }), undefined)
    expect(api.files.openSystem).not.toHaveBeenCalled()
    expect(api.sessions.detach).not.toHaveBeenCalled()
  })

  it('the wrapped continuation context menu resolves the same full file in its source workspace', async () => {
    await installCells('说明 src/example.ts:3:2,', 12)
    const reveal = vi.spyOn(api.files, 'reveal').mockResolvedValue(undefined)
    await act(async () => {
      pointer(2, 70, 30)
      element.querySelector('.terminal-view__xterm')!.dispatchEvent(new MouseEvent('contextmenu', { button: 2, clientX: 70, clientY: 30, bubbles: true }))
    })
    const action = host.querySelector<HTMLElement>('[role="menuitem"][title*="src/example.ts"]')
    expect(action, host.textContent ?? '').not.toBeNull()
    await act(async () => action!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(reveal).toHaveBeenCalledWith({ kind: 'workspace', workspaceId: origin.workspaceId, path: 'src/example.ts' })
    expect(openFile).not.toHaveBeenCalled(); expect(api.files.openSystem).not.toHaveBeenCalled()
  })
  it('the actual provider consumes Unicode cell ranges and a wrapped full path from either row, keeping click owner and no IPC on hover', async () => {
    for (const [text, start] of [['说明 src/example.ts:3:2', 6], ['e\u0301 src/example.ts:3:2', 3], ['😀 src/example.ts:3:2', 4]] as const) {
      await installCells(text)
      let links: ILink[] | undefined
      terminal.provider!.provideLinks(1, value => { links = value })
      expect(links).toHaveLength(1); expect(links![0]!.range).toEqual({ start: { x: start, y: 1 }, end: { x: start + 17, y: 1 } })
    }
    await installCells('说明 src/example.ts:3:2,', 12)
    let first: ILink[] | undefined, second: ILink[] | undefined
    terminal.provider!.provideLinks(1, value => { first = value }); terminal.provider!.provideLinks(2, value => { second = value })
    expect(first).toHaveLength(1); expect(second).toHaveLength(1)
    expect(second![0]!.range).toEqual(first![0]!.range)
    expect(second![0]!.range).toEqual({ start: { x: 6, y: 1 }, end: { x: 11, y: 2 } })
    expect(api.files.openSystem).not.toHaveBeenCalled(); expect(openFile).not.toHaveBeenCalled(); expect(openHttp).not.toHaveBeenCalled()
    await act(async () => second![0]!.activate(pointer(), second![0]!.text))
    expect(openFile).toHaveBeenCalledWith('src/example.ts', origin.tabGroupId, { line: 3, column: 2 }, origin.workspaceId,
      undefined, expect.objectContaining({ resource: { hostId: session.hostId, path: session.workspacePath } }), undefined)
    expect(renderer.Terminal.instances).toEqual([terminal]); expect(api.sessions.detach).not.toHaveBeenCalled()
  })
  it('preserves Unicode prose punctuation in an expressly declared OSC 8 destination', async () => {
    const uri = 'https://例子.测试/原件，附件?q=值#说明'
    const target = new URL(uri).href
    await installCells(`\x1b]8;;${uri}\x07原件\x1b]8;;\x07，正文`)
    let links: ILink[] | undefined
    terminal.provider!.provideLinks(1, value => { links = value })
    expect(links?.map(link => [link.text, link.range])).toEqual([[target, { start: { x: 1, y: 1 }, end: { x: 4, y: 1 } }]])
    await act(async () => terminal.options.linkHandler!.activate(pointer(), uri, links![0]!.range))
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-destination="tab"]')!.click())
    expect(openHttp).toHaveBeenCalledExactlyOnceWith(origin, target, 'tab', expect.objectContaining({ active: true }))
  })
  for (const provider of ['bare URL', 'OSC 8'] as const) {
    it(`${provider}: plain primary shows menu; modifier primary opens system`, async () => {
      const activate = provider === 'bare URL' ? web.activate : terminal.options.linkHandler!.activate
      await act(async () => { activate(pointer(), 'https://example.test/path', range) })
      expect(host.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('Choose where to open the link')
      expect(host.textContent).toContain('https://example.test/path')
      expect(openHttp).not.toHaveBeenCalled()
      expect(api.ui.openExternal).not.toHaveBeenCalled()
      expect(window.open).not.toHaveBeenCalled()
      await act(async () => { host.querySelector('button[data-destination="tab"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
      expect(openHttp).toHaveBeenCalledTimes(1)
      expect(openHttp).toHaveBeenLastCalledWith(origin, 'https://example.test/path', 'tab', expect.objectContaining({ active: true, retainedRegionId: null }))
      expect(host.querySelector('[role="dialog"]')).toBeNull()
      await act(async () => { activate(pointer(), 'https://example.test/explicit-system', range) })
      expect(openHttp).toHaveBeenCalledTimes(1)
      await act(async () => { host.querySelector('button[data-destination="system"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
      expect(openHttp).toHaveBeenCalledTimes(2)
      expect(openHttp).toHaveBeenLastCalledWith(origin, 'https://example.test/explicit-system', 'system', expect.objectContaining({ active: true, retainedRegionId: null }))
      expect(host.querySelector('[role="dialog"]')).toBeNull()
      await act(async () => { activate(new MouseEvent('mouseup', { button: 0, clientX: 50, clientY: 80, metaKey: true }), 'https://example.test/path', range) })
      expect(openHttp).toHaveBeenCalledTimes(3)
      expect(openHttp).toHaveBeenLastCalledWith(origin, 'https://example.test/path', 'system', expect.objectContaining({ active: true, retainedRegionId: null }))
      expect(host.querySelector('[role="dialog"]')).toBeNull()
      expect(api.ui.openExternal).not.toHaveBeenCalled()
      expect(window.open).not.toHaveBeenCalled()
    })
    it(`${provider}: cancelling a chooser never opens and a later exact choice is consumed once`, async () => {
      const activate = provider === 'bare URL' ? web.activate : terminal.options.linkHandler!.activate
      const input = terminal.data, providerOwner = terminal.provider, owners = terminalResourceOwnerCounts()
      for (const cancel of ['Escape', 'outside'] as const) {
        await act(async () => { activate(pointer(), 'https://example.test/cancel', range) })
        expect(host.querySelector('[role="dialog"]')).not.toBeNull()
        expect(openHttp).not.toHaveBeenCalled()
        expect(api.ui.openExternal).not.toHaveBeenCalled()
        expect(window.open).not.toHaveBeenCalled()
        await act(async () => {
          if (cancel === 'Escape') document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
          else element.dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true, cancelable: true }))
        })
        expect(host.querySelector('[role="dialog"]')).toBeNull()
        expect(openHttp).not.toHaveBeenCalled()
        expect(api.ui.openExternal).not.toHaveBeenCalled()
        expect(window.open).not.toHaveBeenCalled()
      }
      await act(async () => { activate(pointer(), 'https://example.test/chosen', range) })
      expect(openHttp).not.toHaveBeenCalled()
      const choice = host.querySelector('button[data-destination="left"]')!
      expect(choice).not.toBeNull()
      await act(async () => {
        choice.dispatchEvent(new MouseEvent('click', { bubbles: true }))
        choice.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      })
      expect(openHttp).toHaveBeenCalledExactlyOnceWith(origin, 'https://example.test/chosen', 'left', expect.objectContaining({ active: true, retainedRegionId: null }))
      expect(host.querySelector('[role="dialog"]')).toBeNull()
      expect(api.ui.openExternal).not.toHaveBeenCalled()
      expect(window.open).not.toHaveBeenCalled()
      expect(renderer.Terminal.instances).toEqual([terminal])
      expect(terminal.data).toBe(input); expect(terminal.provider).toBe(providerOwner)
      expect(terminalResourceOwnerCounts()).toEqual(owners)
      expect(api.sessions.attach).toHaveBeenCalledOnce(); expect(api.sessions.detach).not.toHaveBeenCalled()
    })
    it(`${provider}: right button, drag and selection never open`, async () => {
      const activate = provider === 'bare URL' ? web.activate : terminal.options.linkHandler!.activate
      await act(async () => { activate(pointer(2), 'https://example.test/path', range) })
      expect(host.querySelector('[role="dialog"]')).toBeNull()
      await act(async () => { activate(new MouseEvent('mouseup', { button: 0, ctrlKey: true }), 'https://example.test/path', range) })
      expect(host.querySelector('[role="dialog"]')).toBeNull()
      await act(async () => { pointer(); activate(new MouseEvent('mouseup', { button: 0, clientX: 150, clientY: 80 }), 'https://example.test/path', range) })
      terminal.selection = 'selected text'
      await act(async () => { activate(pointer(), 'https://example.test/path', range) })
      expect(host.querySelector('[role="dialog"]')).toBeNull()
      expect(openHttp).not.toHaveBeenCalled()
    })
  }
  it.each(['bare URL', 'OSC 8'] as const)('%s keeps the terminal mounted while its Mote presentation owns modifier and chooser navigation above Focus', async provider => {
    const focus: WorkbenchPresentation = { active: true, retainedRegionId: null, surface: 'focus', onSelectRegion: vi.fn() }
    const mote: WorkbenchPresentation = { active: true, retainedRegionId: null, surface: 'mote', onSelectRegion: vi.fn() }
    const render = (presentation: WorkbenchPresentation) => <WorkbenchPresentationContext.Provider value={presentation}>
      <TerminalView session={session} themeId="graphite" interactiveResize={false} linkOrigin={origin} autoFocus={false} />
    </WorkbenchPresentationContext.Provider>
    await act(async () => {
      useAppStore.setState({ mainSurface: 'agents' })
      root.render(render(focus))
    })
    terminal = renderer.Terminal.instances.at(-1)!
    const mounted = [...renderer.Terminal.instances]
    vi.mocked(api.sessions.attach).mockClear(); vi.mocked(api.sessions.detach).mockClear()
    await act(async () => root.render(render(mote)))
    const activate = provider === 'bare URL' ? web.activate : terminal.options.linkHandler!.activate
    await act(async () => activate(new MouseEvent('mouseup', { button: 0, metaKey: true }), 'https://example.test/mote', range))
    expect(openHttp).toHaveBeenLastCalledWith(origin, 'https://example.test/mote', 'system', mote)
    await act(async () => activate(pointer(), 'https://example.test/held-mote', range))
    await act(async () => root.render(render(focus)))
    await act(async () => host.querySelector('button[data-destination="right"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(openHttp).toHaveBeenLastCalledWith(origin, 'https://example.test/held-mote', 'right', mote)
    expect(renderer.Terminal.instances).toEqual(mounted)
    expect(api.sessions.attach).not.toHaveBeenCalled(); expect(api.sessions.detach).not.toHaveBeenCalled()
  })
  it.each(['bare URL', 'OSC 8'] as const)('%s uses a foreign display occurrence for navigation and keeps OS files in the original resource without rebuilding the terminal', async provider => {
    const reference = { displayWorkspaceId: 'foreign-display', groupId: 'foreign-group', tabId: origin.tabId, regionId: 'another-selected-region' }
    const presentation: WorkbenchPresentation = { active: true, retainedRegionId: null, surface: 'mote', reference, onSelectRegion: vi.fn() }
    const render = (value: WorkbenchPresentation) => <WorkbenchPresentationContext.Provider value={value}>
      <TerminalView session={session} themeId="graphite" interactiveResize={false} linkOrigin={origin} autoFocus={false} />
    </WorkbenchPresentationContext.Provider>
    await act(async () => root.render(render({ ...presentation, reference: undefined })))
    terminal = renderer.Terminal.instances.at(-1)!
    const mounted = [...renderer.Terminal.instances]
    const resource = useAppStore.getState().config!.workspaces[0]!
    await act(async () => {
      const config = useAppStore.getState().config!
      useAppStore.setState({ mainSurface: 'agents', config: { ...config,
        hosts: [...config.hosts, { id: 'foreign-host', kind: 'ssh', label: 'Foreign Host', hostname: 'foreign.invalid' } as typeof config.hosts[number]],
        workspaces: [...config.workspaces, { ...resource, id: reference.displayWorkspaceId, hostId: 'foreign-host', path: _hygiene_fixturePath("foreign/display") }] },
        layouts: { [reference.displayWorkspaceId]: createWorkspaceLayout(reference.groupId, [origin.tabId]) } })
      root.render(render(presentation))
    })
    vi.mocked(api.sessions.attach).mockClear(); vi.mocked(api.sessions.detach).mockClear()
    const expectedOrigin = { ...origin, workspaceId: reference.displayWorkspaceId, tabGroupId: reference.groupId, tabId: reference.tabId }
    const activate = provider === 'bare URL' ? web.activate : terminal.options.linkHandler!.activate
    await act(async () => activate(new MouseEvent('mouseup', { button: 0, metaKey: true }), 'https://example.test/foreign-display', range))
    expect(openHttp).toHaveBeenLastCalledWith(expectedOrigin, 'https://example.test/foreign-display', 'system', presentation)
    await act(async () => activate(pointer(), 'https://example.test/foreign-chooser', range))
    await act(async () => host.querySelector('button[data-destination="right"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(openHttp).toHaveBeenLastCalledWith(expectedOrigin, 'https://example.test/foreign-chooser', 'right', presentation)
    await act(async () => root.render(render({ ...presentation, surface: 'space' })))
    const file = await fileLink()
    await act(async () => file.activate(pointer(), file.text))
    expect(openFile).toHaveBeenCalledOnce()
    expect(openFile).toHaveBeenCalledWith('src/example.ts', expect.any(String), { line: 3 }, origin.workspaceId,
      undefined, expect.objectContaining({ resource: { hostId: session.hostId, path: session.workspacePath } }), undefined)
    const artifact = await fileLink('release/Example.dmg')
    await act(async () => artifact.activate(pointer(), artifact.text))
    expect(api.files.openSystem).toHaveBeenCalledWith({ kind: 'workspace', workspaceId: origin.workspaceId, path: 'release/Example.dmg' })
    expect(renderer.Terminal.instances).toEqual(mounted)
    expect(api.sessions.attach).not.toHaveBeenCalled(); expect(api.sessions.detach).not.toHaveBeenCalled()
  })
  it.each(['mote', 'survey'] as const)('%s ordinary File links stay in the local Region and consume only the latest callback for the same occurrence', async surface => {
    const reference = { displayWorkspaceId: origin.workspaceId, groupId: origin.tabGroupId, tabId: origin.tabId, regionId: origin.regionId }
    const originalSelect = vi.fn(), latestSelect = vi.fn(), foreignSelect = vi.fn()
    const presentation: WorkbenchPresentation = { active: true, retainedRegionId: null, surface, reference, onSelectRegion: originalSelect }
    const render = (value: WorkbenchPresentation) => <WorkbenchPresentationContext.Provider value={value}>
      <TerminalView session={session} themeId="graphite" interactiveResize={false} linkOrigin={origin} autoFocus={false} />
    </WorkbenchPresentationContext.Provider>
    const open = vi.spyOn(sessionLinkOpening, 'openSessionFileLink').mockResolvedValue(undefined)
    await act(async () => root.render(render(presentation)))
    terminal = renderer.Terminal.instances.at(-1)!
    const mounted = [...renderer.Terminal.instances]
    vi.mocked(api.sessions.attach).mockClear(); vi.mocked(api.sessions.detach).mockClear()
    const file = await fileLink()
    await act(async () => file.activate(pointer(), file.text))
    expect(open).toHaveBeenCalledOnce()
    expect(open).toHaveBeenCalledWith({ ...origin, sessionId: session.id }, expect.objectContaining({ kind: 'session' }),
      'src/example.ts', { line: 3 }, 'right', surface, expect.objectContaining({ reference, surface }))
    const callback = open.mock.calls[0]![6]!.onSelectRegion!
    await act(async () => root.render(render({ ...presentation, reference: { ...reference, regionId: 'sibling-region' }, onSelectRegion: latestSelect })))
    await act(async () => callback('file-region'))
    expect(latestSelect).toHaveBeenCalledWith('file-region')
    expect(originalSelect).not.toHaveBeenCalled()
    await act(async () => root.render(render({ ...presentation, reference: undefined, onSelectRegion: foreignSelect })))
    await act(async () => callback('unconfirmed-parent-region'))
    expect(foreignSelect).not.toHaveBeenCalled()
    await act(async () => root.render(render({ ...presentation, reference: { ...reference, groupId: 'another-occurrence' }, onSelectRegion: foreignSelect })))
    await act(async () => callback('late-file-region'))
    expect(foreignSelect).not.toHaveBeenCalled()
    expect(latestSelect).toHaveBeenCalledOnce()
    expect(renderer.Terminal.instances).toEqual(mounted)
    expect(api.sessions.attach).not.toHaveBeenCalled(); expect(api.sessions.detach).not.toHaveBeenCalled()
  })
  it('keeps an unaddressed legacy File callback only while both presentations stay unaddressed', async () => {
    const originalSelect = vi.fn(), latestSelect = vi.fn(), addressedSelect = vi.fn()
    const presentation: WorkbenchPresentation = { active: true, retainedRegionId: null, surface: 'space', onSelectRegion: originalSelect }
    const render = (value: WorkbenchPresentation) => <WorkbenchPresentationContext.Provider value={value}>
      <TerminalView session={session} themeId="graphite" interactiveResize={false} linkOrigin={origin} autoFocus={false} />
    </WorkbenchPresentationContext.Provider>
    const open = vi.spyOn(sessionLinkOpening, 'openSessionFileLink').mockResolvedValue(undefined)
    await act(async () => root.render(render(presentation)))
    terminal = renderer.Terminal.instances.at(-1)!
    const file = await fileLink()
    await act(async () => file.activate(pointer(), file.text))
    expect(open).toHaveBeenCalledOnce()
    const callback = open.mock.calls[0]![6]!.onSelectRegion!
    await act(async () => root.render(render({ ...presentation, onSelectRegion: latestSelect })))
    await act(async () => callback('legacy-file-region'))
    expect(latestSelect).toHaveBeenCalledWith('legacy-file-region')
    expect(originalSelect).not.toHaveBeenCalled()
    await act(async () => root.render(render({ ...presentation, onSelectRegion: addressedSelect,
      reference: { displayWorkspaceId: origin.workspaceId, groupId: origin.tabGroupId, tabId: origin.tabId, regionId: origin.regionId } })))
    await act(async () => callback('late-legacy-file-region'))
    expect(addressedSelect).not.toHaveBeenCalled()
    expect(latestSelect).toHaveBeenCalledOnce()
  })
  it.each([['region', 'right'], ['tab', 'tab']] as const)('Focus ordinary File links consume the existing %s preference', async (preference, destination) => {
    const presentation: WorkbenchPresentation = { active: true, retainedRegionId: null, surface: 'focus' }
    const open = vi.spyOn(sessionLinkOpening, 'openSessionFileLink').mockResolvedValue(undefined)
    await act(async () => {
      const config = useAppStore.getState().config!
      useAppStore.setState({ mainSurface: 'agents', config: { ...config, focus: { recentActivityHours: 48, linkDestination: preference } } })
      root.render(<WorkbenchPresentationContext.Provider value={presentation}>
        <TerminalView session={session} themeId="graphite" interactiveResize={false} linkOrigin={origin} autoFocus={false} />
      </WorkbenchPresentationContext.Provider>)
    })
    terminal = renderer.Terminal.instances.at(-1)!
    const file = await fileLink()
    await act(async () => file.activate(pointer(), file.text))
    expect(open).toHaveBeenCalledWith({ ...origin, sessionId: session.id }, expect.objectContaining({ kind: 'session' }),
      'src/example.ts', { line: 3 }, destination, 'focus', expect.objectContaining({ surface: 'focus' }))
  })
  it.each(['bare', 'osc8'] as const)('opens and reveals the original %s file URI without borrowing its label', async representation => {
    const path = 'src/发布文件 :42.mp4'
    const uri = 'file://' + session.workspacePath + '/src/' + encodeURIComponent('发布文件 :42.mp4')
    const text = representation === 'bare' ? '详见' + uri + '。' : '\x1b]8;;' + uri + '\x07链接\x1b]8;;\x07'
    const x = representation === 'bare' ? 14 : 1
    const reveal = vi.spyOn(api.files, 'reveal').mockResolvedValue(undefined)
    const file = await fileLink(text)
    expect(file.text).toBe(path)
    await act(async () => { file.activate(pointer(0, x, 5), file.text) })
    expect(openFile).toHaveBeenCalledOnce()
    expect(openFile.mock.calls[0]?.slice(0, 4)).toEqual([path, origin.tabGroupId, undefined, origin.workspaceId])
    expect(openHttp).not.toHaveBeenCalled()

    await act(async () => {
      pointer(2, x, 5)
      element.querySelector('.terminal-view__xterm')!.dispatchEvent(new MouseEvent('contextmenu',
        { button: 2, clientX: x, clientY: 5, bubbles: true, cancelable: true }))
    })
    const action = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find(item => item.textContent?.includes('Reveal in Finder'))
    expect(action).toBeDefined()
    await act(async () => { action!.click() })
    expect(reveal).toHaveBeenCalledExactlyOnceWith({ kind: 'workspace', workspaceId: origin.workspaceId, path })
    expect(openFile).toHaveBeenCalledOnce()
  })

  it('opens the enclosed dotted directory and Chinese video filename shown in the terminal report', async () => {
    const path = '.artifacts/promo-v4-promotion/AgentMux-v4-经典Mote晋升版.mp4'
    const file = await fileLink('产物（' + path + '）')
    expect(file.text).toBe(path)
    await act(async () => { file.activate(pointer(0, 20, 5), file.text) })
    expect(openFile.mock.calls[0]?.slice(0, 4)).toEqual([path, origin.tabGroupId, undefined, origin.workspaceId])
    expect(openHttp).not.toHaveBeenCalled()
  })

  it.each(['path', 'osc8'] as const)('opens a registered local report from another Workspace via %s', async representation => {
    const path = '.local/state/report.md'
    const workspace = { id: 'registered-report', hostId: 'local', kind: 'folder' as const, name: 'Report owner', path: session.workspacePath + '-other' }
    const config = useAppStore.getState().config!
    await act(async () => useAppStore.setState({ config: { ...config, workspaces: [...config.workspaces, workspace] } }))
    const absolute = workspace.path + '/' + path
    const text = representation === 'path' ? '(' + absolute + ')' : '\x1b]8;;file://' + absolute + '\x07report\x1b]8;;\x07'
    const file = await fileLink(text)
    await act(async () => file.activate(pointer(), file.text))
    expect(openFile.mock.calls.map(call => call.slice(0, 4))).toEqual([[path, origin.tabGroupId, undefined, workspace.id]])
    expect(openFile.mock.calls[0]?.[5]).toMatchObject({ resource: { hostId: 'local', path: workspace.path }, fileOnly: true })
    expect(useAppStore.getState().tabs[origin.tabId]?.regions[origin.regionId]).toMatchObject({ sessionId: session.id })
    expect(reportError).not.toHaveBeenCalled()
    await act(async () => useAppStore.setState({ config }))
    await act(async () => file.activate(pointer(), file.text))
    expect(openFile).toHaveBeenCalledOnce()
    expect(reportError).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('registered file Workspace changed') }))
  })

  it('keeps original local Terminal file actions after moving the display to SSH', async () => {
    const state = useAppStore.getState(), config = state.config!
    const remote = { id: 'remote-display', hostId: 'remote', kind: 'folder' as const, name: 'SSH display', path: session.workspacePath + '-remote' }
    const moved = moveSessionViewToWorkspace({ tabs: state.tabs, layouts: state.layouts, sessionId: session.id,
      regionId: origin.regionId, targetWorkspaceId: remote.id, workspaceIds: [origin.workspaceId, remote.id],
      mint: { tabId: 'moved-tab', regionId: 'moved-region', tabGroupId: 'remote-group' } })
    if (moved.kind !== 'moved') throw new Error('The original Terminal display must move')
    const retired = terminal, previousProvider = retired.provider
    const movedOrigin = { ...moved.target, tabGroupId: 'remote-group', sessionId: session.id }
    expect(movedOrigin.regionId).not.toBe(origin.regionId)
    await act(async () => {
      useAppStore.setState({ tabs: moved.tabs, layouts: moved.layouts, config: { ...config,
        hosts: [...config.hosts, { id: 'remote', kind: 'ssh', label: 'Remote host', hostname: 'fixture' }],
        workspaces: [...config.workspaces, remote] } })
      root.render(<TerminalView key={movedOrigin.regionId} session={session} themeId="graphite" interactiveResize={false} linkOrigin={movedOrigin} autoFocus={false} />)
    })
    terminal = renderer.Terminal.instances.at(-1)!
    expect(retired.dispose).toHaveBeenCalledOnce()
    expect(retired.provider).toBeUndefined()
    expect(terminal.provider).not.toBe(previousProvider)
    expect(api.sessions.detach).toHaveBeenCalledExactlyOnceWith('private-attachment-1')
    expect(vi.mocked(api.sessions.attach).mock.calls.map(([control]) => control)).toEqual([session.control, session.control])
    const artifact = await fileLink('release/Example.dmg')
    await act(async () => artifact.activate(pointer(), artifact.text))
    expect(api.files.openSystem).toHaveBeenCalledExactlyOnceWith({ kind: 'workspace', workspaceId: origin.workspaceId, path: 'release/Example.dmg' })
    expect(useAppStore.getState().sessions[0]).toBe(session)
    expect(renderer.Terminal.instances).toEqual([retired, terminal])

    await act(async () => useAppStore.setState(current => ({ config: { ...current.config!, workspaces: [remote] } })))
    await act(async () => artifact.activate(pointer(), artifact.text))
    expect(api.files.openSystem).toHaveBeenCalledOnce()
    expect(reportError).toHaveBeenCalled()
  })

  it('file primary retains editor/system seam, while right-button and drag do not open', async () => {
    const file = await fileLink()
    await act(async () => { file.activate(pointer(2), file.text) })
    expect(openFile).not.toHaveBeenCalled()
    expect(api.files.openSystem).not.toHaveBeenCalled()
    await act(async () => { file.activate(new MouseEvent('mouseup', { button: 0, ctrlKey: true }), file.text) })
    expect(openFile).not.toHaveBeenCalled()
    await act(async () => { pointer(); file.activate(new MouseEvent('mouseup', { button: 0, clientX: 150, clientY: 80 }), file.text) })
    expect(openFile).not.toHaveBeenCalled()
    await act(async () => { file.activate(pointer(), file.text) })
    expect(openFile).toHaveBeenCalledWith('src/example.ts', origin.tabGroupId, { line: 3 }, origin.workspaceId,
      undefined, expect.objectContaining({ resource: { hostId: session.hostId, path: session.workspacePath } }), undefined)
    const artifact = await fileLink('release/Example.dmg')
    await act(async () => { artifact.activate(pointer(2), artifact.text) })
    expect(api.files.openSystem).not.toHaveBeenCalled()
    await act(async () => { artifact.activate(pointer(), artifact.text) })
    expect(api.files.openSystem).toHaveBeenCalledWith({ kind: 'workspace', workspaceId: origin.workspaceId, path: 'release/Example.dmg' })
    expect(openHttp).not.toHaveBeenCalled()
  })
})

describe('mounted passive link readout', () => {
  function expectPreviewListeners(active: boolean) {
    expect([terminal.selectionListeners.size, terminal.scrollListeners.size]).toEqual(active ? [1, 1] : [0, 0])
    expect(terminalResourceOwnerCounts().terminalListeners).toBe(active ? 10 : 8)
  }

  it('keeps idle selection and scroll subscriptions at zero across live writes and retained views', async () => {
    const dataBytes = Uint8Array.of(65)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50)
      for (let startByte = 0; startByte < 32; startByte++) {
        receive({ type: 'core', hostId: session.hostId, event: { type: 'terminal-output', run: session.control.run,
          dataBytes, evidence: { source: 'terminal-output', observedAt: _tailFixtureEpoch(0, 0, 2), run: session.control.run,
            outputByteRange: { startByte, endByte: startByte + 1 } } } })
        await vi.advanceTimersByTimeAsync(50)
      }
    })
    expect(terminal.write).toHaveBeenCalledTimes(32)
    expectPreviewListeners(false)
    await act(async () => root.render(<>
      <TerminalView session={session} themeId="graphite" interactiveResize={false} linkOrigin={origin} autoFocus={false} />
      {Array.from({ length: 7 }, (_, index) =>
        <TerminalView key={index} session={session} themeId="graphite" visible={false}
          interactiveResize={false} linkOrigin={{ ...origin, regionId: `retained-region-${index}` }} autoFocus={false} />
      )}
    </>))
    expect(renderer.Terminal.instances).toHaveLength(8)
    for (const view of renderer.Terminal.instances) {
      expect(view.onSelectionChange).not.toHaveBeenCalled()
      expect(view.onScroll).not.toHaveBeenCalled()
    }
    expect(terminalResourceOwnerCounts().terminalListeners).toBe(8 * 8)
  })

  it('releases rejected and superseded hover listeners without letting late callbacks cancel the next preview', async () => {
    const hover = (name: string) => web.callbacks.hover(new MouseEvent('mousemove', { clientY: 80 }), 'https://example.test/' + name)
    await act(async () => { hover('rejected') })
    expectPreviewListeners(true)
    terminal.selection = 'selected before the delay'
    await act(async () => { vi.advanceTimersByTime(350) })
    expectPreviewListeners(false)
    expect(element.querySelector('[role="tooltip"]')).toBeNull()
    terminal.selection = ''
    await act(async () => { hover('old') })
    const [oldScroll] = terminal.scrollListeners, [oldSelection] = terminal.selectionListeners
    await act(async () => { hover('next'); oldScroll!(); vi.advanceTimersByTime(350); oldSelection!() })
    expectPreviewListeners(true)
    expect(element.querySelector('[role="tooltip"]')?.textContent).toContain('https://example.test/next')
    await act(async () => { terminal.scrolled() })
    expectPreviewListeners(false)
    expect(element.querySelector('[role="tooltip"]')).toBeNull()
  })
  it('delays a stable edge readout away from the link, without changing grid or input', async () => {
    await act(async () => { web.callbacks.hover(new MouseEvent('mousemove', { clientX: 50, clientY: 80 }), 'https://example.test/path') })
    await act(async () => { vi.advanceTimersByTime(100) })
    expect(element.querySelector('[role="tooltip"]')).toBeNull()
    await act(async () => { vi.advanceTimersByTime(500) })
    const readout = element.querySelector<HTMLElement>('[role="tooltip"]')!
    expect(readout.querySelector('.terminal-link-preview__url')?.textContent).toBe('https://example.test/path')
    expect(readout.querySelector('.terminal-link-preview__hint')?.textContent).toBe('Web link · Click to choose · ⌘+click: system')
    expect(readout.dataset.placement).toBe('bottom')
    expect(readout.style.left).toBe('')
    expect(readout.querySelector('button, kbd, svg')).toBeNull()
    expect(renderer.Terminal.instances).toEqual([terminal])
    expect([terminal.cols, terminal.rows]).toEqual([80, 24])
    await act(async () => { terminal.userInput(); terminal.data('still usable') })
    expect(vi.mocked(api.sessions.write).mock.calls.at(-1)?.slice(0, 3)).toEqual([session.control, 'still usable', 'user'])
  })
  it('OSC 8 and file callbacks share the delayed passive readout and leave cleanup', async () => {
    const file = await fileLink()
    await installCells('\r\n'.repeat(12) + 'src/example.ts:3')
    for (const link of [terminal.options.linkHandler!, file]) {
      await act(async () => { link.hover!(new MouseEvent('mousemove', { clientX: 50, clientY: 400 }), link === file ? file.text : 'https://example.test/path', range); vi.advanceTimersByTime(500) })
      expect(element.querySelector<HTMLElement>('[role="tooltip"]')?.dataset.placement).toBe('top')
      await act(async () => { link.leave!(new MouseEvent('mouseleave'), '', range) })
      expect(element.querySelector('[role="tooltip"]')).toBeNull()
    }
  })
  it.each([
    ['editor path', 'src/example.ts:3:2', 'Workspace file · Click to open file'],
    ['system-opened artifact', 'release/Example.dmg', 'Workspace file · Click to open with system']
  ])('labels the Workspace %s with its source and action without opening on hover', async (_name, path, description) => {
    const file = await fileLink(path)
    await act(async () => {
      file.hover!(new MouseEvent('mousemove', { clientX: 50, clientY: 80 }), file.text, file.range)
      await vi.advanceTimersByTimeAsync(350)
    })
    const readout = element.querySelector<HTMLElement>('[role="tooltip"]')
    expect(readout?.querySelector('.terminal-link-preview__url')?.textContent).toBe(path)
    expect(readout?.querySelector('.terminal-link-preview__hint')?.textContent).toBe(description)
    await act(async () => { file.leave!(new MouseEvent('mouseleave'), file.text, file.range) })
    expect(openFile).not.toHaveBeenCalled()
    expect(api.files.openSystem).not.toHaveBeenCalled()
  })
  it('unmount cancels the pending hover timer with the terminal owner', async () => {
    // Drain the mount's one-time focus animation frame before isolating the hover timer.
    await act(async () => { vi.advanceTimersByTime(20) })
    await act(async () => { web.callbacks.hover(new MouseEvent('mousemove', { clientX: 50, clientY: 80 }), 'https://example.test/path') })
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    await act(async () => { root.unmount() })
    expect(vi.getTimerCount()).toBe(0)
    expect([terminal.selectionListeners.size, terminal.scrollListeners.size]).toEqual([0, 0])
    expect(terminal.dispose).toHaveBeenCalledOnce()
  })
  it('suppresses a readout over real dense corner cells without changing the link exit or grid', async () => {
    await installCells(Array.from({ length: 24 }, (_, y) => `history ${y} src/example.ts`).join('\r\n'))
    await act(async () => { web.callbacks.hover(new MouseEvent('mousemove', { clientX: 50, clientY: 80 }), 'https://example.test/path'); vi.advanceTimersByTime(500) })
    expect(element.querySelector('[role="tooltip"]')).toBeNull()
    expectPreviewListeners(false)
    expect(terminal.cellLines).toHaveLength(24)
    expect(terminal.cellLines[23]!.getCell(0)!.getChars()).toBe('h')
    await act(async () => web.activate(new MouseEvent('mouseup', { metaKey: true }), 'https://example.test/path'))
    expect(openHttp).toHaveBeenCalledWith(origin, 'https://example.test/path', 'system', expect.objectContaining({ active: true, retainedRegionId: null }))
    expect(renderer.Terminal.instances).toEqual([terminal]); expect([terminal.cols, terminal.rows]).toEqual([80, 24])
    expect(api.sessions.detach).not.toHaveBeenCalled()
  })
  it('clears before live bytes paint and blocks a new readout throughout a deferred in-flight write', async () => {
    await act(async () => { web.callbacks.hover(new MouseEvent('mousemove', { clientX: 50, clientY: 80 }), 'https://example.test/path'); vi.advanceTimersByTime(500) })
    const oldReadout = element.querySelector<HTMLElement>('[role="tooltip"]')!
    expect(oldReadout.style.visibility).toBe('visible')
    let complete!: () => void
    terminal.write.mockImplementation((_data, callback) => { expect(oldReadout.style.visibility).toBe('hidden'); complete = callback })
    const data = new TextEncoder().encode('later bytes')
    await act(async () => {
      receive({ type: 'core', hostId: session.hostId, event: { type: 'terminal-output', run: session.control.run,
        dataBytes: data, evidence: { source: 'terminal-output', observedAt: _tailFixtureEpoch(0, 0, 2), run: session.control.run,
          outputByteRange: { startByte: 0, endByte: data.byteLength } } } })
      await vi.advanceTimersByTimeAsync(50)
    })
    expect(terminal.write).toHaveBeenCalledOnce(); expect(complete).toBeTypeOf('function')
    expectPreviewListeners(false)
    expect(element.querySelector('[role="tooltip"]')).toBeNull()
    await act(async () => { web.callbacks.hover(new MouseEvent('mousemove', { clientX: 50, clientY: 80 }), 'https://example.test/path'); vi.advanceTimersByTime(500) })
    expect(element.querySelector('[role="tooltip"]')).toBeNull()
    await act(async () => { complete(); await vi.advanceTimersByTimeAsync(1) })
    await act(async () => { web.callbacks.hover(new MouseEvent('mousemove', { clientX: 50, clientY: 80 }), 'https://example.test/path'); vi.advanceTimersByTime(500) })
    expect(element.querySelector<HTMLElement>('[role="tooltip"]')?.style.visibility).toBe('visible')
    expect(renderer.Terminal.instances).toEqual([terminal])
  })
  it.each(['remount', 'Run change'] as const)('late writes and link callbacks cannot clear a new preview after a %s', async mode => {
    let completeOldWrite!: () => void
    const oldTerminal = terminal
    const retired = oldTerminal.options.linkHandler!
    oldTerminal.write.mockImplementation((_data, callback) => { completeOldWrite = callback })
    const dataBytes = new TextEncoder().encode('pending old bytes')
    await act(async () => {
      receive({ type: 'core', hostId: session.hostId, event: { type: 'terminal-output', run: session.control.run,
        dataBytes, evidence: { source: 'terminal-output', observedAt: _tailFixtureEpoch(0, 0, 2), run: session.control.run,
          outputByteRange: { startByte: 0, endByte: dataBytes.byteLength } } } })
      await vi.advanceTimersByTimeAsync(50)
    })
    expect(oldTerminal.write).toHaveBeenCalledOnce(); expect(completeOldWrite).toBeTypeOf('function')
    const replacement = mode === 'remount' ? session : { ...session, control: {
      ...session.control, runId: 'replacement-run', run: { runId: 'replacement-run' }
    } }
    vi.mocked(api.sessions.attach).mockResolvedValueOnce({
      attachmentId: 'replacement-attachment', session: replacement,
      terminal: { type: 'unavailable', reason: 'source_gap' }, replay: [], resizeRevision: 0,
      currentSize: { cols: 80, rows: 24 }, gap: null
    })
    await act(async () => { root.render(<TerminalView key={mode === 'remount' ? 'replacement-owner' : undefined}
      session={replacement} themeId="graphite" interactiveResize={false} linkOrigin={origin} autoFocus={false} />) })
    expect(oldTerminal.dispose).toHaveBeenCalledOnce(); expect(renderer.Terminal.instances).toHaveLength(2)
    terminal = renderer.Terminal.instances[1]!
    await installCells('new owner')
    await act(async () => { web.callbacks.hover(new MouseEvent('mousemove', { clientX: 50, clientY: 80 }), 'https://example.test/new'); vi.advanceTimersByTime(500) })
    const readout = element.querySelector<HTMLElement>('[role="tooltip"]')!
    expect(readout?.style.visibility).toBe('visible'); expect(readout.textContent).toContain('https://example.test/new')
    // Real xterm disposal may drop this callback forever. If it arrives, it still belongs to the old owner.
    await act(async () => {
      completeOldWrite()
      await vi.advanceTimersByTimeAsync(1)
      retired.leave!(new MouseEvent('mouseleave'), '', range)
      retired.hover!(new MouseEvent('mousemove', { clientY: 80 }), 'https://example.test/old', range)
      vi.advanceTimersByTime(500)
    })
    expect(oldTerminal.onScroll).not.toHaveBeenCalled()
    expectPreviewListeners(true)
    expect(element.querySelector('[role="tooltip"]')).toBe(readout)
    expect(readout.style.visibility).toBe('visible')
  })
  for (const action of ['leave', 'press', 'selection', 'wheel', 'scroll', 'hide', 'font', 'resize'] as const) {
    it(`${action} clears both shown readout and pending hover`, async () => {
      for (const shown of [false, true]) {
        await act(async () => { web.callbacks.hover(new MouseEvent('mousemove', { clientX: 50, clientY: 80 }), 'https://example.test/path'); if (shown) vi.advanceTimersByTime(500) })
        expectPreviewListeners(true)
        if (shown) expect(element.querySelector('[role="tooltip"]')).not.toBeNull()
        await act(async () => {
          if (action === 'leave') web.callbacks.leave()
          if (action === 'press') pointer()
          if (action === 'selection') { terminal.selection = 'selected'; terminal.selectionChanged() }
          if (action === 'wheel') element.querySelector('.terminal-view__xterm')!.dispatchEvent(new WheelEvent('wheel', { bubbles: true }))
          if (action === 'scroll') terminal.scrolled()
          if (action === 'hide') root.render(<TerminalView session={session} themeId="graphite" interactiveResize={false} linkOrigin={origin} visible={false} autoFocus={false} />)
          if (action === 'font') root.render(<TerminalView session={session} themeId="graphite" interactiveResize={false} linkOrigin={origin} fontSize={18} autoFocus={false} />)
          if (action === 'resize') resized()
          vi.advanceTimersByTime(500)
        })
        expect(element.querySelector('[role="tooltip"]')).toBeNull()
        expectPreviewListeners(false)
        terminal.selection = ''
        if (action === 'hide') await act(async () => { root.render(<TerminalView session={session} themeId="graphite" interactiveResize={false} linkOrigin={origin} visible autoFocus={false} />) })
        if (action === 'font') await act(async () => { root.render(<TerminalView session={session} themeId="graphite" interactiveResize={false} linkOrigin={origin} autoFocus={false} />) })
      }
    })
  }
})
