import { fixtureEpoch as _tailFixtureEpoch } from "../../../test/fixture-values.mjs"
const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
import { rendererPerformance } from '../src/renderer/src/lib/renderer-performance'
import { appendFileSync } from 'node:fs'
import { tabSwitchIdentity, tabSwitchObservation } from '../src/renderer/src/lib/tab-switch-observation'
import { WorkbenchDocumentContext } from '../src/renderer/src/lib/workbench-document'
import { WorkbenchPresentationContext } from '../src/renderer/src/lib/workbench-presentation'
// @vitest-environment happy-dom
import { act } from 'react'
import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import type { IMarker, Terminal as HeadlessTerminal } from '@xterm/headless'
import type { IBufferRange, ISelectionSnapshot } from '@xterm/xterm'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RuntimeEvent, SessionSnapshot } from '../src/shared/contracts'
import { TerminalView } from '../src/renderer/src/components/TerminalView'
import { TERMINAL_LIVE_OUTPUT_BATCH_BYTES } from '@agentmux/client-ui/terminal/live-output'
import * as terminalReplay from '@agentmux/client-ui/terminal/replay'
import { TERMINAL_REPLAY_BATCH_BYTES, yieldTerminalWork } from '@agentmux/client-ui/terminal/replay'
import { terminalAddonOwnerCounts, terminalResourceOwnerCounts } from '../src/renderer/src/lib/terminal-resource-owners'
import * as terminalResourceOwners from '../src/renderer/src/lib/terminal-resource-owners'
import * as clientIncidents from '../src/renderer/src/lib/client-incident-recorder'
import type { AgentMuxAgentSession, AgentMuxNativeService } from '@agentmux/core'
import { DEFAULT_AGENT_CONTINUITY_POLICY, type AgentMuxContinuityOperation } from '@agentmux/core/agent-session-recovery'
import { projectDesktopRuntimeEvent } from '../src/main/session-continuity-display'
import { projectRuntimeEvent, type SessionProjectionState } from '../src/renderer/src/lib/session-state'
import { useAppStore } from '../src/renderer/src/store'

type FixtureTerminal = HeadlessTerminal & {
  focus(): void
  options: HeadlessTerminal['options'] & { renderRowsEnabled?: boolean }
  refresh: ReturnType<typeof vi.fn>
  open: ReturnType<typeof vi.fn>
  dispose: ReturnType<typeof vi.fn>
  written: string[]
  completed: string[]
  restoreSelection: ReturnType<typeof vi.fn>
  onUserInput(listener: () => void): { dispose(): void }
  userInput(data: string): void
}
type FixtureWebgl = {
  disposed: ReturnType<typeof vi.fn>
  loseContext(): void
  contextLossDisposed: ReturnType<typeof vi.fn>
}
const fixture = vi.hoisted(() => ({
  terminals: [] as FixtureTerminal[],
  webgl: [] as FixtureWebgl[],
  webglImports: 0,
  webglImportGate: undefined as Promise<void> | undefined,
  subscribe: vi.fn<(receive: (event: RuntimeEvent) => void) => void>(),
  receive: null as ((event: RuntimeEvent) => void) | null,
  attach: vi.fn(),
  replay: vi.fn(),
  refreshAttachment: vi.fn(),
  detach: vi.fn(),
  unsubscribe: vi.fn(),
  resize: vi.fn(),
  write: vi.fn(),
  writeClipboardText: vi.fn(),
  realContextMenu: false,
  realViewport: false,
  viewportDispose: vi.fn(),
  renderDispose: vi.fn(),
  selection: undefined as IBufferRange | undefined,
  snapshot: undefined as ISelectionSnapshot | undefined,
  grid: { cols: 80, rows: 24 }
}))

vi.mock('@xterm/xterm', async () => {
  const { Terminal } = await import('@xterm/headless')
  return { Terminal: class extends Terminal {
    element?: HTMLElement
    refresh = vi.fn()
    written: string[] = []
    completed: string[] = []
    constructor(options: ConstructorParameters<typeof Terminal>[0]) {
      super(options)
      Object.assign(this.options, { renderRowsEnabled: (options as FixtureTerminal['options'] | undefined)?.renderRowsEnabled })
      this.dispose = vi.fn(() => super.dispose())
      fixture.terminals.push(this as unknown as FixtureTerminal)
    }
    write(data: string | Uint8Array, callback?: () => void) {
      const text = typeof data === 'string' ? data : new TextDecoder().decode(data)
      this.written.push(text)
      super.write(data, () => { this.completed.push(text); callback?.() })
    }
    open = vi.fn((root: HTMLElement) => { this.element ??= root.ownerDocument.createElement('div'); root.append(this.element) })
    focus() {}
    private userInputListeners = new Set<() => void>()
    onUserInput(listener: () => void) {
      this.userInputListeners.add(listener)
      return { dispose: () => { this.userInputListeners.delete(listener) } }
    }
    userInput(data: string) {
      for (const listener of this.userInputListeners) listener()
      this.input(data, true)
    }
    onRender: HeadlessTerminal['onRender'] = () => ({ dispose: fixture.renderDispose })
    onSelectionChange() { return { dispose() {} } }
    getSelection() { return '' }
    getSelectionSnapshot() { return fixture.snapshot ?? (fixture.selection ? { anchor: fixture.selection.start, active: fixture.selection.end, mode: 'normal' as const, selectAll: false } : undefined) }
    restoreSelection = vi.fn()
    hasSelection() { return false }
    registerLinkProvider() { return { dispose() {} } }
    attachCustomKeyEventHandler() {}
  } }
})
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class {
  private terminal: HeadlessTerminal | null = null
  activate(terminal: HeadlessTerminal) { this.terminal = terminal }
  dispose() {}
  fit() { this.terminal?.resize(fixture.grid.cols, fixture.grid.rows) }
  proposeDimensions() { return { ...fixture.grid } }
} }))
vi.mock('@xterm/addon-search', () => ({ SearchAddon: class {
  activate() {}
  dispose() {}
  onDidChangeResults() { return { dispose() {} } }
} }))
vi.mock('@xterm/addon-webgl', async () => {
  fixture.webglImports++
  await fixture.webglImportGate
  return { WebglAddon: class {
    disposed = vi.fn()
    dispose() { this.disposed() }
    contextLossDisposed = vi.fn()
    private contextLoss: (() => void) | null = null
    constructor() { fixture.webgl.push(this) }
    activate() {}
    onContextLoss(listener: () => void) {
      this.contextLoss = listener
      return { dispose: this.contextLossDisposed }
    }
    loseContext() { this.contextLoss?.() }
  } }
})
vi.mock('../src/renderer/src/lib/api', () => ({ api: { sessions: {
  attach: fixture.attach,
  replay: fixture.replay,
  refreshAttachment: fixture.refreshAttachment,
  detach: fixture.detach,
  resize: fixture.resize,
  write: fixture.write,
  readHistory: async (owner: { hostId: string; agentSessionId: string }) => ({ ...owner, source: 'captured', items: [], nextCursor: null }),
  onEvent: (receive: (event: RuntimeEvent) => void) => {
    fixture.subscribe(receive)
    fixture.receive = receive
    return fixture.unsubscribe
  }
}, ui: { writeClipboardText: fixture.writeClipboardText } } }))
vi.mock('../src/renderer/src/store', () => {
  const state = {
    config: null, regionCaretFocus: null, demandPmoTabIds: {}, demands: {}, sessions: [], tabs: {}, layouts: {}, noticeReadReceipts: {},
    clearRegionCaretFocus: vi.fn(), recoverSession: vi.fn(),
    openHttpLink: vi.fn(), openFile: vi.fn(), reportError: vi.fn()
  }
  return { currentCoreSpatialGraph: () => null, useAppStore: Object.assign((select: (value: typeof state) => unknown) => select(state), {
    getState: () => state, setState: vi.fn(), subscribe: () => () => {}
  }) }
})
vi.mock('../src/renderer/src/lib/terminal-viewport-sync', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/renderer/src/lib/terminal-viewport-sync')>()
  return { TerminalViewportSynchronizer: class {
    constructor(options: ConstructorParameters<typeof actual.TerminalViewportSynchronizer>[0]) {
      if (fixture.realViewport) return new actual.TerminalViewportSynchronizer(options)
    }
    beginReplay() {}
    endReplay(_hasReplay: boolean) {}
    setInteractiveResize(_active: boolean) {}
    setVisible(_visible: boolean) {}
    synchronizeCellMetrics() {}
    observeViewport() {}
    acceptOwnerSize(_size: { cols: number; rows: number }) {}
    async startLiveSynchronization() {}
    async requestContentRedraw() { return false }
    dispose() { fixture.viewportDispose() }
  } }
})
vi.mock('../src/renderer/src/components/TerminalContextMenu', async importOriginal => {
  const original = await importOriginal<typeof import('../src/renderer/src/components/TerminalContextMenu')>()
  return { TerminalContextMenu: (props: Parameters<typeof original.TerminalContextMenu>[0]) =>
    fixture.realContextMenu ? <original.TerminalContextMenu {...props} /> : props.children }
})

const session: SessionSnapshot = {
  id: 'session-retained', hostId: 'local', workspacePath: _hygiene_fixturePath("fixture"), label: 'Retained',
  createdAt: _tailFixtureEpoch(0, 0, 1), updatedAt: _tailFixtureEpoch(0, 0, 1), processState: 'running',
  status: { state: 'running', source: 'run-process', observedAt: _tailFixtureEpoch(0, 0, 1) }, latestOutputBytes: 0,
  kind: 'terminal', providerId: null,
  control: { kind: 'terminal', hostId: 'local', runId: 'run-retained', run: { runId: 'run-retained' } }
}
const linkOrigin = { workspaceId: 'workspace', tabGroupId: 'group', tabId: 'tab', regionId: 'region' }
const reference = { displayWorkspaceId: 'workspace', groupId: 'group', tabId: 'tab', regionId: 'region' }
const switchTarget = { ...reference, presentationId: 'space' }
let root: Root | null = null
let rootContainer: HTMLDivElement

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  fixture.terminals.length = 0
  fixture.webgl.length = 0
  fixture.receive = null
  fixture.realViewport = false
  fixture.realContextMenu = false
  fixture.viewportDispose.mockReset()
  fixture.renderDispose.mockReset()
  fixture.unsubscribe.mockReset()
  fixture.detach.mockReset()
  fixture.refreshAttachment.mockReset()
  fixture.replay.mockReset()
  fixture.write.mockResolvedValue(undefined)
  fixture.writeClipboardText.mockReset().mockResolvedValue(undefined)
  fixture.selection = undefined
  fixture.snapshot = undefined
  fixture.grid = { cols: 80, rows: 24 }
  vi.clearAllMocks()
  fixture.attach.mockResolvedValue({ attachmentId: 'attachment-retained', currentSize: { cols: 80, rows: 24 },
    session: { ...session, latestOutputBytes: 7 }, terminal: { type: 'unavailable', reason: 'source_gap' },
    resizeRevision: 0, gap: null,
    replay: [{ runId: session.control.run.runId, data: 'before ', dataBytes: new TextEncoder().encode('before '), startByte: 0, endByte: 7 }] })
  fixture.detach.mockResolvedValue(undefined)
  fixture.resize.mockImplementation(async (_attachmentId: string, cols: number, rows: number) => ({ cols, rows }))
  rootContainer = document.createElement('div')
  document.body.append(rootContainer)
  root = createRoot(rootContainer)
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

async function render(visible: boolean, overrides: Pick<Parameters<typeof TerminalView>[0], 'onObservationRefresh' | 'onRefreshSession' | 'fontSize'> = {}) {
  await act(async () => {
    root!.render(<WorkbenchPresentationContext.Provider value={{ active: visible, retainedRegionId: null, reference, surface: 'space' }}>
      <TerminalView session={session} themeId="graphite" interactiveResize={false} visible={visible} autoFocus={false} linkOrigin={linkOrigin} {...overrides} />
    </WorkbenchPresentationContext.Provider>)
  })
  await act(async () => {
    await vi.waitFor(() => expect(fixture.terminals[0]?.completed).toContain('before '))
  })
}
// A parser may consume the original span in successive views at a reply boundary.
function expectParserSpan(parts: (string | Uint8Array)[], original: Uint8Array) {
  let offset = 0
  for (const part of parts) {
    if (typeof part === 'string') throw new Error('Expected original terminal bytes')
    expect(part.buffer).toBe(original.buffer)
    expect(part.byteOffset).toBe(original.byteOffset + offset)
    expect(part.byteLength).toBeGreaterThan(0)
    offset += part.byteLength
  }
  expect(offset).toBe(original.byteLength)
  if (parts.length === 1) expect(parts[0]).toBe(original)
}

async function hiddenOutput(data: string, startByte: number) {
  expect(fixture.receive).not.toBeNull()
  const terminal = fixture.terminals[0]!, from = terminal.completed.length
  const dataBytes = new TextEncoder().encode(data)
  const writes = vi.spyOn(terminal, 'write')
  try {
    await act(async () => {
      fixture.receive!(liveOutput(dataBytes, startByte))
      await vi.waitFor(() => expect(terminal.completed.slice(from).join('')).toBe(data))
    })
    expectParserSpan(writes.mock.calls.map(([part]) => part), dataBytes)
    return startByte + dataBytes.byteLength
  } finally { writes.mockRestore() }
}

// This is the only cold import in this module. Exercise it before any visible mount.
it('loads WebGL only on first display and ignores a late module while the original view is hidden', async () => {
  let finishImport!: () => void
  fixture.webglImportGate = new Promise(resolve => { finishImport = resolve })
  try {
    await render(false)
    expect(fixture.webglImports, 'A hidden terminal must not import WebGL').toBe(0)
    const terminal = fixture.terminals[0]!
    const originalLine = terminal.buffer.active.getLine(0)?.translateToString(true)
    expect(originalLine).toBe('before ')
    await render(true)
    await vi.waitFor(() => expect(fixture.webglImports).toBe(1))
    expect(fixture.webgl).toHaveLength(0)
    await act(async () => terminal.userInput('input before GPU'))
    expect(fixture.write).toHaveBeenLastCalledWith(session.control, 'input before GPU', 'user', expect.anything())

    await render(false)
    await act(async () => { finishImport(); await import('@xterm/addon-webgl') })
    expect(fixture.webgl, 'Retiring visibility must release its GPU request').toHaveLength(0)
    expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe(originalLine)
    await render(true)
    await vi.waitFor(() => expect(fixture.webgl).toHaveLength(1))
    expect(fixture.webglImports).toBe(1)
    expect(fixture.terminals).toEqual([terminal])
    expect(fixture.attach).toHaveBeenCalledOnce()
    expect(fixture.detach).not.toHaveBeenCalled()
  } finally {
    finishImport()
    fixture.webglImportGate = undefined
  }
})

it('[terminal-row-visibility] applies visibility to the original terminal while retaining output delivery', async () => {
  await render(false)
  const terminal = fixture.terminals[0]!
  expect(terminal.options.renderRowsEnabled).toBe(false)
  await hiddenOutput('latest', 7)
  await render(true)
  expect(terminal.options.renderRowsEnabled).toBe(true)
  expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe('before latest')
  await render(false)
  expect(terminal.options.renderRowsEnabled).toBe(false)
  expect(fixture.terminals).toEqual([terminal])
  expect(fixture.attach).toHaveBeenCalledOnce()
  expect(fixture.detach).not.toHaveBeenCalled()
})

it('startup loading consumes the actual TerminalView visible fact before CSS observation', async () => {
  fixture.attach.mockImplementation(() => new Promise(() => {}))
  let deliver!: IntersectionObserverCallback
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: IntersectionObserverCallback) { deliver = callback }
    observe() {}
    disconnect() {}
  })
  const styles = vi.spyOn(window, 'getComputedStyle')
  const loadingReads = () => styles.mock.calls.filter(([node]) => node.matches('.full-page-loading, .full-page-loading__activity'))
  const terminal = (index: number, visible: boolean) => <TerminalView key={index} session={session} themeId="graphite"
    interactiveResize={false} visible={visible} autoFocus={false} linkOrigin={{ ...linkOrigin, regionId: `loading-region-${index}` }} />
  try {
    await act(async () => root!.render(<>{Array.from({ length: 25 }, (_, index) => terminal(index, false))}</>))
    expect(rootContainer.querySelectorAll('.full-page-loading')).toHaveLength(25)
    await act(async () => { rootContainer.className = 'retained-terminal-owner-changed' })
    expect(loadingReads(), 'Hidden Terminal loading CSS reads').toHaveLength(0)
    expect(rootContainer.querySelectorAll('[data-icon-animation="wait"]')).toHaveLength(0)
    await act(async () => root!.render(<>{terminal(0, true)}</>))
    expect(rootContainer.querySelectorAll('.full-page-loading')).toHaveLength(1)
    expect(loadingReads()).toHaveLength(0)
    await act(async () => deliver([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver))
    expect(loadingReads().length).toBeGreaterThan(0)
    expect(rootContainer.querySelector('[data-icon-animation="wait"]')).not.toBeNull()
  } finally { styles.mockRestore() }
})

it.each([false, true])('observes a cold Terminal switch before attachment settles, switch away: %s', async leave => {
  const attached = await fixture.attach.getMockImplementation()!()
  let finish!: () => void
  fixture.attach.mockReturnValue(new Promise(resolve => { finish = () => resolve(attached) }))
  const release = tabSwitchObservation.registerPlacement(switchTarget, () => true)
  const id = tabSwitchObservation.begin(switchTarget, 'terminal', tabSwitchIdentity(session), performance.now())
  tabSwitchObservation.selected(switchTarget, 'layout-effect')
  const current = () => rendererPerformance.snapshot().tabSwitches.find(entry => entry.id === id)!
  try {
    await act(async () => root!.render(<WorkbenchPresentationContext.Provider value={{ active: true, retainedRegionId: null, reference, surface: 'space' }}>
      <TerminalView session={session} themeId="graphite" interactiveResize={false} visible autoFocus={false} linkOrigin={linkOrigin} />
    </WorkbenchPresentationContext.Provider>))
    expect(fixture.attach).toHaveBeenCalledTimes(1)
    const before = current()
    expect(before).toMatchObject({ state: 'pending', terminalVisibleMs: expect.any(Number), terminalMs: null, inputReadyMs: null,
      terminal: { runId: session.control.run.runId, revealed: false, liveReady: false, readySinceAt: null } })
    if (leave) {
      const other = { ...switchTarget, regionId: 'other' }
      tabSwitchObservation.begin(other, 'activity', null, null)
      tabSwitchObservation.selected(other, 'layout-effect')
    }
    await act(async () => { finish(); await vi.waitFor(() => expect(fixture.terminals[0]?.completed).toContain('before ')) })
    expect(rendererPerformance.snapshot().terminals[0]).toMatchObject({ liveReady: true })
    if (leave) expect(current()).toMatchObject({ state: 'superseded', inputReadyMs: null, terminalMs: null, frameMs: null })
    else await vi.waitFor(() => expect(current()).toMatchObject({ state: 'observed', inputReadyMs: expect.any(Number),
      terminalVisibleMs: before.terminalVisibleMs, terminalMs: expect.any(Number), terminal: { liveReady: true } }))
  } finally { release() }
})

it.each(['display Host', 'control kind', 'Agent Session', 'terminal control', 'same owner'] as const)(
  'checks the warm Terminal switch owner between frames without replacing xterm: %s', async change => {
    const agent = terminalAgentFixture()
    const original = change === 'Agent Session' ? agent : session
    const replacement: SessionSnapshot = change === 'display Host' ? { ...session, hostId: 'other-host' }
      : change === 'control kind' ? { ...agent, control: { ...agent.control, agentSessionId: session.control.run.runId } }
      : change === 'Agent Session' ? { ...agent, control: { ...agent.control, agentSessionId: 'other-agent' } }
      : change === 'terminal control' ? { ...session, control: { ...session.control, runId: 'other-terminal' } }
      : structuredClone(original)
    terminalOwnerAttach(original)
    const display = async (value: SessionSnapshot, readOnly: boolean) => act(async () => {
      root!.render(<WorkbenchPresentationContext.Provider value={{ active: true, retainedRegionId: null, reference, surface: 'space' }}>
        <TerminalView session={value} themeId="graphite" interactiveResize={false} visible readOnly={readOnly} autoFocus={false} linkOrigin={linkOrigin} />
      </WorkbenchPresentationContext.Provider>)
    })
    await display(original, true)
    await act(async () => vi.waitFor(() => expect(fixture.terminals[0]?.completed).toContain('before ')))
    const terminal = fixture.terminals[0]!
    const release = tabSwitchObservation.registerPlacement(switchTarget, () => true)
    const begin = () => {
      tabSwitchObservation.begin(switchTarget, 'terminal', tabSwitchIdentity(original), performance.now())
      tabSwitchObservation.selected(switchTarget, 'layout-effect')
    }
    const latest = () => rendererPerformance.snapshot().tabSwitches.at(-1)!
    const frames: FrameRequestCallback[] = []
    const schedule = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(callback => frames.push(callback))
    try {
      begin()
      expect(latest()).toMatchObject({ state: 'pending', pendingStage: 'frame', frameMs: null, inputReadyMs: null })
      frames.shift()!(performance.now())
      const stale = frames.shift()!
      schedule.mockRestore()
      await display(replacement, false)
      stale(performance.now())
      if (change === 'same owner') {
        expect(latest()).toMatchObject({ state: 'observed', frameMs: expect.any(Number), inputReadyMs: expect.any(Number) })
      } else {
        expect(latest()).toMatchObject({ state: 'superseded', frameMs: null, inputReadyMs: null })
        // A later click carrying the old identity cannot use a retained attachment on the new display.
        begin()
        expect(latest()).toMatchObject({ terminal: null, inputReadyMs: null })
        await display(original, false)
        begin()
        await vi.waitFor(() => expect(latest()).toMatchObject({ state: 'observed', inputReadyMs: expect.any(Number) }))
      }
      expect(fixture.terminals).toEqual([terminal])
      expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe('before ')
      expect(fixture.attach).toHaveBeenCalledTimes(1)
      expect(fixture.detach).not.toHaveBeenCalled()
    } finally { schedule.mockRestore(); release() }
  })

