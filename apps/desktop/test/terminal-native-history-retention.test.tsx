import { fixtureEpoch as _tailFixtureEpoch } from "../../../test/fixture-values.mjs"
const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
// @vitest-environment happy-dom
import { conversationPagePortFixture } from './helpers/conversation-page-port-fixture'
import { waitForAgentCardReading } from './helpers/agent-card-conversation-fixture'
import { agentHistoryMenuEntry, openAgentHistory } from './helpers/agent-history-menu'
import { act, type ReactNode } from 'react'
import { type Root } from 'react-dom/client'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'
import type { Terminal as BrowserTerminal } from '@xterm/xterm'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import type { RuntimeEvent, SessionSnapshot, SessionAttachResult } from '../src/shared/contracts'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { SessionPane } from '../src/renderer/src/components/SessionPane'
import { TerminalView } from '../src/renderer/src/components/TerminalView'
import { createWorkspaceLayout } from '@agentmux/layout'
import { createWorkbenchTab, addWorkbenchRegion } from '../src/renderer/src/lib/workbench-tabs'
import { readTerminalViewObservation } from '../src/renderer/src/lib/terminal-view-observation'
import { runServiceProjection } from '../src/renderer/src/lib/run-service-projection'
import { rendererPerformance } from '../src/renderer/src/lib/renderer-performance'

type FixtureTerminal = BrowserTerminal & {
  refresh: ReturnType<typeof vi.fn>
  dispose: ReturnType<typeof vi.fn>
  written: string[]
}
type FixtureWebgl = {
  disposed: ReturnType<typeof vi.fn>
  loseContext(): void
  contextLossDisposed: ReturnType<typeof vi.fn>
}
const fixture = vi.hoisted(() => ({
  terminals: [] as FixtureTerminal[],
  webgl: [] as FixtureWebgl[],
  receive: null as ((event: RuntimeEvent) => void) | null,
  attach: vi.fn(), replay: vi.fn(), historyPage: vi.fn(), write: vi.fn(), resize: vi.fn(), redraw: vi.fn(), focus: vi.fn(),
  detach: vi.fn(),
  unsubscribe: vi.fn(),
  blockFirstWrite: false,
  nativeFocusAllowed: true,
  releaseWrite: null as (() => void) | null,
  menuHistoryBoundary: null as string | null,
  observeHistoryBoundary: null as (() => () => void) | null,
  reveal: null as (() => void) | null,
}))

vi.mock('@xterm/xterm', async () => {
  const { Terminal } = await vi.importActual<typeof import('@xterm/xterm')>('@xterm/xterm')
  return { Terminal: class extends Terminal {
    element: HTMLElement | undefined = undefined
    refresh = vi.fn()
    written: string[] = []
    constructor(options: ConstructorParameters<typeof Terminal>[0]) {
      super(options)
      this.dispose = vi.fn(() => super.dispose())
      fixture.terminals.push(this as unknown as FixtureTerminal)
    }
    write(data: string | Uint8Array, callback?: () => void) {
      this.written.push(typeof data === 'string' ? data : new TextDecoder().decode(data))
      super.write(data, () => {
        if (fixture.blockFirstWrite) {
          fixture.blockFirstWrite = false
          fixture.releaseWrite = () => callback?.()
        } else callback?.()
      })
    }
    open(root: HTMLElement) {
      this.element = document.createElement('div')
      this.element.append(document.createElement('textarea'))
      root.append(this.element)
    }
    focus() {
      fixture.focus(this)
      if (fixture.nativeFocusAllowed) this.element?.querySelector('textarea')?.focus()
    }
    onRender = () => ({ dispose() {} })
    onSelectionChange = () => ({ dispose() {} })
    getSelection() { return '' }
    hasSelection() { return false }
    registerLinkProvider() { return { dispose() {} } }
    attachCustomKeyEventHandler() {}
  } }
})
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class {
  activate() {}
  dispose() {}
  fit() {}
  proposeDimensions() { return { cols: 80, rows: 24 } }
} }))
vi.mock('@xterm/addon-search', () => ({ SearchAddon: class {
  activate() {}
  dispose() {}
  onDidChangeResults() { return { dispose() {} } }
} }))
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class {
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
} }))
vi.mock('../src/renderer/src/components/AgentSessionComposer', () => ({AgentSessionComposer:()=> <textarea aria-label="Original Agent composer"/>}))
vi.mock('../src/renderer/src/components/SessionResultReview', () => ({SessionResultReview:()=>null}))
vi.mock('../src/renderer/src/lib/terminal-viewport-sync', () => ({
  TerminalViewportSynchronizer: class {
    beginReplay() {}
    endReplay() {}
    acceptOwnerSize() {}
    setInteractiveResize() {}
    setVisible() {}
    observeViewport() {}
    async startLiveSynchronization() {}
    async requestContentRedraw() { return await fixture.redraw() }
    dispose() {}
  }
}))
vi.mock('../src/renderer/src/components/TerminalContextMenu', () => ({
  TerminalContextMenu: ({ children, historyBoundary, observeHistoryBoundary }: {
    children: ReactNode; historyBoundary: string | null; observeHistoryBoundary(): () => void
  }) => {
    fixture.menuHistoryBoundary = historyBoundary
    fixture.observeHistoryBoundary = observeHistoryBoundary
    return children
  }
}))