it('reports a warm Terminal switch through its actual visibility hook without attaching again', async () => {
  await render(true); await render(false)
  const original = fixture.terminals[0], readySinceAt = rendererPerformance.snapshot().terminals[0]!.readySinceAt
  const release = tabSwitchObservation.registerPlacement(switchTarget, () => true)
  try {
    tabSwitchObservation.begin(switchTarget, 'terminal', tabSwitchIdentity(session), performance.now()); tabSwitchObservation.selected(switchTarget, 'layout-effect')
    expect(tabSwitchObservation.snapshot().at(-1)!.terminal?.visible).toBe(false)
    await render(true)
    await vi.waitFor(() => expect(tabSwitchObservation.snapshot().at(-1)!.frameMs).not.toBeNull())
    expect(rendererPerformance.snapshot().tabSwitches.at(-1)).toMatchObject({ state: 'observed', mode: 'terminal',
      target: switchTarget, terminal: { sessionId: session.id, runId: session.control.run.runId, readySinceAt,
        visible: true, revealed: true, liveReady: true, acceptsInput: true, readOnly: false, replaying: false } })
    expect(tabSwitchObservation.snapshot().at(-1)!.inputReadyMs).not.toBeNull()
    expect(fixture.terminals[0]).toBe(original); expect(fixture.attach).toHaveBeenCalledTimes(1)
    expect(fixture.detach).not.toHaveBeenCalled()
  } finally { release() }
})

async function mountedCopyTerminal() {
  fixture.realContextMenu = true
  await render(true)
  const terminal = fixture.terminals[0]!
  terminal.reset()
  return terminal
}

async function copyFromTerminalMenu(label: string) {
  const target = rootContainer.querySelector<HTMLElement>('.terminal-view__xterm')!
  await act(async () => target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })))
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => node.textContent === label)
  expect(item, label).toBeDefined()
  expect(item!.hasAttribute('data-disabled')).toBe(false)
  await act(async () => item!.click())
}

it('reports independently empty Terminal copy scopes without writing to the clipboard', async () => {
  await mountedCopyTerminal()
  const report = vi.mocked(useAppStore.getState().reportError)

  await copyFromTerminalMenu('Copy visible output')
  await copyFromTerminalMenu('Copy all output')

  expect(report.mock.calls.map(([error]) => (error as Error).message)).toEqual([
    'No visible terminal output. Clipboard unchanged. You can try Copy all output.',
    'No retained terminal output. Clipboard unchanged. You can try Copy visible output.'
  ])
  expect(fixture.writeClipboardText).not.toHaveBeenCalled()
})

it.each(['', 'Alternate screen'])('copies the original normal buffer with an alternate screen of %j', async screen => {
  const terminal = await mountedCopyTerminal()
  const rows = Array.from({ length: 256 }, (_, index) => `Retained line ${index}`)
  await act(async () => new Promise<void>(resolve => terminal.write(`${rows.join('\r\n')}\u001b[?1049h\u001b[H${screen}`, resolve)))
  const retained = vi.spyOn(terminal.buffer.normal, 'getLine')
  try {
    await copyFromTerminalMenu('Copy visible output')
    expect(retained).not.toHaveBeenCalled()
    expect(fixture.writeClipboardText.mock.calls.flat()).toEqual(screen ? [screen] : [])
    await copyFromTerminalMenu('Copy all output')
    expect(fixture.writeClipboardText).toHaveBeenLastCalledWith(rows.join('\n'))
  } finally { retained.mockRestore() }
})

it('copies an alternate screen even when there is no retained terminal output', async () => {
  const terminal = await mountedCopyTerminal()
  await act(async () => new Promise<void>(resolve => terminal.write('\u001b[?1049hAlternate only', resolve)))

  await copyFromTerminalMenu('Copy all output')
  expect(useAppStore.getState().reportError).toHaveBeenCalledExactlyOnceWith(new Error('No retained terminal output. Clipboard unchanged. You can try Copy visible output.'))
  await copyFromTerminalMenu('Copy visible output')
  expect(fixture.writeClipboardText).toHaveBeenCalledExactlyOnceWith('Alternate only')
})

it('reports a scoped Terminal read failure and still copies from the other buffer', async () => {
  const terminal = await mountedCopyTerminal()
  await act(async () => new Promise<void>(resolve => terminal.write('Retained\u001b[?1049h\u001b[HVisible', resolve)))
  const retained = vi.spyOn(terminal.buffer.normal, 'getLine').mockImplementation(() => { throw new Error('Buffer read failed') })
  try {
    await copyFromTerminalMenu('Copy all output')
    expect(useAppStore.getState().reportError).toHaveBeenCalledExactlyOnceWith(new Error('Copy all output couldn’t read the terminal. Buffer read failed'))
    expect(fixture.writeClipboardText).not.toHaveBeenCalled()
    await copyFromTerminalMenu('Copy visible output')
    expect(fixture.writeClipboardText).toHaveBeenCalledExactlyOnceWith('Visible')
  } finally { retained.mockRestore() }
})

it('reports Terminal clipboard failure and leaves the original output and input usable', async () => {
  const terminal = await mountedCopyTerminal()
  await act(async () => new Promise<void>(resolve => terminal.write('Readable output', resolve)))
  fixture.writeClipboardText.mockRejectedValueOnce(new Error('Clipboard unavailable'))
  const report = vi.mocked(useAppStore.getState().reportError)

  await copyFromTerminalMenu('Copy visible output')
  expect(report).toHaveBeenCalledExactlyOnceWith(new Error('Copy visible output couldn’t write to the clipboard. Clipboard unavailable'))
  await copyFromTerminalMenu('Copy all output')
  expect(fixture.writeClipboardText.mock.calls.flat()).toEqual(['Readable output', 'Readable output'])
  await act(async () => terminal.userInput('still works'))
  expect(fixture.write).toHaveBeenLastCalledWith(session.control, 'still works', 'user', expect.anything())
})

it('releases only the GPU when hidden, parses ordered hidden bytes, and refreshes the same terminal on reveal', async () => {
  const beforeCosts = rendererPerformance.snapshot().terminalWrites.hidden.count
  await render(true)
  expect(rendererPerformance.snapshot().terminals).toMatchObject([{ sessionId: session.id, runId: session.control.run.runId, visible: true }])
  expect(fixture.terminals).toHaveLength(1)
  expect(fixture.webgl).toHaveLength(1)
  const terminal = fixture.terminals[0]!
  const first = fixture.webgl[0]!
  expect(terminalResourceOwnerCounts()).toEqual({ terminalViews: 1, terminalAddons: 3, terminalListeners: 8 })
  expect(terminalAddonOwnerCounts()).toEqual({ terminalBaseAddons: 2, terminalImageAddons: 1, terminalWebglAddons: 1, terminalWebglAddonViews: 1 })

  await render(false)
  expect(first.disposed).toHaveBeenCalledOnce()
  expect(first.contextLossDisposed).toHaveBeenCalledOnce()
  expect(terminalResourceOwnerCounts()).toEqual({ terminalViews: 1, terminalAddons: 2, terminalListeners: 8 })
  expect(terminalAddonOwnerCounts()).toEqual({ terminalBaseAddons: 2, terminalImageAddons: 1, terminalWebglAddons: 0, terminalWebglAddonViews: 0 })
  // Split an ANSI parser sequence across separate hidden writes, in byte order.
  await hiddenOutput('\u001b[3', 7)
  await hiddenOutput('1mhidden\u001b[0m', 10)
  expect(rendererPerformance.snapshot().terminalWrites.hidden.count).toBeGreaterThan(beforeCosts)
  expect(rendererPerformance.snapshot().terminals[0]).toMatchObject({ visible: false, visibleSinceAt: null, liveReady: true, acceptsInput: true, queuedBytes: 0 })
  expect(terminal.written).toEqual(['before ', '\u001b[3', '1mhidden\u001b[0m'])
  expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe('before hidden')
  expect(terminal.dispose).not.toHaveBeenCalled()
  expect(fixture.attach).toHaveBeenCalledExactlyOnceWith(session.control, 0)
  expect(fixture.detach).not.toHaveBeenCalled()
  expect(fixture.unsubscribe).not.toHaveBeenCalled()

  terminal.refresh.mockClear()
  await render(true)
  expect(fixture.terminals).toEqual([terminal])
  expect(fixture.webgl).toHaveLength(2)
  expect(terminal.refresh).toHaveBeenCalledWith(0, terminal.rows - 1)
  expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe('before hidden')
  expect(terminalResourceOwnerCounts().terminalAddons).toBe(3)
  expect(terminalAddonOwnerCounts().terminalWebglAddons).toBe(1)
  const second = fixture.webgl[1]!
  await act(async () => second.loseContext())
  expect(second.disposed).toHaveBeenCalledOnce()
  expect(second.contextLossDisposed).toHaveBeenCalledOnce()
  expect(terminalResourceOwnerCounts().terminalAddons).toBe(2)
  expect(terminalAddonOwnerCounts().terminalWebglAddons).toBe(0)
  await render(false)
  expect(second.disposed).toHaveBeenCalledOnce()
  await act(async () => root!.unmount())
  root = null
  expect(rendererPerformance.snapshot().terminals).toEqual([])
  expect(terminal.dispose).toHaveBeenCalledOnce()
  expect(fixture.detach).toHaveBeenCalledExactlyOnceWith('attachment-retained')
  expect(fixture.unsubscribe).toHaveBeenCalledOnce()
  expect(terminalResourceOwnerCounts()).toEqual({ terminalViews: 0, terminalAddons: 0, terminalListeners: 0 })
  expect(terminalAddonOwnerCounts()).toEqual({ terminalBaseAddons: 0, terminalImageAddons: 0, terminalWebglAddons: 0, terminalWebglAddonViews: 0 })
})

// The actual mounted consumer owns these operations. Only native-leaf work advances
// the controlled clock; these measurements are not Electron or GPU timings.
function cleanupSample(phase: string, value: unknown): void {
  const destination = process.env.AGENTMUX_TERMINAL_CLEANUP_SAMPLES
  if (destination) appendFileSync(destination, JSON.stringify({ phase, value }) + '\n')
}
function cleanupEventsAfter(id: number) {
  return rendererPerformance.snapshot().slowEvents.filter(event => event.kind === 'terminal-cleanup' && event.id > id)
}
function lastSlowEventId(): number {
  return rendererPerformance.snapshot().slowEvents.at(-1)?.id ?? 0
}

it('records cleanup spans while hide and reveal preserve the same Terminal, Run, ordered bytes and healthy input', async () => {
  let mono = Math.ceil(performance.now())
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => mono)
  const observation = vi.spyOn(rendererPerformance, 'terminalCleanup')
  try {
    await render(true)
    const terminal = fixture.terminals[0]!, firstGpu = fixture.webgl[0]!, firstId = lastSlowEventId(), start = mono
    firstGpu.disposed.mockImplementation(() => { mono += 75 })
    await render(false)
    const slow = cleanupEventsAfter(firstId)
    cleanupSample('slow-webgl-hide', { slow, calls: observation.mock.calls, disposerCalls: firstGpu.disposed.mock.calls.length, terminalDisposeCalls: terminal.dispose.mock.calls.length, detachCalls: fixture.detach.mock.calls.length, owners: terminalResourceOwnerCounts(), terminals: rendererPerformance.snapshot().terminals })
    expect(slow).toHaveLength(1)
    expect(slow[0]).toMatchObject({ durationMs: 75, occurredAtMonoMs: start, deliveredAtMonoMs: start + 75, terminal: null,
      cleanup: { hostId: 'local', sessionId: session.id, runId: session.control.run.runId, regionId: linkOrigin.regionId,
        instanceId: expect.any(Number), operation: 'webgl-dispose', outcome: 'returned' } })
    expect(firstGpu.disposed).toHaveBeenCalledOnce()
    expect(firstGpu.contextLossDisposed).toHaveBeenCalledOnce()
    expect(observation).toHaveBeenCalledTimes(1)
    await hiddenOutput('still ordered', 7)
    expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe('before still ordered')
    expect(rendererPerformance.snapshot().terminals[0]).toMatchObject({ runId: session.control.run.runId, liveReady: true, acceptsInput: true, visible: false })
    terminal.input('HEALTHY_AFTER_GPU_RELEASE', true)
    expect(fixture.write).toHaveBeenCalledWith(session.control, 'HEALTHY_AFTER_GPU_RELEASE', 'terminal-protocol', expect.anything())
    expect(fixture.terminals).toEqual([terminal]); expect(terminal.dispose).not.toHaveBeenCalled()
    expect(fixture.attach).toHaveBeenCalledTimes(1); expect(fixture.detach).not.toHaveBeenCalled()
    await render(true)
    const secondGpu = fixture.webgl[1]!
    secondGpu.disposed.mockImplementation(() => { mono += 3 })
    await act(async () => secondGpu.loseContext())
    const fastEnd = rendererPerformance.snapshot(), callsAfterFast = observation.mock.calls.length
    cleanupSample('fast-webgl-context-loss', { slow: cleanupEventsAfter(firstId), calls: observation.mock.calls, snapshot: fastEnd })
    expect(observation).toHaveBeenCalledTimes(2)
    expect(cleanupEventsAfter(firstId)).toHaveLength(1)
    expect(observation.mock.calls[1]![1]).toMatchObject({ operation: 'webgl-dispose', outcome: 'returned', instanceId: slow[0]!.cleanup!.instanceId })
    await render(false)
    expect(observation).toHaveBeenCalledTimes(callsAfterFast) // No addon means no dispose observation.
    await render(true)
    expect(fixture.terminals).toEqual([terminal]); expect(fixture.attach).toHaveBeenCalledTimes(1)
    expect(rendererPerformance.snapshot().terminals[0]).toMatchObject({ runId: session.control.run.runId, liveReady: true, acceptsInput: true, visible: true })
    expect(slow[0]!.cleanup!.instanceId).toBeGreaterThan(0)
  } finally {
    await act(async () => root?.unmount()); root = null
    observation.mockRestore(); clock.mockRestore()
  }
})

it('keeps retiring xterm cleanup on the original Run and instance while its Region accepts the replacement Run', async () => {
  let mono = Math.ceil(performance.now())
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => mono)
  try {
    await render(true)
    const first = fixture.terminals[0]!, firstId = lastSlowEventId(), disposeFirst = first.dispose.getMockImplementation()!
    first.dispose.mockImplementation(() => { mono += 90; disposeFirst() })
    const next: SessionSnapshot = { ...session, control: { kind: 'terminal', hostId: 'local', runId: 'replacement-run', run: { runId: 'replacement-run' } } }
    fixture.attach.mockResolvedValueOnce({ attachmentId: 'attachment-replacement', currentSize: { cols: 80, rows: 24 },
      session: { ...next, latestOutputBytes: 6 }, terminal: { type: 'unavailable', reason: 'source_gap' }, resizeRevision: 0, gap: null,
      replay: [{ runId: next.control.run.runId, data: 'after ', dataBytes: new TextEncoder().encode('after '), startByte: 0, endByte: 6 }] })
    const retiredStart = mono
    await act(async () => root!.render(<WorkbenchPresentationContext.Provider value={{ active: true, retainedRegionId: null, reference, surface: 'space' }}>
      <TerminalView session={next} themeId="graphite" interactiveResize={false} visible autoFocus={false} linkOrigin={linkOrigin} />
    </WorkbenchPresentationContext.Provider>))
    await act(async () => { await vi.waitFor(() => expect(fixture.terminals[1]?.completed).toContain('after ')) })
    const retired = cleanupEventsAfter(firstId), second = fixture.terminals[1]!
    cleanupSample('retiring-xterm-run', { retired, terminals: rendererPerformance.snapshot().terminals, owners: terminalResourceOwnerCounts() })
    expect(retired).toHaveLength(1)
    expect(retired[0]).toMatchObject({ durationMs: 90, occurredAtMonoMs: retiredStart, deliveredAtMonoMs: retiredStart + 90, terminal: null,
      cleanup: { hostId: 'local', sessionId: session.id, runId: session.control.run.runId, regionId: linkOrigin.regionId,
        instanceId: expect.any(Number), operation: 'xterm-dispose', outcome: 'returned' } })
    expect(first.dispose).toHaveBeenCalledOnce(); expect(second).not.toBe(first)
    expect(fixture.detach).toHaveBeenCalledExactlyOnceWith('attachment-retained')
    expect(fixture.attach).toHaveBeenLastCalledWith(next.control, 0)
    expect(rendererPerformance.snapshot().terminals).toMatchObject([{ sessionId: next.id, runId: next.control.run.runId, liveReady: true, acceptsInput: true }])
    second.input('HEALTHY_REPLACEMENT_RUN', true)
    expect(fixture.write).toHaveBeenLastCalledWith(next.control, 'HEALTHY_REPLACEMENT_RUN', 'terminal-protocol', expect.anything())
    const disposeSecond = second.dispose.getMockImplementation()!
    second.dispose.mockImplementation(() => { mono += 80; disposeSecond() })
    await act(async () => root!.unmount()); root = null
    const final = rendererPerformance.snapshot(), events = cleanupEventsAfter(firstId)
    cleanupSample('replacement-xterm-unregistered', { events, final, owners: terminalResourceOwnerCounts() })
    expect(events).toHaveLength(2)
    expect(events[1]).toMatchObject({ durationMs: 80, cleanup: { hostId: 'local', sessionId: next.id, runId: next.control.run.runId,
      regionId: linkOrigin.regionId, operation: 'xterm-dispose', outcome: 'returned' } })
    expect(events[1]!.cleanup!.instanceId).toBeGreaterThan(events[0]!.cleanup!.instanceId)
    expect(final.terminals).toEqual([])
    expect(second.dispose).toHaveBeenCalledOnce()
    expect(fixture.detach.mock.calls).toEqual([['attachment-retained'], ['attachment-replacement']])
    expect(terminalResourceOwnerCounts()).toEqual({ terminalViews: 0, terminalAddons: 0, terminalListeners: 0 })
  } finally {
    await act(async () => root?.unmount()); root = null
    clock.mockRestore()
  }
})

it('records a throwing WebGL dispose without swallowing its original error or revoking the retained Terminal', async () => {
  let mono = Math.ceil(performance.now())
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => mono)
  try {
    await render(true)
    const terminal = fixture.terminals[0]!, gpu = fixture.webgl[0]!, firstId = lastSlowEventId(), started = mono
    const failure = new Error('Original controlled WebGL disposal failure')
    gpu.disposed.mockImplementationOnce(() => { mono += 70; throw failure })
    let caught: unknown
    try { gpu.loseContext() } catch (error) { caught = error }
    const events = cleanupEventsAfter(firstId)
    cleanupSample('throwing-webgl', { caughtOriginal: caught === failure, events, terminals: rendererPerformance.snapshot().terminals,
      disposeCalls: gpu.disposed.mock.calls.length, terminalDisposeCalls: terminal.dispose.mock.calls.length, detachCalls: fixture.detach.mock.calls.length })
    expect(caught).toBe(failure)
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ durationMs: 70, occurredAtMonoMs: started, deliveredAtMonoMs: started + 70, terminal: null,
      cleanup: { hostId: 'local', sessionId: session.id, runId: session.control.run.runId, regionId: linkOrigin.regionId,
        operation: 'webgl-dispose', outcome: 'threw' } })
    expect(gpu.disposed).toHaveBeenCalledOnce(); expect(gpu.contextLossDisposed).toHaveBeenCalledOnce()
    expect(terminal.dispose).not.toHaveBeenCalled(); expect(fixture.detach).not.toHaveBeenCalled()
    terminal.input('HEALTHY_AFTER_DISPOSE_ERROR', true)
    expect(fixture.write).toHaveBeenCalledWith(session.control, 'HEALTHY_AFTER_DISPOSE_ERROR', 'terminal-protocol', expect.anything())
    await render(false); await render(true)
    expect(fixture.terminals).toEqual([terminal]); expect(fixture.attach).toHaveBeenCalledTimes(1)
    expect(rendererPerformance.snapshot().terminals[0]).toMatchObject({ runId: session.control.run.runId, liveReady: true, acceptsInput: true, visible: true })
    expect(events[0]!.cleanup!.instanceId).toBeGreaterThan(0)
  } finally {
    await act(async () => root?.unmount()); root = null
    clock.mockRestore()
  }
})