const source = { providerId: 'codex', nativeSessionId: 'native-main' } as const
const session: Extract<SessionSnapshot, { kind: 'agent' }> = {
  id:'agent-history-retained',hostId:'local',workspacePath:_hygiene_fixturePath("synthetic"),label:'Retained',createdAt:_tailFixtureEpoch(0, 0, 1),updatedAt:_tailFixtureEpoch(0, 0, 1),agentSessionUpdatedAt:_tailFixtureEpoch(0, 0, 1),
  processState:'running',status:{state:'running',source:'run-process',observedAt:_tailFixtureEpoch(0, 0, 1)},latestOutputBytes:0,
  kind:'agent',providerId:'codex',executorId:'codex',
  capabilities:{terminal:true,timeline:'complete-events',permission:'observe',providerResume:true,replyCorrelation:'none'},
  control:{kind:'agent',hostId:'local',agentSessionId:'agent-history-retained',run:{runId:'run-history-retained'}}
}
let root:Root
let container:HTMLDivElement
const initialState = useAppStore.getState()
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  vi.clearAllMocks();fixture.terminals.length=0;fixture.webgl.length=0;fixture.receive=null
  fixture.menuHistoryBoundary = null; fixture.observeHistoryBoundary = null
  fixture.blockFirstWrite=false;fixture.releaseWrite=null;fixture.nativeFocusAllowed=true
  useAppStore.setState({ ...initialState, config: await api.config.get(), sessions: [session], mainSurface: 'board',
    layouts: {}, tabs: {}, retainedSpatialFocus: null, regionCaretFocus: null }, true)
  vi.spyOn(useAppStore.getState(), 'clearRegionCaretFocus')
  vi.spyOn(api.sessions, 'attach').mockImplementation(fixture.attach)
  vi.spyOn(api.sessions, 'replay').mockImplementation(fixture.replay)
  vi.spyOn(api.sessions, 'historyPage').mockImplementation(fixture.historyPage)
  vi.spyOn(api.sessions, 'write').mockImplementation(fixture.write)
  vi.spyOn(api.sessions, 'resize').mockImplementation(fixture.resize)
  vi.spyOn(api.sessions, 'detach').mockImplementation(fixture.detach)
  vi.spyOn(api.sessions, 'onEvent').mockImplementation((receive, control) => {
    if (control?.kind === 'agent' && control.run.runId === session.control.run.runId) fixture.receive = receive
    return fixture.unsubscribe
  })
  vi.spyOn(api.ui, 'requestStorageFlush').mockResolvedValue(undefined)
  fixture.attach.mockResolvedValue({session: { ...session, latestOutputBytes: 1 }, attachmentId:'retained-attachment',currentSize:{cols:80,rows:24},gap:null,
    terminal: { type: 'unknown', reason: 'origin_unknown' }, resizeRevision: 0,
    replay:[{type: 'data', runId: session.control.run.runId, startByte:0,endByte:1,dataBytes:new Uint8Array([0xe4])}]} satisfies SessionAttachResult)
  fixture.historyPage.mockResolvedValue({agentSessionId:session.id, source,
    items:[{id:'history-entry',kind:'assistant-message',contentParts:[{kind:'text',text:'Short recap'}]}],nextCursor:null})
  fixture.detach.mockResolvedValue(undefined);fixture.write.mockResolvedValue(undefined)
  fixture.redraw.mockResolvedValue(true)
  container=document.createElement('div');document.body.append(container);root=createRoot(container)
})
afterEach(async()=>{await act(async()=>root.unmount());document.body.replaceChildren();useAppStore.setState(initialState, true);vi.restoreAllMocks();vi.unstubAllGlobals()})
async function historyReader() {
  const reader = await conversationPagePortFixture(session.control, source, async agentSessionId => ({
    agentSessionId, source, nextCursor: null,
    items: [{ id: 'history-entry', kind: 'assistant-message', contentParts: [{ kind: 'text', text: 'Persisted conversation entry' }] }]
  }))
  onTestFinished(reader.close)
  return reader
}
async function expectOriginalConversation(reader: Awaited<ReturnType<typeof historyReader>>) {
  await waitForAgentCardReading(() => expect(container.querySelector('.activity-feed [data-native-record-id="history-entry"]')?.textContent)
    .toContain('Persisted conversation entry'))
  expect(reader.nativeRead).toHaveBeenCalledOnce()
  expect(reader.nativeRead.mock.calls[0]?.[0]).toBe(session.control.agentSessionId)
  for (const control of reader.controls) expect(control).not.toHaveBeenCalled()
}
async function returnToTerminal() {
  const button = container.querySelector<HTMLButtonElement>('[aria-label="Return to Terminal"]')
  expect(button).not.toBeNull()
  await act(async () => button!.click())
  expect(container.querySelector('[aria-label="Return to Terminal"]')).toBeNull()
  expect(container.querySelector('.activity-feed [data-native-record-id="history-entry"]')?.closest('[hidden][inert]')).toBeInstanceOf(HTMLElement)
  expect(fixture.terminals[0]!.element!.closest('[hidden], [inert]')).toBeNull()
}
async function terminalReady() {
  await act(async () => await vi.waitFor(() => expect(readTerminalViewObservation({
    regionId: 'region', sessionId: session.id, runId: session.control.run.runId
  })).toMatchObject({ liveReady: true })))
}
function historyEntries() {
  return Array.from(document.querySelectorAll<HTMLElement>('.agent-region-menu [role="menuitem"]')).filter(item => item.textContent?.trim() === 'Conversation history')
}

it.for([1, 17])('keeps %i hidden terminals live without recomputing unchanged service notices on parent updates', async (count, { task }) => {
  const peers = Array.from({ length: count - 1 }, (_, i) => {
    const id = 'peer-' + i
    return { ...session, id, control: { ...session.control, agentSessionId: id, run: { runId: id } } }
  })
  const sessions = [session, ...peers]
  useAppStore.setState({ sessions })
  fixture.attach.mockImplementation(async (control: typeof session.control) => ({
    session: sessions.find(item => item.id === control.agentSessionId)!, attachmentId: control.run.runId,
    currentSize: { cols: 80, rows: 24 }, gap: null, terminal: { type: 'unknown', reason: 'origin_unknown' },
    resizeRevision: 0, replay: []
  } satisfies SessionAttachResult))
  const read = vi.spyOn(runServiceProjection, 'evidence')
  const scene = (visible = false, readOnly = false) => act(async () => root.render(sessions.map(item =>
    <SessionPane key={item.id} sessionId={item.id} surfaceKind="agent" visible={visible && item === session}
      interactiveResize={false} readOnly={readOnly && item === session}
      linkOrigin={{ workspaceId: 'workspace', tabGroupId: 'group', tabId: item.id, regionId: item === session ? 'region' : item.id, sessionId: item.id }} />
  )))
  const observe = () => readTerminalViewObservation({ regionId: 'region', sessionId: session.id, runId: session.control.run.runId })
  await scene()
  await terminalReady()
  const hiddenViews = rendererPerformance.snapshot().terminals.filter(view => !view.visible && view.liveReady).length
  expect(hiddenViews).toBe(count)
  expect(new Set(read.mock.calls.map(([item]) => item.id))).toEqual(new Set(sessions.map(item => item.id)))
  const original = fixture.terminals[0]!
  expect(observe()).toMatchObject({ visible: false, acceptsInput: true })
  read.mockClear()
  await scene()
  await scene()
  const serviceReads = read.mock.calls.length
  expect(serviceReads).toBe(0)

  const dataBytes = new TextEncoder().encode('live\x1b[5n')
  await act(async () => {
    fixture.receive!({ type: 'core', hostId: session.hostId, event: { type: 'terminal-output', run: session.control.run,
      dataBytes, evidence: { source: 'terminal-output', observedAt: session.updatedAt, run: session.control.run,
        outputByteRange: { startByte: 0, endByte: dataBytes.length } } } })
    await vi.waitFor(() => expect(fixture.write).toHaveBeenCalledExactlyOnceWith(session.control, '\x1b[0n', 'terminal-protocol', expect.anything()))
  })
  read.mockClear()
  await scene(false, true)
  const relatedServiceReads = read.mock.calls.length
  expect(relatedServiceReads).toBeGreaterThan(0)
  expect(observe()).toMatchObject({ visible: false, acceptsInput: false })
  await act(async () => original.input('blocked', true))
  expect(fixture.write).toHaveBeenCalledOnce()
  await scene(true)
  expect(observe()).toMatchObject({ visible: true, acceptsInput: true })
  await act(async () => original.input('healthy', true))
  expect(fixture.write).toHaveBeenLastCalledWith(session.control, 'healthy', 'user', expect.anything())
  expect(new Set(read.mock.calls.map(([item]) => item.id))).toEqual(new Set([session.id]))
  expect(original.buffer.active.getLine(0)?.translateToString(true)).toBe('live')
  expect(fixture.attach).toHaveBeenCalledTimes(count)
  expect(fixture.detach).not.toHaveBeenCalled()
  expect(original.dispose).not.toHaveBeenCalled()
  Object.assign(task.meta, { benchmark: { [`hidden-${count}`]: { hiddenViews, serviceReads, relatedServiceReads } } })
})