it.each(['webgl', 'xterm', 'both', 'undefined', 'later owners'] as const)(
  'finishes mounted TerminalView teardown in order and preserves its first thrown value: %s', async failureKind => {
    const calls: string[] = [], failure = failureKind === 'undefined' ? undefined : new Error('Original controlled disposal failure')
    const registerTerminal = rendererPerformance.registerTerminal
    const acquireOwners = terminalResourceOwners.acquireTerminalResourceOwners
    const reader = vi.spyOn(rendererPerformance, 'registerTerminal').mockImplementation(read => {
      const release = registerTerminal(read)
      return () => {
        calls.push('reader-release'); release()
        if (failureKind === 'later owners') throw new Error('Later reader release failure')
      }
    })
    const owners = vi.spyOn(terminalResourceOwners, 'acquireTerminalResourceOwners').mockImplementation(input => {
      const owner = acquireOwners(input)
      return { ...owner, release() {
        calls.push('counts-release'); owner.release()
        if (failureKind === 'later owners') throw new Error('Later count release failure')
      } }
    })
    const observation = vi.spyOn(rendererPerformance, 'terminalCleanup')
    try {
      await render(true)
      const terminal = fixture.terminals[0]!, gpu = fixture.webgl[0]!, dispose = terminal.dispose.getMockImplementation()!
      terminal.input('HEALTHY_BEFORE_EFFECT_EXIT', true)
      expect(fixture.write).toHaveBeenCalledWith(session.control, 'HEALTHY_BEFORE_EFFECT_EXIT', 'terminal-protocol', expect.anything())
      gpu.disposed.mockImplementationOnce(() => {
        calls.push('webgl')
        if (failureKind !== 'xterm') throw failure
      })
      fixture.unsubscribe.mockImplementationOnce(() => { calls.push('unsubscribe') })
      fixture.detach.mockImplementationOnce(async attachment => { calls.push(`detach:${attachment}`) })
      terminal.dispose.mockImplementationOnce(() => {
        calls.push('xterm'); dispose()
        if (failureKind === 'xterm') throw failure
        if (failureKind === 'both' || failureKind === 'undefined' || failureKind === 'later owners') throw new Error('Later xterm failure')
      })
      let caught: unknown, threw = false
      try { await act(async () => root!.unmount()) } catch (error) { threw = true; caught = error }
      root = null
      cleanupSample(`effect-teardown-${failureKind}`, { threw, caughtOriginal: caught === failure, calls,
        observation: observation.mock.calls, terminals: rendererPerformance.snapshot().terminals, owners: terminalResourceOwnerCounts() })
      expect(threw).toBe(true)
      expect(caught).toBe(failure)
      expect(calls).toEqual(['webgl', 'unsubscribe', 'detach:attachment-retained', 'xterm', 'reader-release', 'counts-release'])
      expect(gpu.disposed).toHaveBeenCalledOnce(); expect(gpu.contextLossDisposed).toHaveBeenCalledOnce()
      expect(terminal.dispose).toHaveBeenCalledOnce(); expect(fixture.unsubscribe).toHaveBeenCalledOnce()
      expect(fixture.detach).toHaveBeenCalledExactlyOnceWith('attachment-retained')
      expect(observation.mock.calls.map(([, context]) => ({ operation: context.operation, outcome: context.outcome, runId: context.runId }))).toEqual([
        { operation: 'webgl-dispose', outcome: failureKind === 'xterm' ? 'returned' : 'threw', runId: session.control.run.runId },
        { operation: 'xterm-dispose', outcome: failureKind === 'webgl' ? 'returned' : 'threw', runId: session.control.run.runId }
      ])
      expect(rendererPerformance.snapshot().terminals).toEqual([])
      expect(terminalResourceOwnerCounts()).toEqual({ terminalViews: 0, terminalAddons: 0, terminalListeners: 0 })
    } finally {
      await act(async () => root?.unmount()); root = null
      reader.mockRestore(); owners.mockRestore(); observation.mockRestore()
      fixture.unsubscribe.mockReset()
    }
  }
)

it('releases the exact retiring owners when Run replacement encounters a native disposal failure', async () => {
  const observation = vi.spyOn(rendererPerformance, 'terminalCleanup')
  try {
    await render(true)
    const first = fixture.terminals[0]!, gpu = fixture.webgl[0]!, dispose = first.dispose.getMockImplementation()!
    const failure = new Error('Original retiring WebGL failure')
    gpu.disposed.mockImplementationOnce(() => { throw failure })
    first.dispose.mockImplementationOnce(() => { dispose(); throw new Error('Later retiring xterm failure') })
    const next: SessionSnapshot = { ...session, control: { kind: 'terminal', hostId: 'local', runId: 'replacement-run', run: { runId: 'replacement-run' } } }
    let caught: unknown
    try {
      await act(async () => root!.render(<WorkbenchPresentationContext.Provider value={{ active: true, retainedRegionId: null, reference, surface: 'space' }}>
        <TerminalView session={next} themeId="graphite" interactiveResize={false} visible autoFocus={false} linkOrigin={linkOrigin} />
      </WorkbenchPresentationContext.Provider>))
    } catch (error) { caught = error }
    expect(caught).toBe(failure)
    // React propagates the original effect error and retires its replacement tree.
    // Both generations must release their own readers and count owners; only the
    // original generation reached attachment before React retired the tree.
    expect(fixture.terminals).toHaveLength(2)
    expect(fixture.terminals.map(terminal => terminal.dispose.mock.calls.length)).toEqual([1, 1])
    expect(fixture.attach).toHaveBeenCalledExactlyOnceWith(session.control, 0)
    expect(fixture.detach.mock.calls).toEqual([['attachment-retained']])
    expect(fixture.unsubscribe).toHaveBeenCalledTimes(2)
    const retired = observation.mock.calls.map(([, context]) => context).filter(context => context.runId === session.control.run.runId)
    expect(retired).toMatchObject([
      { operation: 'webgl-dispose', outcome: 'threw', sessionId: session.id, regionId: linkOrigin.regionId },
      { operation: 'xterm-dispose', outcome: 'threw', sessionId: session.id, regionId: linkOrigin.regionId }
    ])
    expect(retired[0]!.instanceId).toBe(retired[1]!.instanceId)
    expect(rendererPerformance.snapshot().terminals).toEqual([])
    expect(terminalResourceOwnerCounts()).toEqual({ terminalViews: 0, terminalAddons: 0, terminalListeners: 0 })
    cleanupSample('effect-run-replacement-failure', { caughtOriginal: caught === failure, retired,
      attachments: fixture.detach.mock.calls, terminals: rendererPerformance.snapshot().terminals, owners: terminalResourceOwnerCounts() })
  } finally {
    await act(async () => root?.unmount()); root = null
    observation.mockRestore()
  }
})

it('mounts an initially hidden terminal without allocating a GPU context or observing DOM geometry', async () => {
  const observe = vi.fn()
  vi.stubGlobal('ResizeObserver', class { observe = observe; disconnect() {} })
  await render(false)
  expect(fixture.terminals).toHaveLength(1)
  expect(fixture.webgl).toHaveLength(0)
  expect(observe).not.toHaveBeenCalled()
  expect(fixture.attach).toHaveBeenCalledExactlyOnceWith(session.control, 0)
  expect(terminalResourceOwnerCounts()).toEqual({ terminalViews: 1, terminalAddons: 2, terminalListeners: 8 })
  expect(terminalAddonOwnerCounts()).toEqual({ terminalBaseAddons: 2, terminalImageAddons: 1, terminalWebglAddons: 0, terminalWebglAddonViews: 0 })
  await render(true)
  expect(fixture.terminals).toHaveLength(1)
  expect(fixture.webgl).toHaveLength(1)
  expect(observe).toHaveBeenCalledExactlyOnceWith(rootContainer.querySelector('.terminal-view__xterm'))
  expect(fixture.terminals[0]!.refresh).toHaveBeenCalledWith(0, 23)
})

function liveOutput(data: string | Uint8Array, startByte: number, target: SessionSnapshot = session): RuntimeEvent {
  const dataBytes = typeof data === 'string' ? new TextEncoder().encode(data) : data
  return { type: 'core', hostId: 'local', event: { type: 'terminal-output', run: target.control.run,
    dataBytes,
    evidence: { outputByteRange: { startByte, endByte: startByte + dataBytes.byteLength } } } } as RuntimeEvent
}

function continuedAttachment(text: string) {
  const dataBytes = new TextEncoder().encode(text)
  return { attachmentId: 'attachment-retained', currentSize: { cols: 80, rows: 24 },
    session: { ...session, latestOutputBytes: dataBytes.byteLength }, resizeRevision: 0, gap: null,
    terminal: { type: 'basic-vt' as const, checkpoint: { runId: session.control.run.runId, throughByte: 0, resizeRevision: 0,
      size: { cols: 80, rows: 24 }, restoreSize: { cols: 80, rows: 24 }, historyPolicy: { status: 'observed' as const, scrollbackRows: 10_000 }, restoreScrollbackRows: null, resizeAfterRestoreBytes: 0 },
      restoreBytes: new TextEncoder().encode('\u001b[0m'), resizes: [] },
    replay: [{ runId: session.control.run.runId, data: text, dataBytes, startByte: 0, endByte: dataBytes.byteLength }] }
}

async function contendForReplay(count: number, rows: number, tail = 'tail') {
  const peers = Array.from({ length: count }, (_, i): SessionSnapshot => {
    if (session.kind !== 'terminal') throw new Error('Expected a renderer-owned terminal protocol fixture')
    const runId = 'checkpoint-' + i
    return { ...session, id: runId, control: { kind: 'terminal', hostId: 'local', runId, run: { runId } } }
  })
  const mount = (others: SessionSnapshot[], visible: SessionSnapshot | null | 'all' = session) => root!.render([session, ...others].map(item =>
    <TerminalView key={item.id} session={item} themeId="graphite" interactiveResize={false} visible={visible === 'all' || item === visible} autoFocus={false}
      linkOrigin={{ ...linkOrigin, regionId: item.id }} />))
  await act(async () => mount([]))
  await act(async () => { await vi.waitFor(() => expect(fixture.terminals[0]?.completed).toContain('before ')) })
  const foreground = fixture.terminals[0]!, echo = fixture.receive!
  const seed = 'history'.padEnd(62) + '\r\n'
  const checkpoint = rows ? seed.repeat(rows) + '\x1b[5n' : ''
  let start!: () => void
  const attached = new Promise<void>(resolve => { start = resolve })
  for (const peer of peers) {
    const snapshot = continuedAttachment(tail)
    snapshot.attachmentId = peer.id
    const endByte = checkpoint.length + snapshot.replay[0]!.dataBytes.byteLength
    snapshot.session = { ...peer, latestOutputBytes: endByte }
    snapshot.terminal.checkpoint.runId = peer.id
    snapshot.terminal.checkpoint.throughByte = checkpoint.length
    snapshot.terminal.restoreBytes = new TextEncoder().encode(checkpoint)
    snapshot.replay[0]!.runId = peer.id
    snapshot.replay[0]!.startByte = checkpoint.length
    snapshot.replay[0]!.endByte = endByte
    fixture.attach.mockImplementationOnce(async () => {
      await attached
      return checkpoint ? snapshot : { ...snapshot, terminal: { type: 'unavailable', reason: 'origin_unknown' } }
    })
  }
  await act(async () => mount(peers))
  const hidden = fixture.terminals.slice(1)
  expect(hidden).toHaveLength(count)
  return { peers, mount, hidden, foreground, echo, checkpoint, start }
}

async function contendForLive(count: number) {
  const group = await contendForReplay(count, 0)
  await act(async () => {
    group.start()
    await vi.waitFor(() => expect(rendererPerformance.snapshot().terminals.filter(term => term.liveReady)).toHaveLength(count + 1))
  })
  expect(fixture.subscribe).toHaveBeenCalledTimes(count + 1)
  const send = (data: string, start = 4) => group.peers.forEach((peer, index) =>
    fixture.subscribe.mock.calls[index + 1]![0](liveOutput(data, start, peer)))
  return { ...group, send }
}

function liveContentionSample() {
  const terminals = rendererPerformance.snapshot().terminals
  expect(terminals.every(term => !term.inFlightWrites && !term.queuedItems && !term.queuedBytes)).toBe(true)
  const hidden = terminals.filter(term => !term.visible)
  const delivery = hidden.map(term => term.liveDelivery)
  return {
    hiddenRuns: hidden.length,
    events: delivery.reduce((n, cost) => n + cost.events, 0),
    bytes: delivery.reduce((n, cost) => n + cost.bytes, 0),
    writes: hidden.reduce((n, term) => n + term.writes.live.completed, 0),
    peakQueuedItems: Math.max(...delivery.map(cost => cost.peakQueuedItems)),
    peakQueuedBytes: Math.max(...delivery.map(cost => cost.peakQueuedBytes)),
    evictedBytes: delivery.reduce((n, cost) => n + cost.evictedBytes, 0),
    queueWaitMaxMs: Math.max(...delivery.map(cost => cost.queueWait.maxMs)),
    compositions: delivery.reduce((n, cost) => n + cost.compose.count, 0),
    composeMaxMs: Math.max(...delivery.map(cost => cost.compose.maxMs)),
    callbackWallMaxMs: Math.max(...hidden.map(term => term.writes.live.callbackWall.maxMs)),
    visibleEchoes: terminals.find(term => term.visible)!.writes.live.completed,
    replies: fixture.write.mock.calls.filter(([, , source]) => source === 'terminal-protocol').length
  }
}

it('keeps hidden reply ownership per Run across split private CPR and DCS requests', async () => {
  const profiles = ['native_dsr_da', 'xterm_sixel_identity'] as const
  const { peers, hidden, foreground, echo } = await contendForLive(profiles.length)
  const style = '\x1bP1$r0m\x1b\\'
  const readers = profiles.map((profile, index) => {
    const peer = peers[index]!
    const terminal = hidden[index]!
    const replies: string[] = []
    terminal.onData(data => replies.push(data))
    const label = index ? 'AB' : 'é'
    let cursor = 'tail'.length
    const send = (text: string, owned = false) => {
      const event = liveOutput(text, cursor, peer)
      if (event.event.type !== 'terminal-output') throw new Error('Expected live terminal output')
      cursor = event.event.evidence.outputByteRange.endByte
      event.event.terminalReplies = { profile, queryEndBytes: owned ? [cursor] : [] }
      fixture.subscribe.mock.calls[index + 1]![0](event)
      return event.event.dataBytes
    }
    return { peer, terminal, replies, label, send }
  })
  const drained = (packets: number) => vi.waitFor(() =>
    expect(liveContentionSample().events).toBe(packets * readers.length))
  await act(async () => {
    // Equal byte counts, different cursor columns. Only the ordinary CPR has a native owner.
    for (const { send, label } of readers) send(label + '\x1b[')
    await drained(1)
    const marked = readers.map(({ send }) => send('6n', true))
    for (const { send } of readers) send('\x1b[?')
    await drained(3)
    expect(fixture.write).not.toHaveBeenCalled()
    for (const { send } of readers) send('6n\x1bP$qm\x1b')
    await drained(4)
    expect(fixture.write).toHaveBeenCalledTimes(readers.length)
    for (const [index, { peer, replies }] of readers.entries()) {
      const position = '\x1b[?1;' + (6 + index) + 'R'
      expect(replies).toEqual([position])
      expect(fixture.write).toHaveBeenCalledWith(peer.control, position, 'terminal-protocol', expect.anything())
    }
    foreground.userInput(style)
    echo(liveOutput('ok', 'before '.length))
    for (const { send } of readers) send('\\done')
    await drained(5)
    await vi.waitFor(() => expect(foreground.buffer.active.getLine(0)?.translateToString(true)).toBe('before ok'))
    for (const [index, { peer, terminal, replies, label }] of readers.entries()) {
      expect(marked[index]).toEqual(new TextEncoder().encode('6n'))
      expect(replies.slice(1)).toEqual([style])
      expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe('tail' + label + 'done')
      expect(fixture.write).toHaveBeenCalledWith(peer.control, style, 'terminal-protocol', expect.anything())
    }
  })
  expect(fixture.write).toHaveBeenCalledWith(session.control, style, 'user', expect.anything())
  expect(fixture.write).toHaveBeenCalledTimes(2 * readers.length + 1)
  expect(fixture.replay).not.toHaveBeenCalled()
})

it.for([[4, 10, 5], [24, 10, 5], [4, 40, 12]] as const)(
  'sustained hidden small packets on %i Runs every %i ms preserve visible echoes and split private replies', async ([count, interval, maxWrites], { task }) => {
    const { peers, hidden, foreground, echo } = await contendForLive(count)
    const frames = 'ABCDEFGHIJKLMNOPQRST'
    // Keep MessageChannel turns real. Advance the cadence clock and xterm's
    // headless callback timers together, without charging test-runner delays.
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const origin = Date.now(), start = performance.now()
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => start + (Date.now() - origin))
    const turn = async () => {
      await yieldTerminalWork(undefined, 'hidden-live')
      await yieldTerminalWork()
      await vi.advanceTimersByTimeAsync(interval)
    }
    try {
      await act(async () => {
        let cursor = 4
        for (const [frame, text] of [...frames].entries()) {
          // Private CPR stays with the parser, even on a Run whose ordinary
          // DSR queries have a Native owner.
          const query = frame === 2 ? '\x1b[?' : frame === 3 ? '6n' : undefined
          for (const [index, peer] of peers.entries()) {
            const event = liveOutput(query ?? index.toString(36) + text, cursor, peer)
            if (event.event.type === 'terminal-output') event.event.terminalReplies = { profile: 'native_dsr_da', queryEndBytes: [] }
            fixture.subscribe.mock.calls[index + 1]![0](event)
          }
          cursor += query?.length ?? 2
          foreground.userInput(text)
          expect(fixture.write).toHaveBeenLastCalledWith(session.control, text, 'user', expect.anything())
          echo(liveOutput(text, 7 + frame))
          await turn()
          expect(foreground.completed.at(-1)).toBe(text)
          if (frame === 0) expect(hidden.every(term => term.completed.length === 2)).toBe(true)
          if (frame === 10) expect(fixture.write.mock.calls.filter(([, , source]) => source === 'terminal-protocol')).toHaveLength(count)
        }
        await vi.advanceTimersByTimeAsync(90)
        await turn()
      })
      expect(foreground.buffer.active.getLine(0)?.translateToString(true)).toBe('before ' + frames)
      expect(fixture.write.mock.calls.filter(([, , source]) => source === 'user').map(([, data]) => data).join('')).toBe(frames)
      for (const [index, term] of hidden.entries()) {
        const text = [...frames.replace('CD', '')].map(frame => index.toString(36) + frame).join('')
        expect(term.buffer.active.getLine(0)?.translateToString(true)).toBe('tail' + text)
        // Allow one replay write and one extra parser call at the first live CSI.
        expect(term.completed.length).toBeLessThanOrEqual(maxWrites + 2)
        expect(fixture.write).toHaveBeenCalledWith(peers[index]!.control, '\x1b[?1;9R', 'terminal-protocol', expect.anything())
      }
      const sample = liveContentionSample()
      expect(sample).toMatchObject({ hiddenRuns: count, events: count * frames.length, bytes: count * (frames.length * 2 + 1),
        evictedBytes: 0, visibleEchoes: frames.length, replies: count, compositions: sample.writes })
      expect(sample.writes).toBeLessThanOrEqual(maxWrites * count)
      expect(sample.peakQueuedItems).toBeGreaterThan(1)
      expect(sample.queueWaitMaxMs).toBeGreaterThan(0)
      expect(sample.queueWaitMaxMs).toBeLessThanOrEqual(100)
      const name = interval === 40 ? 'hidden-steady-4' : `hidden-small-${count}`
      Object.assign(task.meta, { benchmark: { [name]: sample } })
    } finally {
      clock.mockRestore()
      vi.useRealTimers()
    }
  })

it.for([[2, false], [12, false], [29, false], [12, true]] as const)(
  'live contention bounds initial and subsequent batches ahead of a visible echo with %i hidden Runs (hide pending %s)', async ([count, hidePending], { task }) => {
    const { peers, mount, hidden, foreground, echo, send } = await contendForLive(count)
    const first = '\0'.repeat(TERMINAL_LIVE_OUTPUT_BATCH_BYTES - 3) + '\x1b[5'
    const held: Array<() => void> = []
    for (const term of hidden) {
      const write = term.write.bind(term)
      let parsed = 0
      vi.spyOn(term, 'write').mockImplementation((data, callback) => write(data, () => {
        parsed += typeof data === 'string' ? new TextEncoder().encode(data).byteLength : data.byteLength
        if (parsed === TERMINAL_LIVE_OUTPUT_BATCH_BYTES) held.push(callback!)
        else callback?.()
      }))
    }
    // Count scheduled live batches. Internal parser callbacks may still be
    // outstanding when the historical CSI prefix has already been parsed.
    const issued = () => rendererPerformance.snapshot().terminals.reduce((n, t) => n + (t.visible ? 0 : t.writes.live.started), 0)
    const samples: { issuedAtKey: number; issuedAtWrite: number; issuedAtEcho: number; parserMs: number }[] = []
    const key = (text: string, cursor: number) => {
      const write = foreground.write.bind(foreground)
      const issuedAtKey = issued(), start = performance.now()
      vi.spyOn(foreground, 'write').mockImplementationOnce((data, callback) => {
        const issuedAtWrite = issued()
        write(data, () => {
          samples.push({ issuedAtKey, issuedAtWrite, issuedAtEcho: issued(), parserMs: performance.now() - start })
          callback?.()
        })
      })
      foreground.userInput(text)
      echo(liveOutput(text, cursor))
    }
    await act(async () => {
      if (hidePending) flushSync(() => mount(peers, 'all'))
      send(first + 'nend')
      if (hidePending) flushSync(() => mount(peers))
      key('w', 7)
      await vi.waitFor(() => expect(held).toHaveLength(count))
      await vi.waitFor(() => expect(foreground.completed).toContain('w'))
      // All parsers request their second turn before the second key arrives.
      const nextTask = yieldTerminalWork()
      for (const resume of held) resume()
      await nextTask
      key('x', 8)
      await vi.waitFor(() => expect(foreground.completed).toContain('x'))
      await vi.waitFor(() => {
        expect(fixture.write).toHaveBeenCalledTimes(count + 2)
        expect(hidden.every(term => term.completed.at(-1)?.endsWith('nend'))).toBe(true)
      })
    })
    expect(foreground.buffer.active.getLine(0)?.translateToString(true)).toBe('before wx')
    expect(fixture.write).toHaveBeenNthCalledWith(1, session.control, 'w', 'user', expect.anything())
    expect(fixture.write).toHaveBeenNthCalledWith(2, session.control, 'x', 'user', expect.anything())
    expect(issued()).toBe(2 * count)
    for (const [index, term] of hidden.entries()) {
      expect(term.completed.join('')).toBe('tail' + first + 'nend')
      expect(term.buffer.active.getLine(0)?.translateToString(true)).toBe('tailend')
      expect(fixture.write).toHaveBeenCalledWith(expect.objectContaining({ runId: 'checkpoint-' + index }), '\x1b[0n', 'terminal-protocol', expect.anything())
    }
    const destination = process.env.TERMINAL_LIVE_SAMPLES
    if (destination) appendFileSync(destination, JSON.stringify({ count, hidePending, samples, completed: issued(), replies: fixture.write.mock.calls.length - 2 }) + '\n')
    expect(samples.map(sample => sample.issuedAtKey)).toEqual([0, count])
    for (const sample of samples) {
      expect(sample.issuedAtWrite - sample.issuedAtKey).toBeLessThanOrEqual(1)
      expect(sample.issuedAtEcho - sample.issuedAtKey).toBeLessThanOrEqual(1)
    }
    expect(samples[1]!.issuedAtWrite - count, 'background work progresses between visible turns').toBe(1)
    const sample = liveContentionSample()
    expect(sample).toMatchObject({ hiddenRuns: count, events: count, bytes: count * (first.length + 4), writes: 2 * count,
      compositions: 2 * count, evictedBytes: 0, visibleEchoes: 2, replies: count })
    Object.assign(task.meta, { benchmark: { [`pressure-${count}${hidePending ? '-hide' : ''}`]: {
      ...sample, maxAhead: Math.max(...samples.map(item => item.issuedAtEcho - item.issuedAtKey)),
      echoMaxMs: Math.max(...samples.map(item => item.parserMs))
    } } })
  })

it.each(['history', 'empty', 'failed'])('limits simultaneous hidden backfills ahead of input and preserves the live suffix (%s)', async result => {
  const { peers, mount, hidden, foreground, echo, send } = await contendForLive(12)
  let release!: () => void
  const read = new Promise<void>(resolve => { release = resolve })
  const dataBytes = new TextEncoder().encode('\x1b[5n')
  fixture.replay.mockImplementation(async (runId: string, startByte: number) => {
    await read
    if (result === 'failed') throw new Error('History read failed')
    if (result === 'empty') return { gap: null, replay: [] }
    return { gap: null, replay: [{ runId, dataBytes, startByte, endByte: startByte + dataBytes.length }] }
  })
  const write = foreground.write.bind(foreground)
  let ahead = -1
  vi.spyOn(foreground, 'write').mockImplementationOnce((data, callback) => write(data, () => {
    ahead = hidden.reduce((sum, term) => sum + term.written.length - 1, 0)
    flushSync(() => mount(peers.slice(0, -1)))
    callback?.()
  }))
  await act(async () => {
    send('live', 8)
    await vi.waitFor(() => expect(fixture.replay).toHaveBeenCalledTimes(hidden.length))
    release()
    foreground.userInput('g')
    echo(liveOutput('g', 7))
    await vi.waitFor(() => expect(foreground.completed).toContain('g'))
    await vi.waitFor(() => expect(hidden.slice(0, -1).filter(term => term.completed.includes('live'))).toHaveLength(hidden.length - 1))
  })
  expect(fixture.write).toHaveBeenCalledExactlyOnceWith(session.control, 'g', 'user', expect.anything())
  for (const term of hidden.slice(0, -1)) expect(term.completed).toEqual(['tail', result === 'history' ? '\x1b[5n' : '\x18', 'live'])
  const destination = process.env.TERMINAL_LIVE_SAMPLES
  if (destination) appendFileSync(destination, JSON.stringify({ result, backfills: hidden.length, issuedAtEcho: ahead, retiredWrites: hidden.at(-1)!.written.length - 1 }) + '\n')
  expect(ahead).toBeGreaterThanOrEqual(0)
  expect(ahead).toBeLessThanOrEqual(1)
  expect(hidden.at(-1)!.written).toEqual(['tail'])
  expect(fixture.detach).toHaveBeenCalledExactlyOnceWith(peers.at(-1)!.id)
})

it('live contention promotes the revealed reader and releases retired waits', async () => {
  const { peers, hidden, mount, send } = await contendForLive(3)
  const order: number[] = []
  for (const [index, term] of hidden.entries()) {
    const write = term.write.bind(term)
    vi.spyOn(term, 'write').mockImplementationOnce((data, callback) => { order.push(index); write(data, callback) })
  }
  await act(async () => {
    send('wake')
    flushSync(() => mount([peers[0]!, peers[2]!], peers[2]))
    await vi.waitFor(() => expect(hidden[0]!.completed).toContain('wake'))
    await vi.waitFor(() => expect(hidden[2]!.completed).toContain('wake'))
  })
  expect(order).toEqual([2, 0])
  expect(hidden[1]!.written).toEqual(['tail'])
  expect(fixture.detach).toHaveBeenCalledExactlyOnceWith(peers[1]!.id)
})

async function contendForHistory(count: number) {
  // Split a status query across parser batches. Replaying it must not send a live reply.
  const tail = '\0'.repeat(TERMINAL_REPLAY_BATCH_BYTES - 3) + '\x1b[5ntail'
  const group = await contendForReplay(count, 32, tail)
  const held = new Map<FixtureTerminal, () => void>(), resumed: number[] = []
  for (const [index, term] of group.hidden.entries()) {
    const write = term.write.bind(term)
    vi.spyOn(term, 'write').mockImplementation((data, callback) => {
      if (term.written.length === 1) return write(data, () => held.set(term, callback!))
      if (term.written.length === 2) resumed.push(index)
      write(data, callback)
    })
  }
  await act(async () => {
    group.start()
    await vi.waitFor(() => expect(held.size).toBe(count))
  })
  // Finish the first history batches together. Queue input in the next host task,
  // after all parser callbacks have requested their next turn on the real channel.
  const nextTask = yieldTerminalWork()
  for (const term of group.hidden) held.get(term)!()
  await nextTask
  return { ...group, resumed, tail }
}

it('live contention keeps a hidden protocol reply moving during a burst of replay batches', async () => {
  const { peers, mount, foreground, echo, resumed } = await contendForHistory(12)
  const write = foreground.write.bind(foreground)
  let ahead = -1
  vi.spyOn(foreground, 'write').mockImplementationOnce((data, callback) => { ahead = resumed.length; write(data, callback) })
  await act(async () => {
    flushSync(() => mount(peers, null))
    echo(liveOutput('\x1b[5n', 7))
    await vi.waitFor(() => expect(rendererPerformance.snapshot().terminals.filter(term => term.liveReady)).toHaveLength(13))
    await vi.waitFor(() => expect(fixture.write).toHaveBeenCalledExactlyOnceWith(session.control, '\x1b[0n', 'terminal-protocol', expect.anything()))
  })
  expect(resumed).toHaveLength(12)
  expect(ahead).toBeGreaterThanOrEqual(0)
  expect(ahead).toBeLessThanOrEqual(1)
})

it.each([2, 12])('history contention bounds work ahead of a visible echo with %i hidden Runs', async count => {
  const { hidden, foreground, echo, checkpoint, resumed, tail } = await contendForHistory(count)
  const write = foreground.write.bind(foreground)
  let issuedAtEcho = -1
  vi.spyOn(foreground, 'write').mockImplementationOnce((data, callback) => {
    issuedAtEcho = resumed.length
    write(data, callback)
  })
  const issuedAtKey = resumed.length
  await act(async () => {
    foreground.userInput('w')
    echo(liveOutput('w', 7))
    await vi.waitFor(() => expect(foreground.completed).toContain('w'))
    await vi.waitFor(() => expect(rendererPerformance.snapshot().terminals.filter(term => term.liveReady)).toHaveLength(count + 1))
  })
  expect(foreground.buffer.active.getLine(0)?.translateToString(true)).toBe('before w')
  expect(fixture.write).toHaveBeenCalledExactlyOnceWith(session.control, 'w', 'user', expect.anything())
  for (const term of hidden) expect(term.completed.join('')).toBe(checkpoint + tail)
  expect(issuedAtKey).toBe(0)
  expect(issuedAtEcho - issuedAtKey).toBe(1)
})

it('history contention promotes the revealed reader and cancels a retired reader before its next batch', async () => {
  const { mount, peers, hidden, checkpoint, resumed, tail } = await contendForHistory(3)
  const [waiting, retired, promoted] = hidden as [FixtureTerminal, FixtureTerminal, FixtureTerminal]
  await act(async () => {
    flushSync(() => mount([peers[0]!, peers[2]!], peers[2]))
    await vi.waitFor(() => expect(rendererPerformance.snapshot().terminals.filter(term => term.liveReady)).toHaveLength(3))
  })
  expect(resumed).toEqual([2, 0])
  expect(retired.written).toHaveLength(2)
  expect(retired.dispose).toHaveBeenCalledOnce()
  expect(fixture.detach).toHaveBeenCalledExactlyOnceWith(peers[1]!.id)
  for (const term of [waiting, promoted]) expect(term.completed.join('')).toBe(checkpoint + tail)
})

it.each([[12, 0], [2, 32], [29, 32], [29, 10_000]])('checkpoint contention with %i hidden Runs and %i rows', async (count, rows) => {
  const { peers, hidden, foreground, echo, checkpoint, start } = await contendForReplay(count, rows)
  const first = hidden[0]!, write = first.write.bind(first)
  let release!: () => void, issuedAtKey = -1, issuedAtEcho = -1, keyAt = 0, parserMs = 0
  const foregroundWrite = foreground.write.bind(foreground)
  vi.spyOn(foreground, 'write').mockImplementationOnce((data, callback) => foregroundWrite(data, () => {
    parserMs = performance.now() - keyAt
    issuedAtEcho = hidden.reduce((sum, term) => sum + term.written.length, 0)
    callback?.()
  }))
  // Stall the first parser callback only. The other parsers and user input must not depend on it.
  vi.spyOn(first, 'write').mockImplementationOnce((data, callback) => {
    write(data, () => { release = callback! })
    queueMicrotask(() => {
      issuedAtKey = hidden.filter(term => term.written.length > 0).length
      keyAt = performance.now()
      foreground.userInput('w')
      echo(liveOutput('w', 7))
    })
  })
  await act(async () => {
    start()
    await vi.waitFor(() => {
      expect(foreground.completed).toContain('w')
      expect(hidden.slice(1).every(term => term.completed.includes('tail'))).toBe(true)
      expect(release).toBeDefined()
    }, { timeout: 10000 })
  })
  expect(foreground.buffer.active.getLine(0)?.translateToString(true)).toBe('before w')
  expect(first.written).toHaveLength(1)
  await act(async () => {
    release()
    await vi.waitFor(() => expect(rendererPerformance.snapshot().terminals.filter(term => term.liveReady)).toHaveLength(count + 1))
  })
  expect(fixture.write).toHaveBeenCalledExactlyOnceWith(session.control, 'w', 'user', expect.anything())
  for (const term of hidden) expect(term.completed.join('')).toBe(checkpoint + 'tail')
  const checkpointWrites = hidden.reduce((sum, term) => sum + term.completed.length - 1, 0)
  expect(checkpointWrites).toBe(count * Math.ceil(checkpoint.length / TERMINAL_REPLAY_BATCH_BYTES))
  const last = peers.at(-1)!
  const startByte = checkpoint.length + 4
  await act(async () => {
    fixture.receive!({ type: 'core', hostId: 'local', event: { type: 'terminal-output', run: last.control.run,
      dataBytes: new TextEncoder().encode('\x1b[5n'), evidence: { outputByteRange: { startByte, endByte: startByte + 4 } } } } as RuntimeEvent)
    await vi.waitFor(() => expect(fixture.write).toHaveBeenCalledTimes(2))
  })
  expect(fixture.write).toHaveBeenLastCalledWith(last.control, '\x1b[0n', 'terminal-protocol', expect.anything())
  const destination = process.env.TERMINAL_CHECKPOINT_SAMPLES
  if (destination) appendFileSync(destination, JSON.stringify({ count, rows, issuedAtKey, issuedAtEcho, parserMs,
    checkpointBytes: checkpoint.length * count, checkpointWrites }) + '\n')
  expect(issuedAtKey, 'unrelated hidden seeds admitted in the first parser task').toBe(1)
  expect(issuedAtEcho, 'the visible drain gets the next turn').toBe(1)
})

it('checkpoint contention promotes the revealed owner, drops a retired wait and isolates a parser failure', async () => {
  const { mount, peers, hidden, start, checkpoint } = await contendForReplay(4, 32)
  const [broken, waiting, retired, promoted] = hidden as [FixtureTerminal, FixtureTerminal, FixtureTerminal, FixtureTerminal]
  const order: string[] = []
  for (const [name, term] of [['waiting', waiting], ['promoted', promoted]] as const) {
    const write = term.write.bind(term)
    vi.spyOn(term, 'write').mockImplementationOnce((data, callback) => { order.push(name); write(data, callback) })
  }
  vi.spyOn(broken, 'write').mockImplementationOnce(() => {
    flushSync(() => mount(peers.filter(peer => peer !== peers[2]), peers[3]))
    throw new Error('Failed checkpoint parser')
  })
  await act(async () => {
    start()
    await vi.waitFor(() => expect(rendererPerformance.snapshot().terminals.filter(term => term.liveReady)).toHaveLength(3))
  })
  expect(order).toEqual(['promoted', 'waiting'])
  expect(rootContainer.textContent).toContain('Failed checkpoint parser')
  expect(retired.written).toEqual([])
  expect(retired.dispose).toHaveBeenCalledOnce()
  expect(fixture.detach).toHaveBeenCalledExactlyOnceWith(peers[2]!.id)
  expect(fixture.attach).toHaveBeenCalledTimes(5)
  for (const term of [waiting, promoted]) expect(term.completed.join('')).toBe(checkpoint + 'tail')
  promoted.userInput('p')
  expect(fixture.write).toHaveBeenCalledExactlyOnceWith(peers[3]!.control, 'p', 'user', expect.anything())
})

const firstYieldCases = [[1, 'retire'], [7, 'retire'], [24, 'retire'], [7, 'reveal']] as const
it.each(firstYieldCases)('checkpoint contention during the first yield of %i batches: %s', async (batches, action) => {
  const rows = batches * TERMINAL_REPLAY_BATCH_BYTES / 64 - 1
  const { mount, peers, hidden, start, checkpoint } = await contendForReplay(1, rows)
  expect(Math.ceil(checkpoint.length / TERMINAL_REPLAY_BATCH_BYTES)).toBe(batches)
  const restore = vi.spyOn(terminalReplay, 'restoreTerminalCheckpoint')
  const schedule = terminalReplay.yieldTerminalWork
  const countSlices = (bytes: Uint8Array) => vi.spyOn(bytes, 'subarray')
  let slices: ReturnType<typeof countSlices> | undefined
  const tasks = vi.spyOn(terminalReplay, 'yieldTerminalWork').mockImplementation(signal => {
    const pending = schedule(signal)
    if (!slices && hidden[0]!.completed.length === 1) {
      // Inspect only the remaining seed while the real hidden wait is still queued.
      slices = countSlices(restore.mock.calls.at(-1)![0])
      flushSync(() => action === 'retire' ? mount([]) : mount(peers, peers[0]))
    }
    return pending
  })
  try {
    await act(async () => {
      start()
      await vi.waitFor(() => {
        expect(slices).toBeDefined()
        if (action === 'reveal') expect(hidden[0]!.completed).toContain('tail')
        else expect(['fulfilled', 'rejected']).toContain(restore.mock.settledResults.at(-1)?.type)
      })
    })
    if (action === 'reveal') {
      expect(hidden[0]!.completed.join('')).toBe(checkpoint + 'tail')
      expect(fixture.detach).not.toHaveBeenCalled()
      expect(slices).toHaveBeenCalledTimes(batches - 1)
      return
    }
    expect(hidden[0]!.completed).toEqual([checkpoint.slice(0, TERMINAL_REPLAY_BATCH_BYTES)])
    expect(hidden[0]!.written).toEqual(hidden[0]!.completed)
    expect(hidden[0]!.dispose).toHaveBeenCalledOnce()
    expect(fixture.detach).toHaveBeenCalledExactlyOnceWith(peers[0]!.id)
    const counts = { slices: slices!.mock.calls.length, tasks: tasks.mock.calls.length,
      ordinary: tasks.mock.calls.filter(([signal]) => !signal).length }
    const destination = process.env.TERMINAL_CHECKPOINT_SAMPLES
    if (destination) appendFileSync(destination, JSON.stringify({ batches, ...counts }) + '\n')
    expect(counts).toEqual({ slices: 0, tasks: 2, ordinary: 0 })
  } finally {
    slices?.mockRestore()
    tasks.mockRestore()
    restore.mockRestore()
  }
})

it('uses the shared width table for the first characters parsed by a mounted TerminalView', async () => {
  const attachment = continuedAttachment('before ')
  const prefix = new TextEncoder().encode('🧪X')
  attachment.terminal.restoreBytes = prefix
  attachment.terminal.checkpoint.throughByte = prefix.byteLength
  const tail = attachment.replay[0]!
  tail.startByte = prefix.byteLength
  tail.endByte = tail.startByte + tail.dataBytes.byteLength
  attachment.session.latestOutputBytes = tail.endByte
  fixture.attach.mockResolvedValue(attachment)

  await render(true)
  expect(fixture.terminals).toHaveLength(1)
  const terminal = fixture.terminals[0]!
  expect(terminal.completed[0]).toBe('🧪X')
  const firstLine = terminal.buffer.active.getLine(0)!
  expect(firstLine.getCell(0)!.getWidth()).toBe(2)
  expect(firstLine.getCell(2)!.getChars()).toBe('X')
})

it.each([false, true])('passes original replay storage through the mounted parser (fragmented=%s)', async fragmented => {
  const attachment = continuedAttachment('before ')
  const raw = attachment.replay[0]!.dataBytes
  if (fragmented) attachment.replay = ['bef', 'ore '].map((data, index) => ({
    ...attachment.replay[0]!, data, startByte: index === 0 ? 0 : 3, endByte: index === 0 ? 3 : 7,
    dataBytes: new TextEncoder().encode(data)
  }))
  fixture.attach.mockResolvedValue(attachment)
  const { Terminal } = await import('@xterm/headless')
  const write = vi.spyOn(Terminal.prototype, 'write')
  try {
    await render(true)
    const terminal = fixture.terminals[0]!
    const accepted = write.mock.calls.flatMap(([data], index) => write.mock.contexts[index] === terminal ? [data] : []) as Uint8Array[]
    expect(accepted).toHaveLength(2)
    expect(Object.is(accepted[0]!.buffer, attachment.terminal.restoreBytes.buffer)).toBe(true)
    expect(accepted[1]).toEqual(raw)
    if (fragmented) {
      expect(accepted[1]!.buffer.byteLength).toBe(raw.byteLength)
      for (const source of attachment.replay) expect(accepted[1]!.buffer).not.toBe(source.dataBytes.buffer)
    } else {
      expect(Object.is(accepted[1]!.buffer, raw.buffer)).toBe(true)
      expect(accepted[1]!.byteOffset).toBe(raw.byteOffset)
    }
    expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe('before ')
    await act(async () => terminal.userInput('input after replay'))
    expect(fixture.write).toHaveBeenLastCalledWith(session.control, 'input after replay', 'user', expect.anything())
    expect(fixture.attach).toHaveBeenCalledExactlyOnceWith(session.control, 0)
  } finally { write.mockRestore() }
})