it.each(['normal', 'alternate', 'Runtime gap', 'retained read failure', 'line boundary'] as const)(
  'keeps one real Session-owned history entry through the %s terminal state', async (state) => {
    const reader = await historyReader()
    const output = state === 'alternate' ? '\x1b[?1049hPrivate full-screen fixture'
      : state === 'line boundary' ? 'line\r\n'.repeat(5_030) : 'Private terminal fixture'
    const dataBytes = new TextEncoder().encode(output)
    const startByte = state === 'Runtime gap' ? 17 : 0
    fixture.attach.mockResolvedValue({ session: { ...session, latestOutputBytes: startByte + dataBytes.length }, attachmentId: 'retained-attachment', currentSize: { cols: 80, rows: 24 },
      terminal: { type: 'unknown', reason: 'origin_unknown' }, resizeRevision: 0,
      gap: state === 'Runtime gap' ? { requestedAfterByte: 0, firstAvailableByte: startByte } : null,
      replay: [{ type: 'data', runId: session.control.run.runId, startByte, endByte: startByte + dataBytes.length, dataBytes }] } satisfies SessionAttachResult)
    await act(async () => root.render(<SessionPane sessionId={session.id} surfaceKind="agent" interactiveResize={false} visible
      linkOrigin={{ workspaceId: 'workspace', tabGroupId: 'group', tabId: 'tab', regionId: 'region' }} />))
    await terminalReady()
    expect(fixture.terminals).toHaveLength(1)
    const terminal = fixture.terminals[0]!
    await agentHistoryMenuEntry()
    expect(historyEntries()).toHaveLength(1)
    expect(historyEntries()[0]?.closest('.agent-region-menu')).not.toBeNull()
    if (state === 'retained read failure') {
      fixture.replay.mockResolvedValue({ run: session.control.run, replay: [], gap: null })
      const later = new TextEncoder().encode('Later live output')
      const startByte = dataBytes.length + 10, endByte = startByte + later.length
      await act(async () => fixture.receive!({ type: 'core', hostId: 'local', event: { type: 'terminal-output', run: session.control.run,
        dataBytes: later, evidence: { source: 'terminal-output', observedAt: _tailFixtureEpoch(0, 0, 2), run: session.control.run,
          outputByteRange: { startByte, endByte } } } }))
      await act(async () => await vi.waitFor(() => expect(fixture.replay).toHaveBeenCalledExactlyOnceWith('retained-attachment', dataBytes.length, startByte)))
      await act(async () => await vi.waitFor(() => expect(document.querySelector('.terminal-service-window')?.textContent).toContain('Couldn’t read earlier output')))
      expect(document.querySelector('.terminal-service-window')?.textContent).toContain('Live input remains available')
      const retry = [...document.querySelectorAll<HTMLButtonElement>('.terminal-service-window button')]
        .find(button => button.textContent?.trim() === 'Retry reading history')
      expect(retry?.disabled).toBe(false)
    } else if (state === 'alternate') {
      expect(terminal.buffer.active.type).toBe('alternate')
      expect(document.querySelector('.terminal-replay-gap--compact')).toBeNull()
      await act(async () => { fixture.observeHistoryBoundary!() })
      expect(fixture.menuHistoryBoundary).toContain('The full-screen buffer has no terminal scrollback')
    } else if (state === 'line boundary') {
      expect(terminal.buffer.active.length).toBe(terminal.rows + terminal.options.scrollback!)
      expect(document.querySelector('.terminal-replay-gap--compact')).toBeNull()
      await act(async () => { fixture.observeHistoryBoundary!() })
      expect(fixture.menuHistoryBoundary).toBe('This terminal view retains up to 5000 normal-buffer history lines. Earlier Runtime bytes may still be retained.')
    } else if (state === 'Runtime gap') {
      expect(document.querySelector('.terminal-service-window')?.textContent).toContain('Earlier scrollback is unavailable')
      const redraw = document.querySelector<HTMLButtonElement>('[aria-label="Redraw current terminal screen"]')
      expect(redraw).not.toBeNull()
      const before = fixture.redraw.mock.calls.length
      await act(async () => redraw!.click())
      expect(fixture.redraw).toHaveBeenCalledTimes(before + 1)
      expect(document.querySelector('.terminal-service-window')?.textContent).toContain('missing history')
    } else {
      expect(document.querySelector('.terminal-replay-gap')).toBeNull()
    }
    await agentHistoryMenuEntry()
    expect(historyEntries()).toHaveLength(1)
    expect(historyEntries()[0]?.closest('.agent-region-menu')).not.toBeNull()
    expect(fixture.historyPage).toHaveBeenCalledExactlyOnceWith({ hostId: session.hostId, agentSessionId: session.id }, { limit: 6 })
    expect(reader.nativeRead).not.toHaveBeenCalled()
    fixture.write.mockClear(); fixture.resize.mockClear(); fixture.detach.mockClear()
    await act(async () => historyEntries()[0]!.click())
    expect(historyEntries()).toEqual([])
    await expectOriginalConversation(reader)
    expect(fixture.terminals).toEqual([terminal])
    expect(terminal.dispose).not.toHaveBeenCalled()
    expect(fixture.write).not.toHaveBeenCalled(); expect(fixture.resize).not.toHaveBeenCalled(); expect(fixture.detach).not.toHaveBeenCalled()
    await returnToTerminal()
    await agentHistoryMenuEntry()
    expect(historyEntries()).toHaveLength(1)
    expect(document.querySelector('[aria-label="Conversation history"]')).toBeNull()
    expect(fixture.terminals).toEqual([terminal])
    expect(terminal.dispose).not.toHaveBeenCalled()
    expect(fixture.attach).toHaveBeenCalledOnce()
  }
)

it('history open/live output/return keeps the actual xterm parser, Session and healthy input',async()=>{
  const reader = await historyReader()
  await act(async()=>root.render(<SessionPane sessionId={session.id} surfaceKind="agent" interactiveResize={false} visible linkOrigin={{workspaceId:'workspace',tabGroupId:'group',tabId:'tab',regionId:'region'}}/>))
  await terminalReady()
  expect(fixture.terminals).toHaveLength(1)
  const terminal=fixture.terminals[0]!
  fixture.resize.mockClear();fixture.write.mockClear();fixture.detach.mockClear()
  expect(reader.nativeRead).not.toHaveBeenCalled()
  await openAgentHistory()
  await expectOriginalConversation(reader)
  expect(fixture.write).not.toHaveBeenCalled();expect(fixture.resize).not.toHaveBeenCalled();expect(fixture.detach).not.toHaveBeenCalled()
  const suffix=new Uint8Array([0xb8,0xad,...new TextEncoder().encode('\x1b[31mR\x1b[0m')])
  const endByte=1+suffix.byteLength
  await act(async()=>fixture.receive!({type:'core',hostId:'local',event:{type:'terminal-output',run:session.control.run,
    dataBytes:suffix,evidence:{outputByteRange:{startByte:1,endByte}}}} as RuntimeEvent))
  await act(async () => await vi.waitFor(() => expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe('中R')))
  expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe('中R')
  expect(terminal.buffer.active.getLine(0)?.getCell(2)?.getFgColor()).toBe(1)
  await returnToTerminal()
  expect(document.querySelector('[aria-label="Conversation history"]')).toBeNull()
  expect(fixture.terminals).toEqual([terminal]);expect(terminal.dispose).not.toHaveBeenCalled()
  expect(fixture.attach).toHaveBeenCalledOnce();expect(fixture.detach).not.toHaveBeenCalled();expect(fixture.resize).not.toHaveBeenCalled()
  expect(document.querySelector('[aria-label="Original Agent composer"]')).not.toBeNull()
  const sequence = rendererPerformance.snapshot().inputRequests.user.started + 1
  await act(async()=>terminal.input('healthy synthetic input',true))
  expect(fixture.write).toHaveBeenCalledExactlyOnceWith(session.control, 'healthy synthetic input', 'user',
    expect.objectContaining({ source: 'user', sequence, observerId: expect.any(String) }))
})