it.each(['start clock', 'completion clock', 'diagnostic recorder'] as const)(
  'keeps confirmed output and exact refresh independent of a failed %s', async stage => {
    fixture.attach.mockResolvedValue(continuedAttachment('before '))
    const control = { refresh: null as (() => Promise<void>) | null }
    const observation = { onObservationRefresh: (value: (() => Promise<void>) | null) => { control.refresh = value },
      onRefreshSession: vi.fn(async () => ({ ...session, latestOutputBytes: 12 })) }
    await render(true, observation)
    const terminal = fixture.terminals[0]!, baseline = terminal.completed.length
    const failure = new Error('Original write observation failed: ' + stage)
    const start = rendererPerformance.start.bind(rendererPerformance)
    let faultObserved = false
    const observer = stage === 'diagnostic recorder'
      ? vi.spyOn(rendererPerformance, 'terminalWrite').mockImplementationOnce(() => { faultObserved = true; throw failure })
      : vi.spyOn(rendererPerformance, 'start').mockImplementation(() => {
        if (!faultObserved && (stage === 'start clock' || terminal.completed.length > baseline)) { faultObserved = true; throw failure }
        return start()
      })
    try {
      await act(async () => { fixture.receive!(liveOutput(' once', 7)) })
      await act(async () => { await vi.waitFor(() => expect(terminal.completed.slice(baseline).join('')).toBe(' once')) })
      await act(async () => { await yieldTerminalWork() })
      expect(faultObserved).toBe(true)
      expect(rendererPerformance.snapshot().terminals[0]).toMatchObject({ inFlightWrites: 0, queuedBytes: 0,
        liveReady: true, acceptsInput: true, writes: { live: { started: 1, completed: 1, bytes: 5,
          callbackWall: { count: stage === 'diagnostic recorder' ? 1 : 0 } } } })
      expect(rootContainer.textContent).toContain(failure.message)
      fixture.refreshAttachment.mockImplementation(async (target, attachmentId, cursor) => {
        expect(target).toEqual(session.control)
        expect(attachmentId).toBe('attachment-retained')
        expect(cursor, 'the original parser callback confirmed these exact bytes').toBe(12)
        return continuedAttachment('before  once')
      })
      await act(async () => { await control.refresh!() })
      expect(fixture.refreshAttachment.mock.calls.map(call => call[2]),
        'explicit refresh must reach the original owner at the callback-confirmed cursor without duplicate parsing').toEqual([12])
      expect(terminal.completed.slice(baseline).join(''), 'refresh must not parse confirmed bytes again').toBe(' once')
      expect(rootContainer.textContent, 'unrelated metadata/attachment success cannot erase this observer failure').toContain(failure.message)
      await render(false, observation); await render(true, observation)
      expect(rootContainer.textContent).toContain(failure.message)
      expect(fixture.terminals).toEqual([terminal]); expect(fixture.attach).toHaveBeenCalledOnce()
      expect(fixture.detach).not.toHaveBeenCalled(); expect(terminal.dispose).not.toHaveBeenCalled()
      terminal.input('HEALTHY_AFTER_WRITE_OBSERVER_FAILURE', true)
      expect(fixture.write).toHaveBeenCalledWith(session.control, 'HEALTHY_AFTER_WRITE_OBSERVER_FAILURE', 'terminal-protocol', expect.anything())
      const destination = process.env.AGENTMUX_TERMINAL_T087_SAMPLES
      if (destination) appendFileSync(destination, JSON.stringify({ phase: 'confirmed-observation-failure', stage,
        parsedBytes: new TextEncoder().encode(terminal.completed.slice(baseline).join('')).byteLength,
        refreshCursor: fixture.refreshAttachment.mock.calls[0]![2], attachmentRequests: fixture.refreshAttachment.mock.calls.length,
        inFlightWrites: rendererPerformance.snapshot().terminals[0]!.inFlightWrites, queuedBytes: rendererPerformance.snapshot().terminals[0]!.queuedBytes,
        failureStillVisible: rootContainer.textContent?.includes(failure.message), originalRun: session.control.run.runId,
        sameTerminal: fixture.terminals.length === 1, inputPortAvailable: true }) + '\n')
    } finally { observer.mockRestore() }
  })

it('keeps an actual parser rejection original when its separate write observer also fails', async () => {
  const parserFailure = new Error('Original parser write unconfirmed'), observerFailure = new Error('Separate write observer unavailable')
  const originalRecorder = clientIncidents.createClientIncidentRecorder
  const failures: unknown[] = []
  const recorder = vi.spyOn(clientIncidents, 'createClientIncidentRecorder').mockImplementation(options => {
    const owner = originalRecorder(options), capture = owner.capture.bind(owner)
    vi.spyOn(owner, 'capture').mockImplementation((...args) => { failures.push(args[2]); return capture(...args) })
    return owner
  })
  let writer: ReturnType<typeof vi.spyOn> | undefined, observer: ReturnType<typeof vi.spyOn> | undefined
  try {
    fixture.attach.mockResolvedValue(continuedAttachment('before '))
    const control = { refresh: null as (() => Promise<void>) | null }
    await render(true, { onObservationRefresh: value => { control.refresh = value },
      onRefreshSession: async () => ({ ...session, latestOutputBytes: 12 }) })
    const terminal = fixture.terminals[0]!, baseline = terminal.completed.length
    writer = vi.spyOn(terminal, 'write').mockImplementationOnce(() => { throw parserFailure })
    observer = vi.spyOn(rendererPerformance, 'terminalWrite').mockImplementationOnce(() => { throw observerFailure })
    await act(async () => { fixture.receive!(liveOutput(' once', 7)); await yieldTerminalWork() })
    await act(async () => { await vi.waitFor(() => expect(failures).toContain(parserFailure)) })
    expect(terminal.completed.slice(baseline)).toEqual([])
    expect(fixture.refreshAttachment).not.toHaveBeenCalled()
    expect(rootContainer.textContent).toContain(parserFailure.message)
    expect(rootContainer.textContent).toContain(observerFailure.message)
    expect(rootContainer.textContent).not.toContain('source_gap')
    expect(rendererPerformance.snapshot().terminals[0]).toMatchObject({ inFlightWrites: 0, queuedBytes: 0,
      writes: { live: { started: 1, completed: 0 } } })
    const destination = process.env.AGENTMUX_TERMINAL_T087_SAMPLES
    if (destination) appendFileSync(destination, JSON.stringify({ phase: 'unconfirmed-parser-negative-control',
      originalErrorRetained: failures.includes(parserFailure), parserCallbacks: terminal.completed.length - baseline,
      attachmentRequests: fixture.refreshAttachment.mock.calls.length, noReplay: true, originalRun: session.control.run.runId }) + '\n')

    // An explicit refresh must still reach the original lease at the last confirmed byte.
    fixture.refreshAttachment.mockRejectedValueOnce(new Error('Original attachment unavailable'))
    await act(async () => { await control.refresh!() })
    expect(fixture.refreshAttachment).toHaveBeenCalledExactlyOnceWith(session.control, 'attachment-retained', 7)
    expect(rootContainer.textContent).toContain('Original attachment unavailable')
    expect(terminal.completed.slice(baseline)).toEqual([])
    expect(fixture.detach).not.toHaveBeenCalled()
  } finally { writer?.mockRestore(); observer?.mockRestore(); recorder.mockRestore() }
})

it('sends accepted hidden output to the original write owner while ordinary timers are suspended', async () => {
  await render(false)
  const terminal = fixture.terminals[0]!
  const text = Array.from({ length: 40 }, (_, index) => `\r frame ${index} 中🙂\u001b[31mred\u001b[0m `).join('')
  const data = new TextEncoder().encode(text)
  const writes = vi.spyOn(terminal, 'write')
  let merged: Uint8Array
  let events = 0
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await act(async () => {
      for (let offset = 0; offset < data.byteLength; offset += 7) {
        fixture.receive!(liveOutput(data.subarray(offset, offset + 7), 7 + offset))
        events++
      }
      // Queue the barrier behind the hidden live drain; no ordinary timer advances.
      await yieldTerminalWork(undefined, 'hidden-live')
    })
    expect(events).toBeGreaterThan(1)
    expect(rendererPerformance.snapshot().terminals[0]!.writes.live).toMatchObject({ started: 1, completed: 0, bytes: data.byteLength })
    // The first live CSI may need its own parser call after replay. Its
    // predecessor must reach xterm even while xterm's callback timer is held.
    expect(writes).toHaveBeenCalledOnce()
    const first = writes.mock.calls[0]![0] as Uint8Array
    expect(first.byteLength).toBe(data.indexOf(0x1b))
    merged = new Uint8Array(first.buffer, first.byteOffset, data.byteLength)
    expect(merged).toEqual(data)
  } finally {
    // Let the headless parser finish its own callback before releasing this fixture.
    await act(async () => { await vi.runAllTimersAsync() })
    vi.useRealTimers()
  }
  await act(async () => { await vi.waitFor(() => expect(terminal.completed.join('')).toBe('before ' + text)) })
  expect(rendererPerformance.snapshot().terminals[0]!.writes.live).toMatchObject({ started: 1, completed: 1, bytes: data.byteLength })
  const line = terminal.buffer.active.getLine(0)!
  expectParserSpan(writes.mock.calls.map(([part]) => part), merged)
  writes.mockRestore()
  expect(line.translateToString(true)).toBe(' frame 39 中🙂red ')
  expect(line.getCell(terminal.buffer.active.cursorX - 4)?.getFgColor()).toBe(1)
  expect(rendererPerformance.snapshot().terminals[0]).toMatchObject({ visible: false, liveReady: true, acceptsInput: true, queuedBytes: 0 })
  if (process.env.AGENTMUX_TERMINAL_T084_SAMPLES) appendFileSync(process.env.AGENTMUX_TERMINAL_T084_SAMPLES,
    JSON.stringify({ phase: 'hidden-no-timer', events, bytes: data.byteLength, writes: terminal.written.length - 1,
      liveBatches: rendererPerformance.snapshot().terminals[0]!.writes.live.started,
      originalBytesPreserved: terminal.completed.join('') === 'before ' + text, ordinaryTimerAdvancesBeforeWrite: 0 }) + '\n')
})

it('refresh waits for accepted hidden bytes and reveal preserves the same original terminal', async () => {
  let refresh: (() => Promise<void>) | null = null
  const data = 'hidden 中🙂'
  const endByte = 7 + new TextEncoder().encode(data).byteLength
  const observation = { onObservationRefresh: (value: (() => Promise<void>) | null) => { refresh = value },
    onRefreshSession: async () => ({ ...session, latestOutputBytes: endByte }) }
  await render(false, observation)
  const terminal = fixture.terminals[0]!
  fixture.refreshAttachment.mockImplementation(async (control, attachmentId, cursor) => {
    expect(terminal.completed).toContain(data)
    expect(control).toEqual(session.control)
    expect(attachmentId).toBe('attachment-retained')
    expect(cursor).toBe(endByte)
    return { attachmentId, currentSize: { cols: 80, rows: 24 }, session: { ...session, latestOutputBytes: endByte },
      terminal: { type: 'unavailable', reason: 'source_gap' }, resizeRevision: 0, gap: null, replay: [] }
  })
  await act(async () => {
    fixture.receive!(liveOutput(data, 7))
    expect(refresh).not.toBeNull()
    await refresh!()
  })
  expect(fixture.refreshAttachment).toHaveBeenCalledOnce()
  await render(true, observation)
  expect(fixture.terminals).toEqual([terminal])
  expect(fixture.attach).toHaveBeenCalledOnce()
  expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe('before ' + data)
  fixture.receive!(liveOutput(' now', endByte))
  await act(async () => { await vi.waitFor(() => expect(terminal.completed).toContain(' now')) })
  expect(terminal.written.join('')).toBe('before ' + data + ' now')
})

it('retires a queued hidden drain before its original host task can write', async () => {
  await render(false)
  const terminal = fixture.terminals[0]!
  await act(async () => {
    fixture.receive!(liveOutput('retired bytes', 7))
    root!.unmount()
    root = null
    await yieldTerminalWork()
  })
  expect(terminal.written).toEqual(['before '])
  expect(terminal.dispose).toHaveBeenCalledOnce()
  expect(fixture.detach).toHaveBeenCalledExactlyOnceWith('attachment-retained')
  expect(fixture.unsubscribe).toHaveBeenCalledOnce()
  expect(terminalResourceOwnerCounts()).toEqual({ terminalViews: 0, terminalAddons: 0, terminalListeners: 0 })
})

it('reports a visible terminal awaiting attachment as unready, then observes the same Run becoming interactive', async () => {
  const attached = await fixture.attach.getMockImplementation()!()
  let resolveAttach!: (value: unknown) => void
  fixture.attach.mockReturnValue(new Promise(resolve => { resolveAttach = resolve }))
  await act(async () => root!.render(<TerminalView session={session} themeId="graphite" interactiveResize={false} visible autoFocus={false} linkOrigin={linkOrigin} />))
  expect(rendererPerformance.snapshot().terminals).toMatchObject([{ runId: 'run-retained', visible: true, revealed: false, liveReady: false, acceptsInput: true, replaying: true, readySinceAt: null }])
  await act(async () => fixture.receive!({ type: 'core', hostId: 'local', event: {
    type: 'terminal-output', run: session.control.run, dataBytes: new TextEncoder().encode('live'),
    evidence: { outputByteRange: { startByte: 7, endByte: 11 } }
  } } as RuntimeEvent))
  expect(rendererPerformance.snapshot().terminals[0]).toMatchObject({ pendingItems: 1, pendingBytes: 4 })
  await act(async () => { resolveAttach(attached); await vi.waitFor(() => expect(fixture.terminals[0]?.completed).toContain('before ')) })
  const current = rendererPerformance.snapshot().terminals[0]!
  expect(current).toMatchObject({ runId: 'run-retained', visible: true, liveReady: true, acceptsInput: true, replaying: false, pendingItems: 0, pendingBytes: 0 })
  expect(current.readySinceAt).toBeGreaterThanOrEqual(current.visibleSinceAt!)
  expect(fixture.attach).toHaveBeenCalledOnce(); expect(fixture.detach).not.toHaveBeenCalled()
})

it('moves only the retained Terminal view to its actual document and keeps the original attachment and parser', async () => {
  const observe = vi.fn(), disconnect = vi.fn(), childObserve = vi.fn()
  vi.stubGlobal('ResizeObserver', class { observe = observe; disconnect = disconnect })
  let currentDocument=document
  const tree=()=> <WorkbenchDocumentContext.Provider value={{document:currentDocument,window:null}}><TerminalView session={session} themeId="graphite" interactiveResize={false} visible autoFocus={false} linkOrigin={linkOrigin}/></WorkbenchDocumentContext.Provider>
  await act(async()=>root!.render(tree()))
  await act(async()=>vi.waitFor(()=>expect(fixture.terminals[0]?.completed).toContain('before ')))
  const original=fixture.terminals[0]!, originalElement=(original as unknown as {element:HTMLElement}).element, originalGpu=fixture.webgl[0]!
  expect(fixture.webgl).toHaveLength(1)
  const frame=document.createElement('iframe');document.body.append(frame)
  const child=frame.contentDocument!
  Object.defineProperty(child.defaultView!, 'ResizeObserver', { configurable: true, value: class { observe = childObserve; disconnect() {} } })
  child.body.append(child.adoptNode(rootContainer));currentDocument=child
  await act(async()=>root!.render(tree()))
  expect(fixture.terminals).toHaveLength(1);expect(fixture.terminals[0]).toBe(original);expect(original.open).toHaveBeenCalledTimes(2)
  expect(originalGpu.disposed).toHaveBeenCalledOnce();expect(fixture.webgl).toHaveLength(2);expect(terminalResourceOwnerCounts().terminalAddons).toBe(3)
  expect(terminalAddonOwnerCounts()).toEqual({ terminalBaseAddons: 2, terminalImageAddons: 1, terminalWebglAddons: 1, terminalWebglAddonViews: 1 })
  expect((original as unknown as {element:HTMLElement}).element).toBe(originalElement);expect(originalElement.ownerDocument).toBe(child)
  expect(observe).toHaveBeenCalledExactlyOnceWith(originalElement.parentElement)
  expect(disconnect).toHaveBeenCalledOnce()
  expect(childObserve).toHaveBeenCalledExactlyOnceWith(originalElement.parentElement)
  await hiddenOutput('continued',7)
  expect(original.buffer.active.getLine(0)?.translateToString(true)).toBe('before continued')
  expect(original.dispose).not.toHaveBeenCalled();expect(fixture.attach).toHaveBeenCalledExactlyOnceWith(session.control,0)
  expect(fixture.detach).not.toHaveBeenCalled();expect(fixture.unsubscribe).not.toHaveBeenCalled()
  // The headless fixture proves the product consumer's attachment lifecycle. The real
  // native-window gate separately verifies public xterm reparenting and GPU rendering.
  await act(async()=>root!.unmount());root=null;frame.remove()
})

it.each(['reading', 'latest', 'later wheel', 'later pointer', 'later key', 'later touch'])('keeps actual terminal reading intent across its document move, reflow and later input: %s', async mode => {
  let currentDocument=document
  const tree=()=> <WorkbenchDocumentContext.Provider value={{document:currentDocument,window:null}}><TerminalView session={session} themeId="graphite" interactiveResize={false} visible autoFocus={false} linkOrigin={linkOrigin}/></WorkbenchDocumentContext.Provider>
  await act(async()=>root!.render(tree()))
  await act(async()=>vi.waitFor(()=>expect(fixture.terminals[0]?.completed).toContain('before ')))
  const terminal=fixture.terminals[0]!, originalElement=(terminal as unknown as {element:HTMLElement}).element
  const history=Array.from({length:300},(_,index)=>`ROW_${String(index).padStart(3,'0')} ${'x'.repeat(110)}\r\n`).join('')
  await hiddenOutput(history,7)
  if(mode==='latest')terminal.scrollToBottom();else terminal.scrollToLine(60)
  const originalLine=terminal.buffer.active.viewportY, marker=mode==='latest'?undefined:terminal.registerMarker(originalLine-terminal.buffer.active.baseY-terminal.buffer.active.cursorY)
  expect(mode==='latest'||terminal.buffer.active.baseY-originalLine>20).toBe(true)
  const frameElement=document.createElement('iframe');document.body.append(frameElement)
  const child=frameElement.contentDocument!, queued=new Map<number,FrameRequestCallback>();let frameId=0
  const schedule=vi.spyOn(child.defaultView!,'requestAnimationFrame').mockImplementation(callback=>{const id=++frameId;queued.set(id,callback);return id})
  const cancel=vi.spyOn(child.defaultView!,'cancelAnimationFrame').mockImplementation(id=>{queued.delete(id)})
  try{
    child.body.append(child.adoptNode(rootContainer));currentDocument=child
    await act(async()=>root!.render(tree()))
    expect(terminal.buffer.active.viewportY).toBe(originalLine)
    expect(terminalResourceOwnerCounts()).toEqual({terminalViews:1,terminalAddons:3,terminalListeners:8})
    expect(terminalAddonOwnerCounts()).toEqual({ terminalBaseAddons: 2, terminalImageAddons: 1, terminalWebglAddons: 1, terminalWebglAddonViews: 1 })
    if(mode.startsWith('later ')){
      terminal.scrollToLine(75)
      const event=mode==='later wheel'?'wheel':mode==='later pointer'?'pointerdown':mode==='later key'?'keydown':'touchstart'
      originalElement.dispatchEvent(new child.defaultView!.Event(event,{bubbles:true}))
    }else{
      // Use the same retained public parser to reflow actual wrapped rows, then
      // deliver ordered live bytes before the delayed document restore runs.
      terminal.resize(160,20)
      await hiddenOutput('continued original output\r\n'.repeat(mode==='latest'?700:1),7+history.length)
    }
    await act(async()=>{const pending=[...queued.values()];queued.clear();for(const callback of pending)callback(0)})
    expect(terminal.buffer.active.viewportY).toBe(mode==='latest'?terminal.buffer.active.baseY:mode.startsWith('later ')?75:Math.max(0,marker!.line))
    expect(fixture.terminals).toEqual([terminal]);expect(originalElement.ownerDocument).toBe(child)
    expect(fixture.attach).toHaveBeenCalledExactlyOnceWith(session.control,0);expect(fixture.detach).not.toHaveBeenCalled();expect(fixture.unsubscribe).not.toHaveBeenCalled();expect(terminal.dispose).not.toHaveBeenCalled()
  }finally{marker?.dispose();await act(async()=>root!.unmount());root=null;schedule.mockRestore();cancel.mockRestore();frameElement.remove()}
})


it('[terminal-font-refit] refits the same attached terminal when only its font changes', async () => {
  fixture.realViewport = true
  const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 480))
  const frame = () => act(async () => new Promise<void>(resolve => window.requestAnimationFrame(() => resolve())))
  try {
    await render(true, { fontSize: 12 })
    await act(async () => vi.waitFor(() => expect(rendererPerformance.snapshot().terminals[0]?.liveReady).toBe(true)))
    await frame()
    const terminal = fixture.terminals[0]!
    expect(terminal.options).toMatchObject({ fontSize: 12 })
    expect(fixture.resize).toHaveBeenCalledWith('attachment-retained', 80, 24)
    await hiddenOutput('retained', 7)

    // Only the cell metrics change. The same-size render must not schedule another PTY change.
    for (const [fontSize, cols, rows, changed] of [
      [16, 60, 18, true], [16, 60, 18, false], [22, 44, 13, true], [12, 80, 24, true]
    ] as const) {
      fixture.resize.mockClear()
      fixture.grid = { cols, rows }
      await render(true, { fontSize })
      await frame()
      expect(fixture.terminals).toHaveLength(1)
      expect(fixture.terminals[0]).toBe(terminal)
      expect(terminal.options).toMatchObject({ fontSize })
      expect([terminal.cols, terminal.rows]).toEqual([cols, rows])
      if (changed) expect(fixture.resize).toHaveBeenCalledExactlyOnceWith('attachment-retained', cols, rows)
      else expect(fixture.resize).not.toHaveBeenCalled()
      expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe('before retained')
    }
    expect(terminal.completed.join('')).toBe('before retained')
    expect(fixture.attach).toHaveBeenCalledExactlyOnceWith(session.control, 0)
    expect(fixture.detach).not.toHaveBeenCalled()
    expect(terminal.dispose).not.toHaveBeenCalled()
    await act(async () => terminal.userInput('still connected'))
    expect(fixture.write).toHaveBeenCalledExactlyOnceWith(session.control, 'still connected', 'user', expect.anything())
  } finally { bounds.mockRestore() }
})