// Controlled Store input with actual SessionPane/TerminalView/xterm parser. Native focus is the
// observable boundary; the positive selected case proves a missing mount cannot pass the negatives.
it.each(['selected-region', 'retained-origin', 'background-split'] as const)(
  'allows caret focus only for the selected Region: %s through actual SessionPane and TerminalView', async mode => {
    const origin = { workspaceId: 'workspace', tabGroupId: 'group', tabId: 'tab', regionId: 'region' }
    const foreground = { ...session, id: 'foreground-agent', control: { ...session.control, agentSessionId: 'foreground-agent', run: { runId: 'foreground-run' } } }
    let tab = mode === 'background-split'
      ? createWorkbenchTab('tab', { regionId: 'foreground-region', kind: 'agent', phase: 'attached', workspaceId: 'workspace', sessionId: foreground.id })
      : createWorkbenchTab('tab', { regionId: 'region', kind: 'agent', phase: 'attached', workspaceId: 'workspace', sessionId: session.id })
    if (mode === 'background-split') {
      tab = addWorkbenchRegion(tab, 'foreground-region', 'right', { regionId: 'region', kind: 'agent', phase: 'attached', workspaceId: 'workspace', sessionId: session.id })
      tab = { ...tab, layout: { ...tab.layout, activeRegionId: 'foreground-region' } }
    }
    useAppStore.setState({
      sessions: mode === 'background-split' ? [foreground, session] : [session],
      mainSurface: 'workbench', activeWorkspaceId: 'workspace',
      workbenchSpaceSelection: { workspaceId: origin.workspaceId, spaceId: null, zoneId: null, topicId: null,
        groupId: origin.tabGroupId, tabId: origin.tabId, regionId: tab.layout.activeRegionId },
      layouts: { workspace: createWorkspaceLayout('group', ['tab']) }, tabs: { tab },
      retainedSpatialFocus: mode === 'retained-origin'
        ? { workspaceId: origin.workspaceId, displayWorkspaceId: origin.workspaceId, spaceId: null, zoneId: null,
          groupId: origin.tabGroupId, tabId: origin.tabId, regionId: 'moved-origin-region' } : null
    })
    await act(async () => root.render(<SessionPane sessionId={session.id} surfaceKind="agent" interactiveResize={false} visible linkOrigin={origin} />))
    await terminalReady()
    await act(async () => await new Promise<void>(resolve => requestAnimationFrame(() => resolve())))
    expect(fixture.terminals).toHaveLength(1)
    expect(fixture.attach).toHaveBeenCalledOnce()
    if (mode === 'selected-region') {
      expect(fixture.focus).toHaveBeenCalledWith(fixture.terminals[0])
      expect(document.activeElement).toBe(fixture.terminals[0]!.element?.querySelector('textarea'))
    } else {
      expect(fixture.focus).not.toHaveBeenCalled()
      expect(document.activeElement).toBe(document.body)
    }
  }
)

const caretOrigin = { workspaceId: 'workspace', tabGroupId: 'group', tabId: 'tab', regionId: 'region' }
function pendingTerminal() {
  return <TerminalView session={session} themeId="graphite" interactiveResize={false} visible autoFocus={false} linkOrigin={caretOrigin} />
}
async function settleCaretFrame() {
  await act(async () => await new Promise<void>(resolve => requestAnimationFrame(() => resolve())))
}