it.each(['combined grid', 'column reflow', 'column continuation', 'narrow continuation', 'wide continuation', 'wide padding chain', 'first-frame continuation', 'first-frame narrow continuation', 'missing marker', 'later wheel', 'latest'])('preserves the original reading through a settled document fit: %s', async mode => {
  fixture.realViewport = true
  const firstFrame = mode.startsWith('first-frame')
  const wrapped = mode === 'column reflow' || mode.endsWith('continuation') || mode === 'wide padding chain'
  fixture.grid = wrapped ? { cols: mode === 'wide padding chain' ? 81 : 80, rows: 61 } : { cols: 136, rows: 61 }
  let currentDocument = document
  const tree = () => <WorkbenchDocumentContext.Provider value={{ document: currentDocument, window: null }}><TerminalView session={session} themeId="graphite" interactiveResize={false} visible autoFocus={false} linkOrigin={linkOrigin}/></WorkbenchDocumentContext.Provider>
  await act(async () => root!.render(tree()))
  await act(async () => vi.waitFor(() => {
    expect(fixture.terminals[0]?.completed).toContain('before ')
    expect(fixture.terminals[0]?.cols).toBe(fixture.grid.cols)
    expect(fixture.terminals[0]?.rows).toBe(fixture.grid.rows)
    expect(rendererPerformance.snapshot().terminals[0]?.liveReady).toBe(true)
  }))
  const terminal = fixture.terminals[0]!, originalElement = (terminal as unknown as { element: HTMLElement }).element
  const history = mode === 'wide padding chain'
    ? 'short original line\r\n'.repeat(100) + 'w'.repeat(80) + '界'.repeat(3000) + '\r\n' + 'following original line\r\n'.repeat(200)
    : mode === 'wide continuation'
    ? 'short original line\r\n'.repeat(100) + 'w'.repeat(79) + '界' + 'tail'.repeat(25) + '\r\n' + 'following original line\r\n'.repeat(200)
    : Array.from({ length: 300 }, (_, index) => `HISTORY_${String(index).padStart(4, '0')} ${wrapped ? 'x'.repeat(110) : ''}\r\n`).join('')
  const nextByte = await hiddenOutput(history, 7)
  if (mode === 'latest') terminal.scrollToBottom()
  else terminal.scrollToLine(mode === 'column reflow' ? 112 : mode === 'wide continuation' ? 101 : mode === 'wide padding chain' ? 150 : 113)
  const firstLine = terminal.buffer.active.viewportY
  const originalCols = terminal.cols
  const frameElement = document.createElement('iframe'); document.body.append(frameElement)
  const child = frameElement.contentDocument!, queued = new Map<number, FrameRequestCallback>(); let frameId = 0
  const schedule = vi.spyOn(child.defaultView!, 'requestAnimationFrame').mockImplementation(callback => { const id = ++frameId; queued.set(id, callback); return id })
  const cancel = vi.spyOn(child.defaultView!, 'cancelAnimationFrame').mockImplementation(id => { queued.delete(id) })
  const flushFrame = async () => { await act(async () => { const callbacks = [...queued.values()]; queued.clear(); for (const callback of callbacks) callback(0) }) }
  let marker: IMarker | undefined
  const markerPort: { registerMarker(offset?: number): IMarker | undefined } = terminal
  const unavailableMarker = mode === 'missing marker' ? vi.spyOn(markerPort, 'registerMarker').mockReturnValue(undefined) : null
  if (firstFrame) {
    marker = terminal.registerMarker(112 - terminal.buffer.active.baseY - terminal.buffer.active.cursorY)
    fixture.grid = { cols: mode === 'first-frame narrow continuation' ? 40 : 160, rows: 61 }
  }
  try {
    child.body.append(child.adoptNode(rootContainer)); currentDocument = child
    await act(async () => root!.render(tree()))
    // A later proposal takes two stability frames; an already settled proposal
    // fits in the first frame, before the document's own reading restore.
    fixture.grid = wrapped ? { cols: mode === 'narrow continuation' || mode === 'wide continuation' || mode === 'wide padding chain' || mode === 'first-frame narrow continuation' ? 40 : 160, rows: 61 } : { cols: 157, rows: 54 }
    await flushFrame()
    expect(terminal.cols).toBe(firstFrame ? fixture.grid.cols : originalCols)
    expect(terminal.buffer.active.viewportY).toBe(firstFrame ? marker!.line + (mode === 'first-frame narrow continuation' ? 2 : 0) : firstLine)
    if (mode === 'later wheel') {
      terminal.scrollToLine(75)
      originalElement.dispatchEvent(new child.defaultView!.Event('wheel', { bubbles: true }))
    }
    const reading = terminal.buffer.active.viewportY
    const anchorLine = mode === 'wide continuation' || mode === 'wide padding chain' ? 100 : mode.endsWith('continuation') ? 112 : reading
    if (!firstFrame) marker = mode === 'latest' || mode === 'missing marker' ? undefined : terminal.registerMarker(anchorLine - terminal.buffer.active.baseY - terminal.buffer.active.cursorY)
    await hiddenOutput('LIVE original output\r\n', nextByte)
    await flushFrame()
    expect({ cols: terminal.cols, rows: terminal.rows }).toEqual(fixture.grid)
    const expectedLine = mode === 'latest' ? terminal.buffer.active.baseY : mode === 'missing marker' ? reading : marker!.line + (mode === 'wide padding chain' ? 100 : mode === 'narrow continuation' || mode === 'wide continuation' || mode === 'first-frame narrow continuation' ? 2 : 0)
    if (unavailableMarker) expect(unavailableMarker).toHaveBeenCalled()
    expect(terminal.buffer.active.viewportY).toBe(expectedLine)
    if (mode === 'wide continuation') expect(terminal.buffer.active.getLine(expectedLine)?.translateToString()).toMatch(/^界/)
    if (mode === 'column reflow') expect(marker!.line).toBeLessThan(reading)
    expect(fixture.resize).toHaveBeenCalledWith('attachment-retained', fixture.grid.cols, fixture.grid.rows)
    expect(fixture.terminals).toEqual([terminal]); expect(originalElement.ownerDocument).toBe(child)
    expect(fixture.attach).toHaveBeenCalledExactlyOnceWith(session.control, 0)
    expect(fixture.detach).not.toHaveBeenCalled(); expect(fixture.unsubscribe).not.toHaveBeenCalled(); expect(terminal.dispose).not.toHaveBeenCalled()
  } finally {
    unavailableMarker?.mockRestore(); marker?.dispose(); await act(async () => root!.unmount()); root = null
    schedule.mockRestore(); cancel.mockRestore(); frameElement.remove()
  }
})


// This is the public range-adapter boundary, with actual parser/reflow/markers.
// Browser SelectionService/content preservation is qualified separately in the
// ordinary Electron App with trusted pointer selection, never simulated here.
it.each(['combined short', 'hard newline', 'wrapped continuation', 'wide continuation', 'cursor continuation', 'same columns', 'trailing newline', 'reverse', 'word minimum', 'wrapped minimum', 'column'])('maps the public retained selection range through actual document reflow: %s', async mode => {
  fixture.realViewport = true
  const wrapped = mode === 'wrapped continuation' || mode === 'wide continuation' || mode === 'cursor continuation' || mode === 'wrapped minimum'
  fixture.grid = { cols: wrapped ? 80 : 136, rows: 61 }
  let currentDocument = document
  const tree = () => <WorkbenchDocumentContext.Provider value={{ document: currentDocument, window: null }}><TerminalView session={session} themeId="graphite" interactiveResize={false} visible autoFocus={false} linkOrigin={linkOrigin}/></WorkbenchDocumentContext.Provider>
  await act(async () => root!.render(tree()))
  await act(async () => vi.waitFor(() => {
    expect(fixture.terminals[0]?.completed).toContain('before ')
    expect(fixture.terminals[0]?.cols).toBe(fixture.grid.cols)
    expect(fixture.terminals[0]?.rows).toBe(fixture.grid.rows)
    expect(rendererPerformance.snapshot().terminals[0]?.liveReady).toBe(true)
  }))
  const terminal = fixture.terminals[0]!
  const history = mode === 'cursor continuation'
    ? 'short original line\r\n'.repeat(100) + 'A'.repeat(80) + 'B'.repeat(40)
    : mode === 'wide continuation'
    ? 'short original line\r\n'.repeat(100) + 'w'.repeat(79) + '界' + 'tail'.repeat(25) + '\r\n' + 'following original line\r\n'.repeat(200)
    : Array.from({ length: 300 }, (_, index) => `HISTORY_${String(index).padStart(4, '0')} ${wrapped ? 'x'.repeat(110) : ''}\r\n`).join('')
  await hiddenOutput(history, 7)
  terminal.scrollToLine(mode === 'wide continuation' ? 101 : 113)
  fixture.selection = mode === 'cursor continuation'
    ? { start: { x: 2, y: 101 }, end: { x: 20, y: 101 } }
    : mode === 'wide continuation'
    ? { start: { x: 0, y: 101 }, end: { x: 2, y: 101 } }
    : mode === 'wrapped continuation'
      ? { start: { x: 2, y: 113 }, end: { x: 20, y: 113 } }
      : { start: { x: 1, y: 115 }, end: { x: 14, y: mode === 'hard newline' ? 116 : 115 } }
  if (mode === 'wrapped minimum') fixture.snapshot = { anchor: { x: 76, y: 112 }, active: { x: 2, y: 112 }, minimumEnd: { x: 6, y: 113 }, mode: 'word', selectAll: false }
  if (mode === 'trailing newline') fixture.snapshot = { anchor: { x: 1, y: 115 }, active: { x: 0, y: 116 }, mode: 'normal', selectAll: false }
  if (mode === 'reverse') fixture.snapshot = { anchor: { x: 14, y: 116 }, active: { x: 1, y: 115 }, mode: 'normal', selectAll: false }
  if (mode === 'word minimum') fixture.snapshot = { anchor: { x: 1, y: 115 }, active: { x: 1, y: 116 }, minimumEnd: { x: 14, y: 115 }, mode: 'word', selectAll: false }
  if (mode === 'column') fixture.snapshot = { anchor: { x: 14, y: 116 }, active: { x: 1, y: 115 }, mode: 'column', selectAll: false }
  const frameElement = document.createElement('iframe'); document.body.append(frameElement)
  const child = frameElement.contentDocument!, queued = new Map<number, FrameRequestCallback>(); let frameId = 0
  const schedule = vi.spyOn(child.defaultView!, 'requestAnimationFrame').mockImplementation(callback => { const id = ++frameId; queued.set(id, callback); return id })
  const cancel = vi.spyOn(child.defaultView!, 'cancelAnimationFrame').mockImplementation(id => { queued.delete(id) })
  const flushFrame = async () => { await act(async () => { const callbacks = [...queued.values()]; queued.clear(); for (const callback of callbacks) callback(0) }) }
  try {
    child.body.append(child.adoptNode(rootContainer)); currentDocument = child
    await act(async () => root!.render(tree()))
    fixture.grid = { cols: mode === 'wide continuation' ? 40 : mode === 'wrapped continuation' || mode === 'cursor continuation' || mode === 'wrapped minimum' ? 160 : mode === 'same columns' ? 136 : 157, rows: 54 }
    await flushFrame(); await flushFrame()
    expect({ cols: terminal.cols, rows: terminal.rows }).toEqual(fixture.grid)
    const expected = mode === 'cursor continuation' ? [{ x: 2, y: 101 }, { x: 20, y: 101 }] : mode === 'wide continuation' ? [{ x: 0, y: 102 }, { x: 2, y: 102 }] : mode === 'wrapped continuation' ? [{ x: 82, y: 56 }, { x: 100, y: 56 }] : [{ x: 1, y: 115 }, { x: 14, y: mode === 'hard newline' ? 116 : 115 }]
    expect(terminal.restoreSelection).toHaveBeenLastCalledWith((mode === 'wrapped minimum' ? { anchor: { x: 76, y: 56 }, active: { x: 2, y: 56 }, minimumEnd: { x: 86, y: 56 }, mode: 'word', selectAll: false } : fixture.snapshot) ?? { anchor: expected[0], active: expected[1], mode: 'normal', selectAll: false })
    expect(fixture.terminals).toEqual([terminal]); expect(fixture.attach).toHaveBeenCalledExactlyOnceWith(session.control, 0)
    expect(fixture.detach).not.toHaveBeenCalled(); expect(terminal.dispose).not.toHaveBeenCalled()
  } finally {
    await act(async () => root!.unmount()); root = null
    schedule.mockRestore(); cancel.mockRestore(); frameElement.remove()
  }
})

it.each(['whole tail', 'wide partial tail', 'blank tail'])('restores retained native endpoints after wrapped prefix trimming: %s', async mode => {
 fixture.realViewport=true; fixture.grid={cols:80,rows:61}; let currentDocument=document;
 const tree=()=> <WorkbenchDocumentContext.Provider value={{document:currentDocument,window:null}}><TerminalView session={session} themeId="graphite" interactiveResize={false} visible autoFocus={false} linkOrigin={linkOrigin}/></WorkbenchDocumentContext.Provider>;
 await act(async()=>root!.render(tree()));
 await act(async()=>vi.waitFor(()=>{expect(fixture.terminals[0]?.completed).toContain('before ');expect(fixture.terminals[0]?.cols).toBe(80);expect(fixture.terminals[0]?.rows).toBe(61);expect(rendererPerformance.snapshot().terminals[0]?.liveReady).toBe(true)}));
 const terminal=fixture.terminals[0]!;
 await hiddenOutput('\r\u001b[2K'+'A'.repeat(1200)+'SELECTED'+(mode === 'whole tail' ? 'A'.repeat(392) : mode === 'blank tail' ? 'A'.repeat(342) : 'A'.repeat(376) + '界 ')+'\r\n'+'short\r\n'.repeat(5040),7);
 const y=15;
 fixture.selection={start:{x:0,y},end:mode === 'blank tail' ? {x:70,y:19} : {x:8,y}};
 expect(terminal.buffer.active.getLine(y)?.translateToString(true,0,8)).toBe('SELECTED');
 const frameElement=document.createElement('iframe');document.body.append(frameElement);
 const child=frameElement.contentDocument!,queued=new Map<number,FrameRequestCallback>();let frameId=0;
 const schedule=vi.spyOn(child.defaultView!,'requestAnimationFrame').mockImplementation(callback=>{const id=++frameId;queued.set(id,callback);return id});
 const cancel=vi.spyOn(child.defaultView!,'cancelAnimationFrame').mockImplementation(id=>{queued.delete(id)});
 const flushFrame=async()=>{await act(async()=>{const callbacks=[...queued.values()];queued.clear();for(const callback of callbacks)callback(0)})};
 try{
  child.body.append(child.adoptNode(rootContainer));currentDocument=child;await act(async()=>root!.render(tree()));fixture.grid={cols:40,rows:54};await flushFrame();await flushFrame();
  expect({cols:terminal.cols,rows:terminal.rows}).toEqual(fixture.grid);
  const retainedRow = mode === 'blank tail' ? 4 : 3;
  expect(terminal.buffer.active.getLine(retainedRow)?.translateToString(true,0,8),'selected original cells still retained').toBe('SELECTED');
  const calls=terminal.restoreSelection.mock.calls;expect(calls.length,'retained range must be restored').toBeGreaterThan(0);
  const snapshot=calls.at(-1)![0] as ISelectionSnapshot;
  expect(snapshot).toEqual({anchor:{x:0,y:retainedRow},active:mode === 'blank tail' ? {x:40,y:12} : {x:8,y:retainedRow},mode:'normal',selectAll:false});
  expect(terminal.buffer.active.getLine(snapshot.anchor.y)?.translateToString(true,snapshot.anchor.x,snapshot.anchor.x + 8),'selected retained content').toBe('SELECTED');
  expect(fixture.terminals).toEqual([terminal]);expect(fixture.attach).toHaveBeenCalledExactlyOnceWith(session.control,0);expect(fixture.detach).not.toHaveBeenCalled();expect(terminal.dispose).not.toHaveBeenCalled();
 }finally{await act(async()=>root!.unmount());root=null;schedule.mockRestore();cancel.mockRestore();frameElement.remove()}
});


it.each(['forward', 'reverse', 'column'])('clips only the discarded end of a native partial selection and keeps direction: %s', async direction => {
  const reverse = direction === 'reverse'
  const mode = direction === 'column' ? 'column' : 'normal'
  fixture.realViewport = true
  fixture.grid = { cols: 80, rows: 61 }
  let currentDocument = document
  const tree = () => <WorkbenchDocumentContext.Provider value={{document:currentDocument,window:null}}><TerminalView session={session} themeId="graphite" interactiveResize={false} visible autoFocus={false} linkOrigin={linkOrigin}/></WorkbenchDocumentContext.Provider>
  await act(async () => root!.render(tree()))
  await act(async () => vi.waitFor(() => expect(rendererPerformance.snapshot().terminals[0]?.liveReady).toBe(true)))
  const terminal = fixture.terminals[0]!
  await hiddenOutput('\r\u001b[2K' + Array.from({length: 5100}, (_, index) => `ROW${String(index).padStart(4,'0')}\r\n`).join(''), 7)
  fixture.snapshot = { anchor: reverse ? {x:5,y:10} : {x:direction === 'column' ? 5 : 0,y:0}, active: reverse ? {x:0,y:0} : {x:direction === 'column' ? 10 : 5,y:10}, mode, selectAll:false }
  const frame = document.createElement('iframe'); document.body.append(frame)
  const child = frame.contentDocument!, queued = new Map<number, FrameRequestCallback>(); let nextFrame = 0
  const schedule = vi.spyOn(child.defaultView!, 'requestAnimationFrame').mockImplementation(callback => { queued.set(++nextFrame, callback); return nextFrame })
  const cancel = vi.spyOn(child.defaultView!, 'cancelAnimationFrame').mockImplementation(id => { queued.delete(id) })
  child.body.append(child.adoptNode(rootContainer)); currentDocument = child
  await act(async () => root!.render(tree()))
  fixture.grid = { cols:80, rows:54 }
  for (let i = 0; i < 2; i += 1) await act(async () => { const callbacks = [...queued.values()]; queued.clear(); callbacks.forEach(callback => callback(0)) })
  expect({cols:terminal.cols,rows:terminal.rows}).toEqual(fixture.grid)
  expect(terminal.restoreSelection).toHaveBeenLastCalledWith({anchor:reverse ? {x:5,y:3} : {x:0,y:0},active:reverse ? {x:0,y:0} : {x:direction === 'column' ? 10 : 5,y:3},mode,selectAll:false})
  expect(fixture.terminals).toEqual([terminal]); expect(fixture.detach).not.toHaveBeenCalled()
  await act(async () => root!.unmount()); root = null
  schedule.mockRestore(); cancel.mockRestore(); frame.remove()
})

it.each(['retained rows', 'top trimmed'])('restores native alternate selection from actual synchronous cursor movement: %s',async mode=>{
 fixture.realViewport=true;fixture.grid={cols:80,rows:61};let currentDocument=document;
 const tree=()=> <WorkbenchDocumentContext.Provider value={{document:currentDocument,window:null}}><TerminalView session={session} themeId="graphite" interactiveResize={false} visible autoFocus={false} linkOrigin={linkOrigin}/></WorkbenchDocumentContext.Provider>;
 await act(async()=>root!.render(tree()));await act(async()=>vi.waitFor(()=>{expect(fixture.terminals[0]?.cols).toBe(80);expect(fixture.terminals[0]?.rows).toBe(61);expect(rendererPerformance.snapshot().terminals[0]?.liveReady).toBe(true)}));
 const terminal=fixture.terminals[0]!;
 await hiddenOutput('\u001b[?1049h'+Array.from({length:20},(_,i)=>'ALT_'+String(i).padStart(4,'0')+'\r\n').join('')+(mode === 'top trimmed' ? '\u001b[61;1H' : ''),7);
 expect(terminal.buffer.active.type).toBe('alternate');expect(terminal.buffer.active.getLine(10)?.translateToString(true)).toBe('ALT_0010');expect(terminal.buffer.active.getLine(11)?.translateToString(true)).toBe('ALT_0011');
 fixture.selection={start:{x:1,y:10},end:{x:8,y:11}};
 const frameElement=document.createElement('iframe');document.body.append(frameElement);const child=frameElement.contentDocument!,queued=new Map<number,FrameRequestCallback>();let id=0;
 const schedule=vi.spyOn(child.defaultView!,'requestAnimationFrame').mockImplementation(fn=>{queued.set(++id,fn);return id});const cancel=vi.spyOn(child.defaultView!,'cancelAnimationFrame').mockImplementation(id=>{queued.delete(id)});
 const flush=async()=>act(async()=>{const all=[...queued.values()];queued.clear();for(const fn of all)fn(0)});
 try{
 child.body.append(child.adoptNode(rootContainer));currentDocument=child;await act(async()=>root!.render(tree()));fixture.grid={cols:100,rows:54};await flush();await flush();
 expect({cols:terminal.cols,rows:terminal.rows}).toEqual(fixture.grid);expect(terminal.buffer.active.type).toBe('alternate');
 const first = mode === 'top trimmed' ? 3 : 10;
 expect(terminal.buffer.active.getLine(first)?.translateToString(true)).toBe('ALT_0010');expect(terminal.buffer.active.getLine(first+1)?.translateToString(true)).toBe('ALT_0011');
 expect(terminal.restoreSelection,'retained native alt-buffer range is restored').toHaveBeenLastCalledWith({anchor:{x:1,y:first},active:{x:8,y:first+1},mode:'normal',selectAll:false});
 expect(fixture.terminals).toEqual([terminal]);expect(fixture.attach).toHaveBeenCalledExactlyOnceWith(session.control,0);expect(fixture.detach).not.toHaveBeenCalled();expect(terminal.dispose).not.toHaveBeenCalled();
 }finally{await act(async()=>root!.unmount());root=null;schedule.mockRestore();cancel.mockRestore();frameElement.remove()}
});