it.each(['inert parking', 'disconnected host'] as const)(
  'retains the exact pending caret until the first mounted terminal leaves %s', async mode => {
    useAppStore.setState({ regionCaretFocus: { regionId: caretOrigin.regionId, nonce: 41 } })
    if (mode === 'inert parking') container.setAttribute('inert', '')
    else container.remove()
    await act(async () => root.render(pendingTerminal()))
    await terminalReady()
    await settleCaretFrame()
    expect(fixture.terminals).toHaveLength(1)
    expect(fixture.attach).toHaveBeenCalledOnce()
    expect(fixture.focus).not.toHaveBeenCalled()
    expect(useAppStore.getState().clearRegionCaretFocus).not.toHaveBeenCalled()
    expect(useAppStore.getState().regionCaretFocus).toEqual({ regionId: caretOrigin.regionId, nonce: 41 })
    await act(async () => {
      if (mode === 'inert parking') container.removeAttribute('inert')
      else document.body.append(container)
    })
    await act(async () => await vi.waitFor(() => expect(useAppStore.getState().clearRegionCaretFocus).toHaveBeenCalledExactlyOnceWith(41)))
    expect(useAppStore.getState().regionCaretFocus).toBeNull()
    expect(document.activeElement).toBe(fixture.terminals[0]!.element?.querySelector('textarea'))
    expect(fixture.attach).toHaveBeenCalledOnce()
  }
)

it('keeps the pending caret when native focus refuses it, then clears only after actual DOM focus', async () => {
  useAppStore.setState({ regionCaretFocus: { regionId: caretOrigin.regionId, nonce: 42 } })
  fixture.nativeFocusAllowed = false
  await act(async () => root.render(pendingTerminal()))
  await terminalReady()
  await settleCaretFrame()
  expect(fixture.terminals).toHaveLength(1)
  expect(fixture.focus).toHaveBeenCalledWith(fixture.terminals[0])
  expect(document.activeElement).toBe(document.body)
  expect(useAppStore.getState().clearRegionCaretFocus).not.toHaveBeenCalled()
  expect(useAppStore.getState().regionCaretFocus).toEqual({ regionId: caretOrigin.regionId, nonce: 42 })
  fixture.nativeFocusAllowed = true
  await act(async () => { container.setAttribute('inert', ''); container.removeAttribute('inert') })
  await act(async () => await vi.waitFor(() => expect(useAppStore.getState().clearRegionCaretFocus).toHaveBeenCalledExactlyOnceWith(42)))
  expect(document.activeElement).toBe(fixture.terminals[0]!.element?.querySelector('textarea'))
  expect(useAppStore.getState().regionCaretFocus).toBeNull()
  expect(fixture.attach).toHaveBeenCalledOnce()
})

it('does not let the old pending caret observer consume a newer navigation nonce', async () => {
  container.setAttribute('inert', '')
  useAppStore.setState({ regionCaretFocus: { regionId: caretOrigin.regionId, nonce: 43 } })
  await act(async () => root.render(pendingTerminal()))
  await terminalReady()
  await settleCaretFrame()
  expect(fixture.terminals).toHaveLength(1)
  expect(fixture.focus).not.toHaveBeenCalled()
  expect(useAppStore.getState().clearRegionCaretFocus).not.toHaveBeenCalled()
  // Replace the actual Store input without refreshing the mounted effect. Its old callback
  // must dispose; only a render that observes nonce 44 may consume the new navigation.
  Object.assign(useAppStore.getState(), { regionCaretFocus: { regionId: caretOrigin.regionId, nonce: 44 } })
  await act(async () => container.removeAttribute('inert'))
  await settleCaretFrame()
  expect(fixture.focus).not.toHaveBeenCalled()
  expect(useAppStore.getState().clearRegionCaretFocus).not.toHaveBeenCalled()
  expect(useAppStore.getState().regionCaretFocus).toEqual({ regionId: caretOrigin.regionId, nonce: 44 })
  await act(async () => root.render(pendingTerminal()))
  await act(async () => await vi.waitFor(() => expect(useAppStore.getState().clearRegionCaretFocus).toHaveBeenCalledExactlyOnceWith(44)))
  expect(useAppStore.getState().regionCaretFocus).toBeNull()
  expect(document.activeElement).toBe(fixture.terminals[0]!.element?.querySelector('textarea'))
  expect(fixture.attach).toHaveBeenCalledOnce()
})