it('does not invent a row before a fully evicted wrapped group and keeps healthy input', async () => {
 fixture.realViewport=true; fixture.grid={cols:80,rows:61}; let currentDocument=document;
 const tree=()=> <WorkbenchDocumentContext.Provider value={{document:currentDocument,window:null}}><TerminalView session={session} themeId="graphite" interactiveResize={false} visible autoFocus={false} linkOrigin={linkOrigin}/></WorkbenchDocumentContext.Provider>;
 await act(async()=>root!.render(tree()));
 await act(async()=>vi.waitFor(()=>{expect(fixture.terminals[0]?.completed).toContain('before ');expect(fixture.terminals[0]?.cols).toBe(80);expect(fixture.terminals[0]?.rows).toBe(61);expect(rendererPerformance.snapshot().terminals[0]?.liveReady).toBe(true)}));
 const terminal=fixture.terminals[0]!;
 await hiddenOutput('\r\u001b[2K'+'A'.repeat(160)+'\r\n'+'short\r\n'.repeat(5053),7);
 terminal.scrollToLine(1);
 fixture.snapshot={anchor:{x:79,y:1},active:{x:80,y:1},mode:'normal',selectAll:false};
 expect(terminal.buffer.active.getLine(1)?.translateToString(true)).toBe('A'.repeat(80));
 const frameElement=document.createElement('iframe');document.body.append(frameElement);
 const child=frameElement.contentDocument!,queued=new Map<number,FrameRequestCallback>();let frameId=0;
 const schedule=vi.spyOn(child.defaultView!,'requestAnimationFrame').mockImplementation(callback=>{const id=++frameId;queued.set(id,callback);return id});
 const cancel=vi.spyOn(child.defaultView!,'cancelAnimationFrame').mockImplementation(id=>{queued.delete(id)});
 const flushFrame=async()=>{await act(async()=>{const callbacks=[...queued.values()];queued.clear();for(const callback of callbacks)callback(0)})};
 try{
  child.body.append(child.adoptNode(rootContainer));currentDocument=child;await act(async()=>root!.render(tree()));fixture.grid={cols:40,rows:54};await flushFrame();await flushFrame();
  expect({cols:terminal.cols,rows:terminal.rows}).toEqual(fixture.grid);
  expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe('short');
  expect(terminal.buffer.active.viewportY,'evicted original reading resumes at first retained row').toBe(0);
  const snapshot=terminal.restoreSelection.mock.calls.at(-1)![0] as ISelectionSnapshot;
  expect(snapshot).toEqual({anchor:{x:0,y:0},active:{x:0,y:0},mode:'normal',selectAll:false});
  expect(rendererPerformance.snapshot().terminals[0]).toMatchObject({liveReady:true,acceptsInput:true});
  terminal.input('HEALTHY_AFTER_TRIM',true);
  expect(fixture.write).toHaveBeenCalledWith(session.control,'HEALTHY_AFTER_TRIM','terminal-protocol',expect.anything());
  expect(fixture.terminals).toEqual([terminal]);expect(fixture.attach).toHaveBeenCalledExactlyOnceWith(session.control,0);expect(fixture.detach).not.toHaveBeenCalled();expect(terminal.dispose).not.toHaveBeenCalled();
 }finally{await act(async()=>root!.unmount());root=null;schedule.mockRestore();cancel.mockRestore();frameElement.remove()}
});


it('keeps native alternate physical cells and minimum length through narrowing and return',async()=>{
 fixture.realViewport=true;fixture.grid={cols:80,rows:61};let currentDocument=document;
 const tree=()=> <WorkbenchDocumentContext.Provider value={{document:currentDocument,window:null}}><TerminalView session={session} themeId="graphite" interactiveResize={false} visible autoFocus={false} linkOrigin={linkOrigin}/></WorkbenchDocumentContext.Provider>;
 await act(async()=>root!.render(tree()));await act(async()=>vi.waitFor(()=>{expect(fixture.terminals[0]?.cols).toBe(80);expect(fixture.terminals[0]?.rows).toBe(61);expect(rendererPerformance.snapshot().terminals[0]?.liveReady).toBe(true)}));
 const terminal=fixture.terminals[0]!;
 await hiddenOutput('\u001b[?1049h\r'+Array.from({length:78},(_,index)=>String.fromCharCode(65+index%26)).join(''),7);
 expect(terminal.buffer.active.getLine(0)?.translateToString(true,60,65)).toBe('IJKLM');
 fixture.snapshot={anchor:{x:60,y:0},minimumEnd:{x:65,y:0},mode:'normal',selectAll:false};
 const frameElement=document.createElement('iframe');document.body.append(frameElement);const child=frameElement.contentDocument!,queued=new Map<number,FrameRequestCallback>();let id=0;
 const schedule=vi.spyOn(child.defaultView!,'requestAnimationFrame').mockImplementation(fn=>{queued.set(++id,fn);return id});const cancel=vi.spyOn(child.defaultView!,'cancelAnimationFrame').mockImplementation(id=>{queued.delete(id)});
 const flush=async()=>act(async()=>{const all=[...queued.values()];queued.clear();for(const fn of all)fn(0)});
 try{
 child.body.append(rootContainer);currentDocument=child;await act(async()=>root!.render(tree()));fixture.grid={cols:40,rows:54};await flush();await flush();
 expect({cols:terminal.cols,rows:terminal.rows}).toEqual(fixture.grid);expect(terminal.buffer.active.type).toBe('alternate');
 expect(terminal.buffer.active.getLine(0)?.length).toBe(80);
 const narrowed: ISelectionSnapshot={anchor:{x:60,y:0},minimumEnd:{x:25,y:1},mode:'normal',selectAll:false};
 expect(terminal.restoreSelection.mock.calls.length,'the retained native selection is restored').toBeGreaterThan(0);
 const sent=terminal.restoreSelection.mock.calls.at(-1)![0] as ISelectionSnapshot;
 expect(sent.anchor).toEqual({x:60,y:0}); expect(sent.mode).toBe('normal');
 expect((sent.minimumEnd!.y-sent.anchor.y)*40+sent.minimumEnd!.x-sent.anchor.x).toBe(5);
 // The actual native getter encodes its unchanged five-cell minimum in the
 // narrower grid. That encoding is metadata, not a new physical content row.
 fixture.snapshot=narrowed;
 const mainSchedule=vi.spyOn(document.defaultView!,'requestAnimationFrame').mockImplementation(fn=>{queued.set(++id,fn);return id});
 const mainCancel=vi.spyOn(document.defaultView!,'cancelAnimationFrame').mockImplementation(id=>{queued.delete(id)});
 try{
 document.body.append(rootContainer);currentDocument=document;
 await act(async()=>root!.render(tree()));fixture.grid={cols:80,rows:61};await flush();await flush();
 const returned=terminal.restoreSelection.mock.calls.at(-1)![0] as ISelectionSnapshot;
 expect(returned.anchor).toEqual({x:60,y:0}); expect(returned.mode).toBe('normal');
 expect((returned.minimumEnd!.y-returned.anchor.y)*80+returned.minimumEnd!.x-returned.anchor.x).toBe(5);
 expect(terminal.buffer.active.getLine(0)?.translateToString(true,60,65)).toBe('IJKLM');
 }finally{mainSchedule.mockRestore();mainCancel.mockRestore()}
 expect(fixture.terminals).toEqual([terminal]);expect(fixture.attach).toHaveBeenCalledExactlyOnceWith(session.control,0);expect(fixture.detach).not.toHaveBeenCalled();expect(terminal.dispose).not.toHaveBeenCalled();
 }finally{await act(async()=>root!.unmount());root=null;schedule.mockRestore();cancel.mockRestore();frameElement.remove()}
});


it('keeps the native cursor-group word minimum length through narrowing and return',async()=>{
 fixture.realViewport=true;fixture.grid={cols:80,rows:61};let currentDocument=document;
 const tree=()=> <WorkbenchDocumentContext.Provider value={{document:currentDocument,window:null}}><TerminalView session={session} themeId="graphite" interactiveResize={false} visible autoFocus={false} linkOrigin={linkOrigin}/></WorkbenchDocumentContext.Provider>;
 await act(async()=>root!.render(tree()));await act(async()=>vi.waitFor(()=>{expect(fixture.terminals[0]?.cols).toBe(80);expect(fixture.terminals[0]?.rows).toBe(61);expect(rendererPerformance.snapshot().terminals[0]?.liveReady).toBe(true)}));
 const terminal=fixture.terminals[0]!;
 await hiddenOutput('\r\u001b[2K'+'short original line\r\n'.repeat(100)+'A'.repeat(37)+' WORD5 '+'A'.repeat(36)+'B'.repeat(40),7);
 expect(terminal.buffer.active.getLine(100)?.translateToString(true,38,43)).toBe('WORD5');
 fixture.snapshot={anchor:{x:38,y:100},minimumEnd:{x:43,y:100},mode:'word',selectAll:false};
 const frameElement=document.createElement('iframe');document.body.append(frameElement);const child=frameElement.contentDocument!,queued=new Map<number,FrameRequestCallback>();let id=0;
 const schedule=vi.spyOn(child.defaultView!,'requestAnimationFrame').mockImplementation(fn=>{queued.set(++id,fn);return id});const cancel=vi.spyOn(child.defaultView!,'cancelAnimationFrame').mockImplementation(id=>{queued.delete(id)});
 const flush=async()=>act(async()=>{const all=[...queued.values()];queued.clear();for(const fn of all)fn(0)});
 try{
 child.body.append(rootContainer);currentDocument=child;await act(async()=>root!.render(tree()));fixture.grid={cols:40,rows:54};await flush();await flush();
 expect({cols:terminal.cols,rows:terminal.rows}).toEqual(fixture.grid);expect(terminal.buffer.active.type).toBe('normal');
 expect(terminal.buffer.active.getLine(100)?.translateToString(true,38,40)).toBe('WO');
 expect(terminal.restoreSelection.mock.calls.length,'the retained native selection is restored').toBeGreaterThan(0);
 const sent=terminal.restoreSelection.mock.calls.at(-1)![0] as ISelectionSnapshot;
 expect(sent.anchor).toEqual({x:38,y:100}); expect(sent.mode).toBe('word');
 expect((sent.minimumEnd!.y-sent.anchor.y)*40+sent.minimumEnd!.x-sent.anchor.x).toBe(5);
 const narrowed: ISelectionSnapshot={anchor:{x:38,y:100},minimumEnd:{x:3,y:101},mode:'word',selectAll:false};
 // The actual native getter encodes its unchanged five-cell minimum in the
 // narrower grid. That encoding is metadata, not a new physical content row.
 fixture.snapshot=narrowed;
 const mainSchedule=vi.spyOn(document.defaultView!,'requestAnimationFrame').mockImplementation(fn=>{queued.set(++id,fn);return id});
 const mainCancel=vi.spyOn(document.defaultView!,'cancelAnimationFrame').mockImplementation(id=>{queued.delete(id)});
 try{
 document.body.append(rootContainer);currentDocument=document;
 await act(async()=>root!.render(tree()));fixture.grid={cols:80,rows:61};await flush();await flush();
 const returned=terminal.restoreSelection.mock.calls.at(-1)![0] as ISelectionSnapshot;
 expect(returned.anchor).toEqual({x:38,y:100}); expect(returned.mode).toBe('word');
 expect((returned.minimumEnd!.y-returned.anchor.y)*80+returned.minimumEnd!.x-returned.anchor.x).toBe(5);
 // Native shrinking already discarded the tail; never manufacture WORD5 back.
 expect(terminal.buffer.active.getLine(100)?.translateToString(true,38,43)).toBe('WO');
 }finally{mainSchedule.mockRestore();mainCancel.mockRestore()}
 expect(fixture.terminals).toEqual([terminal]);expect(fixture.attach).toHaveBeenCalledExactlyOnceWith(session.control,0);expect(fixture.detach).not.toHaveBeenCalled();expect(terminal.dispose).not.toHaveBeenCalled();
 }finally{await act(async()=>root!.unmount());root=null;schedule.mockRestore();cancel.mockRestore();frameElement.remove()}
});


it('does not submit discarded cursor-group cells as a restored range or stop healthy input',async()=>{
 fixture.realViewport=true;fixture.grid={cols:80,rows:61};let currentDocument=document;
 const tree=()=> <WorkbenchDocumentContext.Provider value={{document:currentDocument,window:null}}><TerminalView session={session} themeId="graphite" interactiveResize={false} visible autoFocus={false} linkOrigin={linkOrigin}/></WorkbenchDocumentContext.Provider>;
 await act(async()=>root!.render(tree()));await act(async()=>vi.waitFor(()=>{expect(fixture.terminals[0]?.cols).toBe(80);expect(fixture.terminals[0]?.rows).toBe(61);expect(rendererPerformance.snapshot().terminals[0]?.liveReady).toBe(true)}));
 const terminal=fixture.terminals[0]!;
 await hiddenOutput('\r\u001b[2K'+'short original line\r\n'.repeat(100)+'A'.repeat(37)+' WORD5 '+'A'.repeat(36)+'B'.repeat(40),7);
 expect(terminal.buffer.active.getLine(100)?.translateToString(true,60,65)).toBe('AAAAA');
 fixture.snapshot={anchor:{x:60,y:100},active:{x:65,y:100},mode:'normal',selectAll:false};
 const frameElement=document.createElement('iframe');document.body.append(frameElement);const child=frameElement.contentDocument!,queued=new Map<number,FrameRequestCallback>();let id=0;
 const schedule=vi.spyOn(child.defaultView!,'requestAnimationFrame').mockImplementation(fn=>{queued.set(++id,fn);return id});const cancel=vi.spyOn(child.defaultView!,'cancelAnimationFrame').mockImplementation(id=>{queued.delete(id)});
 const flush=async()=>act(async()=>{const all=[...queued.values()];queued.clear();for(const fn of all)fn(0)});
 try{
 child.body.append(rootContainer);currentDocument=child;await act(async()=>root!.render(tree()));terminal.restoreSelection.mockClear();fixture.grid={cols:40,rows:54};await flush();await flush();
 expect({cols:terminal.cols,rows:terminal.rows}).toEqual(fixture.grid);expect(terminal.buffer.active.type).toBe('normal');
 expect(terminal.buffer.active.getLine(100)?.length).toBe(40);
 expect(terminal.buffer.active.getLine(100)?.getCell(60)).toBeUndefined();
 expect(terminal.restoreSelection).not.toHaveBeenCalled();
 terminal.input('HEALTHY_AFTER_CELL_TRIM',true);
 expect(fixture.write).toHaveBeenCalledWith(session.control,'HEALTHY_AFTER_CELL_TRIM','terminal-protocol',expect.anything());
 expect(fixture.terminals).toEqual([terminal]);expect(fixture.attach).toHaveBeenCalledExactlyOnceWith(session.control,0);expect(fixture.detach).not.toHaveBeenCalled();expect(terminal.dispose).not.toHaveBeenCalled();
 }finally{await act(async()=>root!.unmount());root=null;schedule.mockRestore();cancel.mockRestore();frameElement.remove()}
});


it.each(['viewport', 'render-listener', 'subscription'] as const)(
  'releases later terminal owners when an independent %s disposer throws', async failingOwner => {
    const failure = new Error('Original independent cleanup failure'), calls: string[] = []
    const releases: Array<() => void> = []
    const register = rendererPerformance.registerTerminal, acquire = terminalResourceOwners.acquireTerminalResourceOwners
    const reader = vi.spyOn(rendererPerformance, 'registerTerminal').mockImplementation(read => {
      const release = register(read); releases.push(release); return release
    })
    const owners = vi.spyOn(terminalResourceOwners, 'acquireTerminalResourceOwners').mockImplementation(input => {
      const owner = acquire(input); releases.push(() => owner.release()); return owner
    })
    let terminal: FixtureTerminal | undefined
    try {
      await render(false)
      terminal = fixture.terminals[0]!
      const dispose = terminal.dispose.getMockImplementation()!
      const record = (owner: string) => { calls.push(owner); if (owner === failingOwner) throw failure }
      fixture.viewportDispose.mockImplementationOnce(() => record('viewport'))
      fixture.renderDispose.mockImplementationOnce(() => record('render-listener'))
      fixture.unsubscribe.mockImplementationOnce(() => { fixture.receive = null; record('subscription') })
      fixture.detach.mockImplementationOnce(async () => { calls.push('detach') })
      terminal.dispose.mockImplementationOnce(() => { calls.push('xterm'); dispose() })
      let caught: unknown, threw = false
      try { await act(async () => root!.unmount()) } catch (error) { caught = error; threw = true }
      root = null
      const sample = { failingOwner, threw, caughtOriginal: caught === failure, calls: [...calls],
        detachCalls: fixture.detach.mock.calls.length, xtermDisposals: terminal.dispose.mock.calls.length,
        remainingReaders: rendererPerformance.snapshot().terminals.length, owners: terminalResourceOwnerCounts() }
      cleanupSample('independent-owner-failure', sample)
      expect(threw).toBe(true)
      expect(caught).toBe(failure)
      expect(fixture.unsubscribe).toHaveBeenCalledOnce()
      expect(fixture.detach).toHaveBeenCalledExactlyOnceWith('attachment-retained')
      expect(terminal.dispose).toHaveBeenCalledOnce()
      expect(calls).toEqual(['render-listener', 'viewport', 'subscription', 'detach', 'xterm'])
      expect(fixture.receive).toBeNull()
      expect(rendererPerformance.snapshot().terminals).toEqual([])
      expect(terminalResourceOwnerCounts()).toEqual({ terminalViews: 0, terminalAddons: 0, terminalListeners: 0 })
    } finally {
      // Fault baselines must not leave test-owned objects or one-shot failures for the next case.
      if (terminal && terminal.dispose.mock.calls.length === 0) terminal.dispose()
      for (const release of releases) release()
      fixture.receive = null
      fixture.viewportDispose.mockReset(); fixture.renderDispose.mockReset(); fixture.unsubscribe.mockReset()
      reader.mockRestore(); owners.mockRestore()
    }
  }
)


it.each([[true, false], [false, false], [true, true], [false, true]] as const)(
  'passes original live byte storage through the mounted parser with visible=%s overlap=%s', async (visible, overlap) => {
    await render(visible)
    const terminal = fixture.terminals[0]!, writes = vi.spyOn(terminal, 'write')
    const bytes = new TextEncoder().encode('\u001b[31m中文\u001b[0m')
    const fragments = overlap ? [new TextEncoder().encode('before \u001b[31m中文\u001b[0m')]
      : [bytes.subarray(0, 2), bytes.subarray(2, 6), bytes.subarray(6)]
    let cursor = 7
    try {
      for (const dataBytes of fragments) {
        const original = dataBytes.slice(), previous = terminal.completed.length
        const startByte = overlap ? 0 : cursor, endByte = startByte + dataBytes.byteLength
        await act(async () => {
          fixture.receive!({ type: 'core', hostId: 'local', event: { type: 'terminal-output', run: session.control.run,
            dataBytes,
            evidence: { outputByteRange: { startByte, endByte } } } } as RuntimeEvent)
          await vi.waitFor(() => expect(terminal.completed.length).toBe(previous + 1))
        })
        const accepted = writes.mock.calls.at(-1)![0] as Uint8Array
        expect(accepted.buffer, 'The original parser must not receive a copied single-span payload').toBe(dataBytes.buffer)
        expect(accepted.byteOffset).toBe(dataBytes.byteOffset + Math.max(0, cursor - startByte))
        expect(accepted.byteLength).toBe(endByte - cursor)
        if (!overlap) expect(accepted).toBe(dataBytes)
        expect(dataBytes).toEqual(original)
        cursor = endByte
      }
      expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe('before 中文')
      expect(terminal.dispose).not.toHaveBeenCalled()
      expect(fixture.detach).not.toHaveBeenCalled()
      expect(fixture.attach).toHaveBeenCalledExactlyOnceWith(session.control, 0)
    } finally { writes.mockRestore() }
  }
)


it.each(['listener', 'addon', 'both', 'undefined'] as const)(
  'independently releases the exact GPU after a %s context cleanup failure', async fault => {
    await render(true)
    const terminal = fixture.terminals[0]!, gpu = fixture.webgl[0]!
    const first = fault === 'undefined' ? undefined : new Error('Original context listener release failure')
    const second = new Error('Original GPU addon release failure')
    if (fault !== 'addon') gpu.contextLossDisposed.mockImplementationOnce(() => { throw first })
    if (fault !== 'listener') gpu.disposed.mockImplementationOnce(() => { throw second })
    const registry = () => (terminal as unknown as {
      _addonManager: { _addons: Array<{ instance: unknown; isDisposed: boolean }> }
    })._addonManager._addons
    let threw = false, caught: unknown
    try { gpu.loseContext() } catch (error) { threw = true; caught = error }
    const owners = terminalResourceOwnerCounts(), entries = registry().filter(entry => entry.instance === gpu)
    const sample = { fault, threw, caughtOriginal: caught === (fault === 'addon' ? second : first),
      listenerCalls: gpu.contextLossDisposed.mock.calls.length, addonCalls: gpu.disposed.mock.calls.length,
      exactAddonEntries: entries.map(entry => ({ isDisposed: entry.isDisposed })), owners }
    cleanupSample('independent-gpu-failure', sample)
    expect(threw).toBe(true)
    expect(sample.caughtOriginal).toBe(true)
    expect(gpu.contextLossDisposed).toHaveBeenCalledTimes(1)
    expect(gpu.disposed).toHaveBeenCalledTimes(1)
    expect(entries.map(entry => entry.isDisposed)).toEqual(fault === 'listener' ? [] : [true])
    const unreleased = fault === 'listener' ? 0 : 1
    expect(owners.terminalAddons).toBe(2 + unreleased)
    expect(terminalAddonOwnerCounts()).toEqual({ terminalBaseAddons: 2, terminalImageAddons: 1,
      terminalWebglAddons: unreleased, terminalWebglAddonViews: unreleased })
    // This old callback cannot retry a disposed native body or turn unknown release into success.
    expect(() => gpu.loseContext()).not.toThrow()
    expect(gpu.contextLossDisposed).toHaveBeenCalledTimes(1)
    expect(gpu.disposed).toHaveBeenCalledTimes(1)
    expect(terminalResourceOwnerCounts()).toEqual(owners)
    terminal.input('HEALTHY_AFTER_CONTEXT_RELEASE', true)
    expect(fixture.write).toHaveBeenCalledWith(session.control, 'HEALTHY_AFTER_CONTEXT_RELEASE', 'terminal-protocol', expect.anything())
    expect(terminal.dispose).not.toHaveBeenCalled()
    expect(fixture.detach).not.toHaveBeenCalled()
    expect(fixture.attach).toHaveBeenCalledExactlyOnceWith(session.control, 0)
  }
)

it('retires the GPU before xterm after an unmount listener release failure', async () => {
  await render(true)
  const terminal = fixture.terminals[0]!, gpu = fixture.webgl[0]!
  const first = new Error('Original unmount context listener release failure'), calls: string[] = []
  const dispose = terminal.dispose.getMockImplementation()!
  gpu.contextLossDisposed.mockImplementationOnce(() => { throw first })
  gpu.disposed.mockImplementation(() => { calls.push('gpu') })
  terminal.dispose.mockImplementation(() => { calls.push('xterm'); dispose() })
  let threw = false, caught: unknown
  try { await act(async () => root!.unmount()) } catch (error) { threw = true; caught = error }
  finally { root = null }
  cleanupSample('independent-gpu-unmount', { threw, caughtOriginal: caught === first, calls,
    detach: fixture.detach.mock.calls, owners: terminalResourceOwnerCounts() })
  expect(threw).toBe(true)
  expect(caught).toBe(first)
  expect(calls).toEqual(['gpu', 'xterm'])
  expect(gpu.contextLossDisposed).toHaveBeenCalledTimes(1)
  expect(gpu.disposed).toHaveBeenCalledTimes(1)
  expect(terminal.dispose).toHaveBeenCalledTimes(1)
  expect(fixture.detach).toHaveBeenCalledExactlyOnceWith('attachment-retained')
  expect(terminalResourceOwnerCounts()).toEqual({ terminalViews: 0, terminalAddons: 0, terminalListeners: 0 })
})


it('keeps a replacement GPU alive when a retired context listener fires again', async () => {
  await render(true)
  const terminal = fixture.terminals[0]!, retired = fixture.webgl[0]!
  const failure = new Error('Original retired context listener release failure')
  retired.contextLossDisposed.mockImplementationOnce(() => { throw failure })
  expect(() => retired.loseContext()).toThrow(failure)
  expect(retired.disposed).toHaveBeenCalledTimes(1)
  await render(false)
  await render(true)
  const current = fixture.webgl[1]!, owners = terminalResourceOwnerCounts()
  retired.loseContext()
  cleanupSample('retired-gpu-context', { oldAddonCalls: retired.disposed.mock.calls.length,
    currentAddonCalls: current.disposed.mock.calls.length, currentListenerCalls: current.contextLossDisposed.mock.calls.length,
    owners: terminalResourceOwnerCounts() })
  expect(fixture.webgl).toHaveLength(2)
  expect(current.disposed).not.toHaveBeenCalled()
  expect(current.contextLossDisposed).not.toHaveBeenCalled()
  expect(terminalResourceOwnerCounts()).toEqual(owners)
  // The exact current callback is still authoritative and releases its own addon.
  current.loseContext()
  expect(current.disposed).toHaveBeenCalledTimes(1)
  expect(current.contextLossDisposed).toHaveBeenCalledTimes(1)
  expect(terminalResourceOwnerCounts().terminalAddons).toBe(2)
  expect(terminalAddonOwnerCounts().terminalWebglAddons).toBe(0)
  terminal.input('HEALTHY_AFTER_RETIRED_CONTEXT', true)
  expect(fixture.write).toHaveBeenCalledWith(session.control, 'HEALTHY_AFTER_RETIRED_CONTEXT', 'terminal-protocol', expect.anything())
  expect(fixture.terminals).toHaveLength(1)
  expect(terminal.dispose).not.toHaveBeenCalled()
  expect(fixture.detach).not.toHaveBeenCalled()
  expect(fixture.attach).toHaveBeenCalledExactlyOnceWith(session.control, 0)
})

async function readingAboveTail() {
  await render(true)
  const terminal = fixture.terminals[0]!
  await hiddenOutput('row\r\n'.repeat(300), 7)
  terminal.scrollToLine(40)
  expect(terminal.buffer.active.viewportY).toBe(40)
  expect(terminal.buffer.active.baseY).toBeGreaterThan(40)
  return terminal
}

it.each([
  ['an explicit Open terminal handoff reveals the live output', { reveal: 'latest' as const }, true],
  ['ordinary navigation keeps the reading position', {}, false]
] as const)('%s', async (_label, reveal, expectedReveal) => {
  const terminal = await readingAboveTail()
  const focus = vi.spyOn(terminal, 'focus')
  const store = useAppStore.getState()
  store.regionCaretFocus = { regionId: linkOrigin.regionId, nonce: 70, target: 'terminal', ...reveal }
  try {
    await render(true)
    await act(async () => await vi.waitFor(() => expect(focus).toHaveBeenCalled()))
    expect(terminal.buffer.active.viewportY).toBe(expectedReveal ? terminal.buffer.active.baseY : 40)
    expect(fixture.attach).toHaveBeenCalledOnce()
  } finally { store.regionCaretFocus = null }
})

it('Open terminal from the Activity view lands on the live output even after the visibility restore frame', async () => {
  const terminal = await readingAboveTail()
  // The reader leaves for Activity at line 40; the hidden Region remembers that position.
  await render(false)
  const queued = new Map<number, FrameRequestCallback>(); let frameId = 0
  const schedule = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => { const id = ++frameId; queued.set(id, callback); return id })
  const cancel = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => { queued.delete(id) })
  const store = useAppStore.getState()
  store.regionCaretFocus = { regionId: linkOrigin.regionId, nonce: 71, target: 'terminal', reveal: 'latest' }
  try {
    await act(async () => root!.render(<WorkbenchPresentationContext.Provider value={{ active: true, retainedRegionId: null, reference, surface: 'space' }}>
      <TerminalView session={session} themeId="graphite" interactiveResize={false} visible autoFocus={false} linkOrigin={linkOrigin} />
    </WorkbenchPresentationContext.Provider>))
    await act(async () => { const callbacks = [...queued.values()]; queued.clear(); for (const callback of callbacks) callback(0) })
    await act(async () => { const callbacks = [...queued.values()]; queued.clear(); for (const callback of callbacks) callback(0) })
    expect(terminal.buffer.active.viewportY).toBe(terminal.buffer.active.baseY)
    expect(fixture.attach).toHaveBeenCalledOnce()
  } finally { store.regionCaretFocus = null; schedule.mockRestore(); cancel.mockRestore() }
})

it('a retried caret handoff reveals once and then leaves the reader where they scrolled', async () => {
  const terminal = await readingAboveTail()
  const store = useAppStore.getState()
  store.regionCaretFocus = { regionId: linkOrigin.regionId, nonce: 72, target: 'terminal', reveal: 'latest' }
  try {
    await render(true)
    expect(terminal.buffer.active.viewportY).toBe(terminal.buffer.active.baseY)
    // The same pending request is retried (its focus was never confirmed by this fake terminal).
    terminal.scrollToLine(40)
    await render(true)
    await act(async () => { rootContainer.setAttribute('inert', ''); rootContainer.removeAttribute('inert') })
    expect(terminal.buffer.active.viewportY).toBe(40)
  } finally { store.regionCaretFocus = null }
})

type TerminalAgentFixture = Extract<SessionSnapshot, { kind: 'agent' }>
function terminalAgentFixture(): TerminalAgentFixture {
  return { ...session, kind: 'agent', providerId: 'codex', executorId: 'codex', agentSessionUpdatedAt: 1,
    capabilities: { terminal: true, timeline: 'complete-events', permission: 'observe', providerResume: true, replyCorrelation: 'none' },
    control: { kind: 'agent', hostId: 'local', agentSessionId: session.id, run: session.control.run } }
}
function terminalOwnerScene(value: SessionSnapshot) {
  return <WorkbenchPresentationContext.Provider value={{ active: false, retainedRegionId: null, reference, surface: 'space' }}>
    <TerminalView session={value} themeId="graphite" interactiveResize={false} visible={false} autoFocus={false} linkOrigin={linkOrigin} />
  </WorkbenchPresentationContext.Provider>
}
function terminalCoreFacts(base: TerminalAgentFixture, updatedAt: number, continuity?: AgentMuxContinuityOperation): AgentMuxAgentSession {
  return { kind: 'agent', agentSessionId: base.id, providerId: base.providerId, executorId: base.executorId,
    hostId: base.hostId, workspacePath: base.workspacePath, run: base.control.run, retiredRuns: [],
    createdAt: base.createdAt, updatedAt, ...(continuity ? { continuity, continuityOperations: { [continuity.operationId]: continuity } } : {}) }
}
const privateBodyPrefix = 'Original pending body 中文'
const privatePrompt = 'Original pending terminal input'
function terminalCoreProjection(state: SessionProjectionState, base: TerminalAgentFixture, updatedAt: number, continuity?: AgentMuxContinuityOperation) {
  const session = terminalCoreFacts(base, updatedAt, continuity)
  const event = structuredClone(projectDesktopRuntimeEvent({ type: 'agent-session', session }))
  if (continuity) {
    expect(session.continuity?.messageInput?.message.userContent?.startsWith(privateBodyPrefix)).toBe(true)
    expect(session.continuity?.messageInput?.message.userContent?.length).toBeGreaterThan(1_000_000)
    expect(session.continuity?.messageInput?.prompt).toBe(privatePrompt)
    const wire = JSON.stringify(event)
    expect(wire.includes('messageInput') || wire.includes(privateBodyPrefix) || wire.includes(privatePrompt)).toBe(false)
  }
  return projectRuntimeEvent(state, { type: 'core', hostId: base.hostId, event }).state
}
function terminalOwnerAttach(base: SessionSnapshot) {
  // Neither the native port nor the terminal receives the Core-only input.
  fixture.attach.mockResolvedValue({ attachmentId: 'attachment-retained', currentSize: { cols: 80, rows: 24 },
    session: { ...base, latestOutputBytes: 7 }, terminal: { type: 'unavailable', reason: 'source_gap' },
    resizeRevision: 0, gap: null,
    replay: [{ runId: base.control.run.runId, data: 'before ', dataBytes: new TextEncoder().encode('before '), startByte: 0, endByte: 7 }] })
}
async function terminalOwnerSeed() {
  const base = terminalAgentFixture()
  const key = { kind: 'message' as const, agentSessionId: base.id, expectedRun: base.control.run, messageId: 'terminal-original-input' }
  const continuity: AgentMuxContinuityOperation = { operationId: 'terminal-original-operation', agentSessionId: base.id, trigger: 'startup',
    policy: { ...DEFAULT_AGENT_CONTINUITY_POLICY }, previousRun: base.control.run, admittedAt: 1, observedAt: 2,
    rechecks: 0, kind: 'pending', reason: 'operation-unconfirmed', evidence: { kind: 'run-running', observedAt: 2 },
    messageInput: { ref: { key, waitGeneration: 1 }, key, admissionIntent: { kind: 'session-conversation', expectedRun: base.control.run },
      prompt: privatePrompt, message: { userContent: privateBodyPrefix.repeat(50_000), authorHuman: true },
      lifecycleOperationId: 'terminal-original-lifecycle' } }
  const state = terminalCoreProjection({ sessions: [base], timelines: {}, pendingAgentLaunches: {}, tabs: {}, layouts: {}, viewModes: {} }, base, 2, continuity)
  const current = state.sessions[0]!
  if (current.kind !== 'agent' || !current.continuity) throw Error('The Desktop projection must carry the current recovery summary')
  expect(current.continuity).toMatchObject({ operationId: continuity.operationId, previousRun: base.control.run, evidence: continuity.evidence })
  expect(current.continuityOperations?.[continuity.operationId]).toBe(current.continuity)
  terminalOwnerAttach(base)
  await act(async () => root!.render(terminalOwnerScene(current)))
  await act(async () => { await vi.waitFor(() => expect(fixture.terminals[0]?.completed).toContain('before ')) })
  return { state, base, weak: new WeakRef(current.continuity) }
}
async function collectTerminalOwner() {
  for (let index = 0; index < 30; index++) { globalThis.gc!(); await new Promise(done => setTimeout(done, 15)) }
}
function terminalOwnerFact(value: unknown) {
  if (process.env.TERMINAL_OWNER_FACTS) appendFileSync(process.env.TERMINAL_OWNER_FACTS, JSON.stringify(value) + '\n')
}

it('[terminal-owner-retention] excludes private input and releases the retired recovery summary while preserving terminal reading, queued bytes and input', async () => {
  expect(globalThis.gc).toBeTypeOf('function')
  const trace = Error.stackTraceLimit
  Error.stackTraceLimit = 0
  let restoreWrite: (() => void) | undefined
  try {
    let { state, base, weak } = await terminalOwnerSeed()
    const terminal = fixture.terminals[0]!, node = rootContainer.querySelector('.terminal-view')
    await collectTerminalOwner()
    const currentSummaryHeld = state.sessions[0]!.kind === 'agent' && state.sessions[0]!.continuity?.operationId === 'terminal-original-operation' &&
      weak.deref() === state.sessions[0]!.continuity
    expect(currentSummaryHeld, 'The active Desktop projection must still own the recovery summary').toBe(true)
    const history = Array.from({ length: 70 }, (_, index) => 'history-' + index + '\r\n').join('')
    await hiddenOutput(history, 7)
    terminal.scrollToLine(10)
    const readingLine = terminal.buffer.active.getLine(10)?.translateToString(true), readingViewport = terminal.buffer.active.viewportY
    expect(readingLine).toContain('history-')
    expect(readingViewport).toBe(10)
    const first = 'queued-A', second = 'queued-B', nextByte = 7 + history.length
    let resume: (() => void) | undefined
    const nativeWrite = terminal.write.bind(terminal), write = vi.spyOn(terminal, 'write').mockImplementation((data, callback) => {
      const text = typeof data === 'string' ? data : new TextDecoder().decode(data)
      nativeWrite(data, () => { if (text === first) resume = callback; else callback?.() })
    })
    restoreWrite = () => write.mockRestore()
    await act(async () => {
      fixture.receive!({ type: 'core', hostId: base.hostId, event: { type: 'terminal-output', run: base.control.run,
        dataBytes: new TextEncoder().encode(first), evidence: { source: 'run-process', observedAt: 3, outputByteRange: { startByte: nextByte, endByte: nextByte + first.length } } } })
      await vi.waitFor(() => expect(resume).toBeTypeOf('function'))
      fixture.receive!({ type: 'core', hostId: base.hostId, event: { type: 'terminal-output', run: base.control.run,
        dataBytes: new TextEncoder().encode(second), evidence: { source: 'run-process', observedAt: 4, outputByteRange: { startByte: nextByte + first.length, endByte: nextByte + first.length + second.length } } } })
    })
    expect(rendererPerformance.snapshot().terminals[0]!.queuedBytes, 'Real second output remains queued behind the outstanding parser acknowledgement').toBeGreaterThan(0)
    // Advance accepted Core facts and React alternate props; the current projection
    // now omits the completed operation. No terminal effect/Run is retired.
    for (let index = 0; index < 5; index++) {
      state = terminalCoreProjection(state, base, 3 + index)
      await act(async () => root!.render(terminalOwnerScene(state.sessions[0]!)))
    }
    expect(state.sessions[0]!.kind).toBe('agent')
    expect(state.sessions[0]).not.toHaveProperty('continuity')
    expect(state.sessions[0]).not.toHaveProperty('continuityOperations')
    await collectTerminalOwner()
    const retiredSummaryHeld = weak.deref() !== undefined
    await act(async () => { resume!(); resume = undefined; await vi.waitFor(() => expect(terminal.completed).toContain(second)) })
    expect(terminal.completed.indexOf(second)).toBeGreaterThan(terminal.completed.indexOf(first))
    expect(rendererPerformance.snapshot().terminals[0]).toMatchObject({ runId: base.control.run.runId, liveReady: true,
      acceptsInput: true, visible: false, queuedBytes: 0, queuedItems: 0 })
    expect(terminal.buffer.active.viewportY).toBe(readingViewport)
    expect(terminal.buffer.active.getLine(10)?.translateToString(true)).toBe(readingLine)
    terminal.userInput('HEALTHY_ORIGINAL_AGENT_INPUT')
    expect(fixture.write).toHaveBeenLastCalledWith(base.control, 'HEALTHY_ORIGINAL_AGENT_INPUT', 'user', expect.anything())
    expect(rootContainer.querySelector('.terminal-view')).toBe(node)
    expect(fixture.terminals).toEqual([terminal])
    expect(fixture.attach).toHaveBeenCalledExactlyOnceWith(base.control, 0)
    expect(fixture.detach).not.toHaveBeenCalled()
    expect(terminal.dispose).not.toHaveBeenCalled()
    expect(fixture.webgl).toHaveLength(0)
    terminalOwnerFact({ case: 'recovery-summary-clear-during-real-queued-output', privateInputExcluded: true, currentSummaryHeld, retiredSummaryHeld,
      sameTerminalDOMRun: true, queuedOutputOrdered: true, readingPreserved: true, inputTarget: base.control,
      sourceClock: state.sessions[0]!.kind === 'agent' ? state.sessions[0]!.agentSessionUpdatedAt : null,
      attachCalls: fixture.attach.mock.calls.length, owners: terminalResourceOwnerCounts(),
      isolation: 'Private Node GC, Main event projection and Desktop recovery summary, actual TerminalView lifecycle, headless parser and controlled native ports. No user App or RSS claim.' })
    expect(retiredSummaryHeld, 'The mounted terminal must release the retired recovery summary after authoritative same-Run clearing').toBe(false)
  } finally { restoreWrite?.(); Error.stackTraceLimit = trace }
})

function terminalOwnerService(revision: number, pressured = false): AgentMuxNativeService {
  return { revision, owner: { type: 'serving' }, output: pressured ? { type: 'backpressured' } : { type: 'serving' },
    input: { phase: { type: 'open' }, unsettledCommands: 0, unsettledRequestBytes: 0, writeBlocked: false,
      completedInputBytes: 5, currentSize: { cols: 80, rows: 24 }, activeConfirmedBytes: 0 }, terminalFault: null }
}
it('[terminal-owner-retention] propagates fresh Native, capability, output, Hook and recovery facts and their authoritative optional clearings', async () => {
  const base = terminalAgentFixture()
  terminalOwnerAttach(base)
  const show = async (value: TerminalAgentFixture) => { await act(async () => root!.render(terminalOwnerScene(value))) }
  await show(base)
  await act(async () => { await vi.waitFor(() => expect(fixture.terminals[0]?.completed).toContain('before ')) })
  const terminal = fixture.terminals[0]!, node = rootContainer.querySelector('.terminal-view')
  await show({ ...base, nativeService: terminalOwnerService(10, true) })
  expect(rootContainer.textContent).toContain('Serving output under resource pressure')
  await show({ ...base, nativeService: terminalOwnerService(11) })
  expect(rootContainer.textContent).not.toContain('Serving output under resource pressure')
  await show({ ...base, nativeService: null })
  expect(rootContainer.textContent).not.toContain('Serving output under resource pressure')
  await show({ ...base, terminalCapability: { state: 'unknown', mode: 'degraded', reason: 'handshake-unconfirmed',
    diagnostic: { code: 'original-capability-code', message: 'Original capability observation' }, run: base.control.run, observedAt: 12 } })
  expect(rootContainer.textContent).toContain('original-capability-code')
  await show(base)
  expect(rootContainer.textContent).not.toContain('original-capability-code')
  await show({ ...base, terminalOutputChannel: { state: 'severed', mode: 'degraded', reason: 'reattach-failed', run: base.control.run, observedAt: 13 } })
  expect(rootContainer.textContent).toContain('Reattaching this window’s output')
  await show(base)
  expect(rootContainer.textContent).not.toContain('Reattaching this window’s output')
  await show({ ...base, hookIngressObservation: { run: base.control.run, phase: 'binding', code: 'original-hook-code', message: 'Original Hook observation', observedAt: 14 },
    hookDeliveryObservation: { run: base.control.run, since: 14, accepted: 'unknown', code: 'original-delivery-code', reason: 'Original loss observation' } })
  expect(rootContainer.textContent).toContain('original-hook-code')
  expect(rootContainer.textContent).toContain('original-delivery-code')
  await show(base)
  expect(rootContainer.textContent).not.toContain('original-hook-code')
  expect(rootContainer.textContent).not.toContain('original-delivery-code')
  await show({ ...base, processState: 'interrupted', interruptionReason: 'daemon_restart',
    status: { state: 'disconnected', source: 'run-process', observedAt: 15 } })
  expect(rootContainer.textContent).not.toContain('Reconnecting to this Agent')
  await show({ ...base, processState: 'interrupted', interruptionReason: 'daemon_restart', runUnobserved: true,
    status: { state: 'disconnected', source: 'run-process', observedAt: 16 } })
  expect(rootContainer.textContent).toContain('Reconnecting to this Agent')
  await show(base)
  expect(rootContainer.textContent).not.toContain('Reconnecting to this Agent')
  terminal.userInput('HEALTHY_AFTER_CURRENT_FACTS')
  expect(fixture.write).toHaveBeenLastCalledWith(base.control, 'HEALTHY_AFTER_CURRENT_FACTS', 'user', expect.anything())
  expect(fixture.terminals).toEqual([terminal]); expect(rootContainer.querySelector('.terminal-view')).toBe(node)
  expect(fixture.attach).toHaveBeenCalledExactlyOnceWith(base.control, 0); expect(fixture.detach).not.toHaveBeenCalled()
  terminalOwnerFact({ case: 'fresh-facts-and-optional-clearings', nativeServiceRevision: 11, capability: true, output: true,
    hookIngress: true, hookDelivery: true, runtimeRestartAndUnknown: true, sameTerminalDOMRun: true, healthyInput: true })
})
