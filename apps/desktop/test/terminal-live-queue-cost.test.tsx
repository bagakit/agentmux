const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
// @vitest-environment happy-dom
import { deferred } from './helpers/deferred'
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Terminal as BrowserTerminal } from '@xterm/xterm'
import type { AgentMuxTerminalReplyProjection } from '@agentmux/core'
import { afterAll, afterEach, beforeEach, expect, it, vi, type MockInstance } from 'vitest'
import type { DesktopControlRequest, DesktopControlCancellation, RuntimeEvent, AppConfig, SessionAttachResult, SessionSnapshot } from '../src/shared/contracts'
import { createWorkspaceLayout } from '@agentmux/layout'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { rendererMemoryFixture } from '../../../packages/core/test/helpers/toolkit-metrics'
import { DesktopControlIpcBridge } from '../src/main/control-ipc-bridge'
import { observeRendererResources } from '../src/main/resource-usage-control'
import { createRendererControlApi } from '../src/renderer/src/lib/control-api'
import { TerminalView } from '../src/renderer/src/components/TerminalView'
import { TERMINAL_REPLAY_BATCH_BYTES, yieldTerminalWork } from '@agentmux/client-ui/terminal/replay'
import { rendererPerformance } from '../src/renderer/src/lib/renderer-performance'
import { readTerminalViewObservation } from '../src/renderer/src/lib/terminal-view-observation'

// Real public xterm parser/buffers/modes, TerminalView, Store and viewport synchronizer.
// DOM painting/addons and Runtime IPC transport are fixture boundaries. Root's Native gate
// separately owns the real PTY checkpoint/SDK and Chromium wheel delivery.
const fixture = vi.hoisted(() => ({
  terminals: [] as BrowserTerminal[],
  focus: vi.fn(), writes: [] as Uint8Array[], grids: [] as Array<{cols:number;rows:number}>,
  boundaryReads: 0, composeCalls: 0
}))
const OriginalMessageChannel = globalThis.MessageChannel
const channels: MessageChannel[] = []
afterAll(() => { for (const channel of channels) { channel.port1.close(); channel.port2.close() } })
vi.mock('@xterm/xterm', async () => {
  const { Terminal } = await vi.importActual<typeof import('@xterm/xterm')>('@xterm/xterm')
  return { Terminal: class extends Terminal {
    element: HTMLElement | undefined = undefined
    constructor(options: ConstructorParameters<typeof Terminal>[0]) { super(options); fixture.terminals.push(this) }
    open(root: HTMLElement) {
      this.element = document.createElement('div'); this.element.dataset.privateWheelSurface = 'true'; root.append(this.element)
    }
    write(data: string | Uint8Array, callback?: () => void) {
      fixture.writes.push(typeof data === 'string' ? new TextEncoder().encode(data) : data.slice())
      super.write(data, callback)
    }
    resize(cols: number, rows: number) { fixture.grids.push({cols,rows}); super.resize(cols,rows) }
    refresh() {}
    focus() { fixture.focus() }
    onRender = () => ({ dispose() {} })
    onSelectionChange = () => ({ dispose() {} })
    getSelection() { return '' }
    hasSelection() { return false }
    registerLinkProvider() { return { dispose() {} } }
    attachCustomKeyEventHandler() {}
  } }
})
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { activate() {} dispose() {} fit() {} proposeDimensions() { return { cols: 80, rows: 24 } } } }))
vi.mock('@xterm/addon-search', () => ({ SearchAddon: class { activate() {} dispose() {} onDidChangeResults() { return { dispose() {} } } } }))
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class { activate() {} dispose() {} onContextLoss() { return { dispose() {} } } } }))
vi.mock('../src/renderer/src/components/TerminalContextMenu', () => ({ TerminalContextMenu: ({ children }: { children: ReactNode }) => children }))

const originalState = useAppStore.getState()
const session: Extract<SessionSnapshot, { kind: 'agent' }> = {
  id: 'wheel-agent', hostId: 'local', workspacePath: _hygiene_fixturePath("synthetic"), label: 'Wheel Agent', createdAt: 1, updatedAt: 1, agentSessionUpdatedAt: 1,
  kind: 'agent', providerId: 'codex', executorId: 'codex', processState: 'running',
  status: { state: 'running', source: 'run-process', observedAt: 1 }, latestOutputBytes: 0,
  capabilities: { terminal: true, timeline: 'complete-events', permission: 'observe', providerResume: true, replyCorrelation: 'none' },
  control: { kind: 'agent', hostId: 'local', agentSessionId: 'wheel-agent', run: { runId: 'wheel-run' } }
}
const origin = { workspaceId: 'workspace', tabGroupId: 'group', tabId: 'tab', regionId: 'wheel-region' }
const repaint = '\x1b[1;1HPrivate screen\x1b[0K\x1b[0J'
let root: Root
let container: HTMLDivElement
let attach: MockInstance<typeof api.sessions.attach>
let write: MockInstance<typeof api.sessions.write>
let recover: MockInstance<typeof api.sessions.recover>
const releases: Array<() => void> = []
let configuration: AppConfig
let receive: (event: RuntimeEvent) => void = () => {}
function state(current: SessionSnapshot = session) {
  const tab = createWorkbenchTab(origin.tabId, { regionId: origin.regionId, kind: current.kind, phase: 'attached', workspaceId: origin.workspaceId, sessionId: current.id })
  useAppStore.setState({ sessions: [current], tabs: { [tab.id]: tab }, layouts: { workspace: createWorkspaceLayout(origin.tabGroupId, [tab.id]) },
    activeWorkspaceId: origin.workspaceId, config: configuration, closingWorkbenchViews: {}, regionCaretFocus: null, timelines: {},
    pendingAgentLaunches: {}, recoveryCandidates: [], runtimeOwnershipWarnings: [], viewModes: {}, agentNames: {} })
}
function replay(data: string | Uint8Array, current: SessionSnapshot = session): SessionAttachResult {
  const dataBytes = typeof data === 'string' ? new TextEncoder().encode(data) : data
  return { attachmentId: 'wheel-attachment', session: current, currentSize: { cols: 80, rows: 24 }, gap: null, terminal: { type: 'unknown', reason: 'origin_unknown' }, resizeRevision: 0,
    replay: [{ type: 'data', runId: current.control.run.runId, startByte: 0, endByte: dataBytes.length, dataBytes }] }
}
async function render(current: SessionSnapshot = session, visible = true) {
  await act(async () => root.render(createElement(TerminalView, { session: current,
    interactiveResize: false, visible, autoFocus: false, themeId: configuration.appearance.terminalTheme, linkOrigin: origin })))
}
async function ready(result: SessionAttachResult) {
  state(result.session); attach.mockResolvedValue(result); await render(result.session)
  await act(async () => await vi.waitFor(() => expect(readTerminalViewObservation({regionId: origin.regionId, sessionId: result.session.id, runId: result.session.control.run.runId})).toMatchObject({liveReady:true})))
  expect(fixture.terminals).toHaveLength(1); return fixture.terminals[0]!
}
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('MessageChannel', class {
    constructor() { const channel = new OriginalMessageChannel(); channels.push(channel); return channel }
  })
  fixture.terminals.length = 0; fixture.writes.length = 0; fixture.grids.length = 0; fixture.focus.mockClear()
  fixture.boundaryReads = 0; fixture.composeCalls = 0
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  attach = vi.spyOn(api.sessions, 'attach').mockResolvedValue(replay(repaint))
  vi.spyOn(api.sessions, 'detach').mockResolvedValue(undefined)
  vi.spyOn(api.sessions, 'onEvent').mockImplementation((listener: (event: RuntimeEvent) => void) => { receive = listener; return () => {} })
  write = vi.spyOn(api.sessions, 'write').mockResolvedValue(undefined)
  vi.spyOn(api.sessions, 'resize').mockResolvedValue({ cols: 80, rows: 24 })
  recover = vi.spyOn(api.sessions, 'recover')
  vi.spyOn(api.ui, 'requestStorageFlush').mockResolvedValue(undefined)
  configuration = await api.config.get()
  state(); container = document.createElement('div'); document.body.append(container); root = createRoot(container)
})
afterEach(async () => {
  await act(async () => { releases.splice(0).forEach(release => release()); await Promise.resolve() })
  await act(async () => root.unmount()); useAppStore.setState(originalState, true)
  document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals()
})


// Instrument actual incoming queue-item property reads and composition calls. The original
// production algorithms and original raw bytes still run; this does not substitute a queue.
vi.mock('@agentmux/client-ui/terminal/live-output', async original => {
  const actual = await original<typeof import('@agentmux/client-ui/terminal/live-output')>()
  return { ...actual,
    TerminalLiveOutputQueue: class extends actual.TerminalLiveOutputQueue {
      admit(incoming: Parameters<typeof actual.TerminalLiveOutputQueue.prototype.admit>[0]) {
        const measured = new Proxy(incoming, {get(target,property,receiver) {
          if (property === 'startByte' || property === 'endByte') fixture.boundaryReads += 1
          return Reflect.get(target,property,receiver)
        }})
        return super.admit(measured)
      }
    },
    composeTerminalLiveOutputWrite: (...args: Parameters<typeof actual.composeTerminalLiveOutputWrite>) => {
      fixture.composeCalls += 1
      return actual.composeTerminalLiveOutputWrite(...args)
    }
  }
})

function output(startByte: number, data: string | Uint8Array, terminalReplies?: AgentMuxTerminalReplyProjection): RuntimeEvent {
  const dataBytes = typeof data === 'string' ? new TextEncoder().encode(data) : data
  return {type:'core',hostId:session.hostId,event:{type:'terminal-output',agentSessionId:session.id,run:session.control.run,dataBytes,
    ...(terminalReplies ? { terminalReplies } : {}),
    evidence:{source:'terminal-output',observedAt:1,outputByteRange:{startByte,endByte:startByte+dataBytes.byteLength}}}}
}
function contents(terminal: BrowserTerminal) {
  const buffer = terminal.buffer.active
  return Array.from({length:buffer.length},(_,i)=>buffer.getLine(i)!.translateToString(true)).join('\n')
}
it('drops an already parsed query without reading its marks or copying the live suffix', async () => {
  const terminal = await ready(replay(''))
  const profile = 'xterm_sixel_identity'
  const prefix = 'Start\x1b[6n'
  const ends = [prefix.length]
  await act(async () => {
    receive(output(0, prefix, { profile, queryEndBytes: ends }))
    await vi.waitFor(() => expect(contents(terminal)).toContain('Start'))
  })
  let reads = 0
  const duplicate = new Proxy(ends, { get(target, key, receiver) {
    if (key === '0') reads++
    return Reflect.get(target, key, receiver)
  } })
  await act(async () => {
    receive(output(0, prefix, { profile, queryEndBytes: duplicate }))
    receive(output(0, prefix + 'Tail', { profile, queryEndBytes: ends }))
    await vi.waitFor(() => expect(contents(terminal)).toContain('StartTail'))
  })
  expect(reads).toBe(0)
  expect(write).not.toHaveBeenCalled()
})

it('suppresses marked query completions across writes and keeps C1 and manual input', async () => {
  const terminal = await ready(replay(''))
  const profile = 'xterm_sixel_identity'
  const prefix = '\x1b[3;7H\x1b[6'
  const suffix = 'n\x1b[c\x1b[>c\u009b6n\x1b[6;0n\x1b[?6nVisible'
  const marked = output(prefix.length, suffix, {
    profile,
    queryEndBytes: [prefix.length + 1, prefix.length + 4, prefix.length + 8]
  })
  await act(async () => {
    receive(output(0, prefix, { profile, queryEndBytes: [] }))
    await vi.waitFor(() => expect(fixture.writes.at(-1)).toEqual(new TextEncoder().encode(prefix)))
    receive(marked)
    await vi.waitFor(() => expect(contents(terminal)).toContain('Visible'))
    terminal.input('\x1b[3;7R', true)
  })
  expect(write.mock.calls.map(([, data, source]) => [data, source])).toEqual([
    ['\x1b[3;7R', 'terminal-protocol'],
    ['\x1b[3;7R', 'terminal-protocol'],
    ['\x1b[?3;7R', 'terminal-protocol'],
    ['\x1b[3;7R', 'user']
  ])
  expect(marked.event).toMatchObject({ dataBytes: new TextEncoder().encode(suffix) })
})

const ordinaryTerminal: Extract<SessionSnapshot, { kind: 'terminal' }> = {
  ...session,
  kind: 'terminal',
  providerId: null,
  control: { kind: 'terminal', hostId: session.hostId, runId: session.control.run.runId, run: session.control.run }
}

const clipboard = '\x1b]52;c;YQ=='
const background = '\x1b]11;?'

// Wait for each byte range to reach the real parser before sending the next.
// A queued write or an unmounted terminal would make the negative checks vacuous.
function liveWriter(startByte = 0) {
  return async (data: string | Uint8Array) => {
    const completed = () => rendererPerformance.snapshot().terminals[0]!.writes.live.completed
    const before = completed()
    await act(async () => {
      receive(output(startByte, data))
      await vi.waitFor(() => expect(completed()).toBe(before + 1), { interval: 5 })
    })
    startByte += typeof data === 'string' ? new TextEncoder().encode(data).length : data.length
  }
}

it.each(['\x1b', '\x1b[', '\x1b[?6'])('does not answer a historical cursor query ending after %j', async prefix => {
  const history = '\x1b[3;7H' + prefix
  const terminal = await ready(replay(history, ordinaryTerminal))
  const send = liveWriter(history.length)
  const query = '\x1b[?6n'
  const reply = '\x1b[?3;7R'
  for (const part of query.slice(prefix.length, -1)) await send(part)
  await act(async () => terminal.input(reply, true))
  await send('n' + query + 'Visible')
  expect(contents(terminal)).toContain('Visible')
  expect(write.mock.calls.map(([, data, source]) => [data, source])).toEqual([
    [reply, 'user'], [reply, 'terminal-protocol']
  ])
})

it('keeps live UTF-8 CSI across writes without replying to a historical device query', async () => {
  const history = '\x1b[>'
  await ready(replay(history, ordinaryTerminal))
  const send = liveWriter(history.length)
  const bytes = new TextEncoder().encode('c\u009b5n')
  await send(bytes.subarray(0, 2))
  expect(write).not.toHaveBeenCalled()
  await send(bytes.subarray(2))
  expect(write.mock.calls.map(([, data]) => data)).toEqual(['\x1b[0n'])
})

it('preserves visual CSI state across a history boundary', async () => {
  const history = '\x1b[3'
  const terminal = await ready(replay(history, ordinaryTerminal))
  await liveWriter(history.length)('1mA\x1b[0mB')
  expect(contents(terminal)).toContain('AB')
  expect(terminal.buffer.active.getLine(0)?.getCell(0)?.getFgColor()).toBe(1)
  expect(write).not.toHaveBeenCalled()
})

it('composes overlapping live output once after backfill and preserves each query owner', async ({ task }) => {
  const terminal = await ready(replay(''))
  const history = 'A\x1b[6n'
  const marked = 'B\x1b[6n'
  const live = 'C\x1b[5nD'
  const end = history.length + marked.length
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  releases.push(release)
  const read = vi.spyOn(api.sessions, 'replay').mockReturnValue(pending.then(() => replay(history + marked + live)))
  fixture.composeCalls = 0
  await act(async () => {
    receive(output(history.length, ''))
    receive(output(history.length, marked, { profile: 'native_dsr_da', queryEndBytes: [end] }))
    receive(output(end - 1, 'n' + live))
    await vi.waitFor(() => expect(read).toHaveBeenCalledExactlyOnceWith('wheel-attachment', 0, history.length))
    terminal.input('\x1b[0n', true)
    expect(write).toHaveBeenCalledExactlyOnceWith(session.control, '\x1b[0n', 'user', expect.anything())
    release()
    await vi.waitFor(() => expect(contents(terminal).trim()).toBe('ABCD'))
  })
  const compositions = fixture.composeCalls
  expect(compositions).toBe(1)
  await liveWriter(end)(live + 'E')
  expect(contents(terminal).trim()).toBe('ABCDE')
  expect(read).toHaveBeenCalledOnce()
  expect(write.mock.calls.map(([, data, source]) => [data, source])).toEqual([
    ['\x1b[0n', 'user'],
    ['\x1b[0n', 'terminal-protocol']
  ])
  Object.assign(task.meta, { benchmark: { overlap: {
    prefixBytes: history.length, liveBytes: marked.length + live.length, backfills: read.mock.calls.length, compositions
  } } })
})

it('drops a cursor query spanning a gap and preserves a fresh query in the same write', async () => {
  const history = vi.spyOn(api.sessions, 'replay').mockResolvedValue({ replay: [], gap: null })
  await ready(replay('', ordinaryTerminal))
  const partial = '\x1b[5'
  await liveWriter()(partial)
  await liveWriter(partial.length + 1)('n\x1b[5n')
  expect(history).toHaveBeenCalledWith('wheel-attachment', partial.length, partial.length + 1)
  expect(write.mock.calls.map(([, data]) => data)).toEqual(['\x1b[0n'])
})

const status = '\x1bP$q'
const endStatus = '\x1b\\'
const styleReply = '\x1bP1$r0m' + endStatus

const nativeColors = { profile: 'xterm_sixel_with_default_colors', queryEndBytes: [] } as const

it('cancels Native DCS at ESC before a separate backslash and OSC at BEL without dropping the next live query', async () => {
  const terminal = await ready(replay('', ordinaryTerminal))
  const start = fixture.writes.length
  const prefix = 'Before' + status + 'm\x1b'
  const tail = '\\' + background + '\x07After'
  const original = output(0, prefix, { ...nativeColors, cancelBytes: [prefix.length - 1] })
  await act(async () => {
    receive(original)
    await vi.waitFor(() => expect(contents(terminal)).toContain('Before'))
    receive(output(prefix.length - 1, '\x1b' + tail, {
      ...nativeColors, cancelBytes: [prefix.length - 1, prefix.length + 1 + background.length]
    }))
    await vi.waitFor(() => expect(contents(terminal)).toContain('BeforeAfter'))
  })
  expect(write).not.toHaveBeenCalled()
  expect(Buffer.concat(fixture.writes.slice(start))).toEqual(Buffer.from('Before' + status + 'm\x18' + endStatus + background + '\x18After'))
  expect(original.event).toMatchObject({ dataBytes: new TextEncoder().encode(prefix) })
  await liveWriter(prefix.length + tail.length)(status + 'm' + endStatus + 'Z')
  expect(write.mock.calls.map(([, data]) => data)).toEqual([styleReply])
  expect(contents(terminal)).toContain('BeforeAfterZ')
})

it('uses original offsets for both CPR forms after multiple Native string insertions and keeps C1 live', async () => {
  const terminal = await ready(replay('', ordinaryTerminal))
  const style = status + 'm' + endStatus
  const color = '\x1b]10;?;?' + endStatus
  const normal = style + '\x1b[6n'
  const special = normal + color + '\x1b[?6n'
  const source = special + '\u0090$qm\u009cVisible'
  const raw = new TextEncoder().encode(source)
  await act(async () => {
    receive(output(0, raw, { ...nativeColors, queryEndBytes: [normal.length, special.length],
      cancelBytes: [style.length - 2, normal.length + color.length - 2] }))
    await vi.waitFor(() => expect(contents(terminal)).toContain('Visible'))
  })
  expect(write.mock.calls.map(([, data]) => data)).toEqual([styleReply])
  expect(raw).toEqual(new TextEncoder().encode(source))
  const costs = rendererPerformance.snapshot().terminals[0]!
  expect(costs.liveDelivery.bytes).toBe(raw.length)
  expect(costs.writes.live.bytes).toBe(raw.length + 2)
  await liveWriter(raw.length)('XY')
  expect(contents(terminal)).toContain('VisibleXY')
})

it('holds only uncertain Native color-profile replies across a split terminator', async () => {
  const terminal = await ready(replay('', ordinaryTerminal))
  const before = 'A' + status + 'm'
  const uncertain = '\x1b\\\x1b[>c\x1b[?6n' + background + '\x07' + status + 'r' + endStatus + 'B' + status + 'm\x1b'
  const after = '\\' + status + 'm' + endStatus + 'C'
  await act(async () => {
    receive(output(0, before, nativeColors))
    receive(output(before.length, uncertain, { ...nativeColors, queryEndBytes: null }))
    receive(output(before.length + uncertain.length, after, nativeColors))
    await vi.waitFor(() => expect(contents(terminal)).toContain('ABC'))
    terminal.input(styleReply, true)
  })
  expect(container.textContent).toContain('Confirming terminal replies')
  expect(write.mock.calls.map(([, data, source]) => [data, source])).toEqual([
    ['\x1bP1$r1;' + terminal.rows + 'r' + endStatus, 'terminal-protocol'],
    [styleReply, 'terminal-protocol'], [styleReply, 'user']
  ])
})

it('waits for the last status terminator byte without holding user input or the display', async () => {
  const terminal = await ready(replay('', ordinaryTerminal))
  const send = liveWriter()
  const start = fixture.writes.length
  const prefix = 'Before' + status + 'm\x1b'
  for (const part of ['Before\x1b', 'P$', 'qm', '\x1b']) await send(part)
  expect(contents(terminal)).toContain('Before')
  expect(write).not.toHaveBeenCalled()
  await act(async () => terminal.input(styleReply, true))
  expect(write.mock.calls.map(([, data, source]) => [data, source])).toEqual([[styleReply, 'user']])
  await send('\\After')
  expect(write.mock.calls.map(([, data, source]) => [data, source])).toEqual([
    [styleReply, 'user'], [styleReply, 'terminal-protocol']
  ])
  expect(Buffer.concat(fixture.writes.slice(start))).toEqual(Buffer.from(prefix + '\\After'))
  expect(contents(terminal)).toContain('BeforeAfter')
})

it('rejects broken status endings without swallowing the next escape, request or output', async () => {
  const terminal = await ready(replay('', ordinaryTerminal))
  const send = liveWriter()
  await send(status + 'm\x1b')
  await send('[5n' + status + 'm\x1b[0m' + status + 'm\x18' + endStatus + status + 'm\x1a' + endStatus +
    status + 'm' + endStatus + status + 'r' + endStatus + status + 'm\x1b[0mTail')
  expect(write.mock.calls.map(([, data]) => data)).toEqual([
    '\x1b[0n', styleReply, '\x1bP1$r1;' + terminal.rows + 'r' + endStatus
  ])
  expect(contents(terminal)).toContain('Tail')
})

it.each(['', '\x1b'])('does not complete a historical status request with live bytes after %j', async suffix => {
  const historical = status + 'm' + endStatus + status + 'm' + suffix
  await ready(replay(historical, ordinaryTerminal))
  const send = liveWriter(historical.length)
  await send(endStatus.slice(suffix.length) + status + 'm' + endStatus)
  expect(write.mock.calls.map(([, data]) => data)).toEqual([styleReply])
})

it.each(['', '\x1b'])('drops a status query spanning a gap after %j and preserves the next one', async suffix => {
  const history = vi.spyOn(api.sessions, 'replay').mockResolvedValue({ replay: [], gap: null })
  const terminal = await ready(replay('', ordinaryTerminal))
  const partial = status + 'm' + suffix
  await liveWriter()(partial)
  expect(write).not.toHaveBeenCalled()
  await liveWriter(partial.length + 1)(endStatus.slice(suffix.length) + status + 'm' + endStatus + 'Suffix')
  expect(history).toHaveBeenCalledWith('wheel-attachment', partial.length, partial.length + 1)
  expect(write.mock.calls.map(([, data]) => data)).toEqual([styleReply])
  expect(contents(terminal)).toContain('Suffix')
})

it('leaves supported status responses to xterm for split UTF-8 controls and repeated requests', async () => {
  await ready(replay('', ordinaryTerminal))
  const send = liveWriter()
  const bytes = new TextEncoder().encode('\u0090$qm\u009c')
  for (const byte of bytes) await send(Uint8Array.of(byte))
  await send(status + 'm' + endStatus + status + 'm' + endStatus)
  expect(write.mock.calls.map(([, data]) => data)).toEqual([styleReply, styleReply, styleReply])
})

it('waits for the whole live terminator and uses the palette at completion', async () => {
  const copied = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const terminal = await ready(replay('', ordinaryTerminal))
  const send = liveWriter()
  terminal.options.theme = { background: '#000000' }
  for (const part of ['\x1b', ']5', '2;c;YQ==', '\x1b']) await send(part)
  expect(copied).not.toHaveBeenCalled()
  await send('\\' + background + '\x1b')
  expect(copied.mock.calls).toEqual([['a']])
  expect(write).not.toHaveBeenCalled()
  terminal.options.theme = { background: '#123456' }
  await send('\\\x1b[5n' + clipboard + '\x07Done')
  expect(copied.mock.calls).toEqual([['a'], ['a']])
  expect(write.mock.calls.map(([, data]) => data)).toEqual(['\x1b]11;rgb:1212/3434/5656\x1b\\', '\x1b[0n'])
  expect(contents(terminal)).toContain('Done')
})

it('rejects invalid OSC tails without consuming the following CSI or a new identical request', async () => {
  const copied = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const terminal = await ready(replay('', ordinaryTerminal))
  const send = liveWriter()
  await send(clipboard + '\x1b[5n' + background + '\x1b[0m' + clipboard + '\x18' + clipboard + '\x1a' + clipboard + '\x07')
  expect(copied.mock.calls).toEqual([['a']])
  expect(write.mock.calls.map(([, data]) => data)).toEqual(['\x1b[0n'])
  await send(clipboard + '\x1b')
  await send('[0mTail')
  expect(copied.mock.calls).toEqual([['a']])
  expect(contents(terminal)).toContain('Tail')
})

it.each([1, 4, clipboard.length, clipboard.length + 1])(
  'does not borrow historical bytes for a live clipboard action at cut %i', async cut => {
    const copied = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
    const frame = clipboard + '\x1b\\'
    const terminal = await ready(replay(frame.slice(0, cut)))
    const send = liveWriter(cut)
    await send(frame.slice(cut) + frame + 'Next')
    expect(copied.mock.calls).toEqual([['a']])
    expect(contents(terminal)).toContain('Next')
    await act(async () => terminal.input('z', true))
    expect(write.mock.calls.map(([, data, source]) => [data, source])).toEqual([['z', 'user']])
  })

it.each(['classified', 'unclassified', 'snapshot', 'other run', 'older profile'] as const)(
  'limits OSC 52 to the original Run clipboard owner after %s output', async source => {
    const copied = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
    const terminal = await ready(replay(clipboard + '\x07'))
    const local = source === 'older profile' || source === 'other run'
    const cursor = clipboard.length + 1
    const first = 'A' + (source === 'classified' ? '\u009d52;c;YQ==\u009c' : clipboard + '\x07') + 'B'
    await act(async () => {
      if (source === 'snapshot') {
        receive({ type: 'core', hostId: session.hostId, event: { type: 'terminal-snapshot', afterByte: cursor,
          run: { ...session.control.run, kind: 'agent', agentSessionId: session.id, providerId: 'codex', executorId: 'codex',
            workspacePath: session.workspacePath, nativeService: null, pid: 123, state: 'running', cols: 80, rows: 24,
            observedAt: 2, latestOutputBytes: cursor, acceptedInputBytes: 0, terminalReplyProfile: nativeColors.profile },
          terminal: { type: 'unknown', reason: 'origin_unknown' }, gap: null, resizeRevision: 0, replay: [] } })
      }
      if (source === 'other run') {
        const other = output(cursor, 'foreign', nativeColors)
        if (other.event.type === 'terminal-output') receive({ ...other, event: { ...other.event, run: { runId: 'another-run' } } })
      }
      receive(output(cursor, first, source === 'unclassified' ? { ...nativeColors, queryEndBytes: null }
        : source === 'classified' ? nativeColors : source === 'older profile' ? { profile: 'xterm_sixel_identity', queryEndBytes: [] } : undefined))
      await vi.waitFor(() => expect(contents(terminal)).toContain('AB'))
      terminal.input('x', true)
    })
    expect(copied.mock.calls).toEqual(local ? [['a']] : [])
    const send = liveWriter(cursor + new TextEncoder().encode(first).length)
    await send(clipboard + '\x1b')
    await send('\\C\u009d52;c;YQ==\u009cD')
    expect(contents(terminal)).toContain('ABCD')
    expect(copied.mock.calls).toEqual(local ? [['a'], ['a'], ['a']] : [])
    expect(write.mock.calls.map(([, data, origin]) => [data, origin])).toEqual([['x', 'user']])
  })

it('keeps split UTF-8 C1 controls live and never dispatches an Agent color reply from the view', async () => {
  const copied = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  await ready(replay(''))
  const send = liveWriter()
  const frame = new TextEncoder().encode('\u009d52;c;YQ==\u009c')
  await send(frame.subarray(0, 1))
  await send(frame.subarray(1, -1))
  expect(copied).not.toHaveBeenCalled()
  await send(frame.subarray(-1))
  await send(background + '\x1b\\')
  expect(copied.mock.calls).toEqual([['a']])
  expect(write).not.toHaveBeenCalled()
})

it('drops an unfinished OSC at a gap and accepts a later complete request', async () => {
  const copied = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const history = vi.spyOn(api.sessions, 'replay').mockResolvedValue({ replay: [], gap: null })
  const terminal = await ready(replay(''))
  const partial = clipboard + '\x1b'
  await liveWriter()(partial)
  await liveWriter(partial.length + 1)('\\' + clipboard + '\x07Suffix')
  expect(history).toHaveBeenCalledWith('wheel-attachment', partial.length, partial.length + 1)
  expect(copied.mock.calls).toEqual([['a']])
  expect(contents(terminal)).toContain('Suffix')
})

it('does not join an OSC terminator around invalid bytes or a stripped byte order mark', async () => {
  const copied = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  await ready(replay(''))
  const send = liveWriter()
  const prefix = new TextEncoder().encode(clipboard + '\x1b')
  await send(Uint8Array.of(...prefix, 0xff, 0x5c, ...prefix, 0xef, 0xbb, 0xbf, 0x5c))
  expect(copied).not.toHaveBeenCalled()
  await send(clipboard + '\x07')
  expect(copied.mock.calls).toEqual([['a']])
})

it.each([false, true])('keeps an ambiguous C1 tail after history inert (lead byte present: %s)', async lead => {
  const copied = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const prefix = new TextEncoder().encode(clipboard)
  const history = lead ? Uint8Array.of(...prefix, 0xc2) : prefix
  await ready(replay(history))
  const send = liveWriter(history.length)
  await send(Uint8Array.of(0x9c))
  await send('\x07\x1b]52;c;Yg==\x07')
  expect(copied.mock.calls).toEqual([['b']])
})

it('does not share a valid command with malformed neighbors or change the presentation stream', async () => {
  const copied = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const terminal = await ready(replay(''))
  const send = liveWriter()
  const before = fixture.writes.length
  const mixed = '\x1b\0]52;c;QQ==\x07' + clipboard + '\x07\x1b\x7f]52;c;Qg==\x1b[0m' +
    '\x1b]8;;https://example.invalid\x07OK\x1b]8;;\x1b[0mTail'
  await send(mixed)
  expect(copied.mock.calls).toEqual([['a']])
  expect(Buffer.concat(fixture.writes.slice(before))).toEqual(Buffer.from(mixed))
  expect(contents(terminal)).toContain('OKTail')
})

it('keeps ordinary logs and OSC links in one parser write even at high density', async () => {
  const terminal = await ready(replay(''))
  const before = fixture.writes.length
  const text = '[INFO] \x1b]8;;https://example.invalid\x07OK\x1b]8;;\x1b\\\r\n'.repeat(512) + 'Tail'
  await liveWriter()(text)
  expect(fixture.writes.length - before).toBe(1)
  expect(contents(terminal)).toContain('Tail')
})

it.each(['native_dsr_da', 'xterm_sixel_identity'] as const)(
  'keeps live color, clipboard and input while holding unclassified %s replies',
  async (profile) => {
    const copied = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
    const terminal = await ready(replay('', ordinaryTerminal))
    const before = 'First\x1b[6'
    const unclassified = 'n\x1b[5n\x1b[c\x1b[>c\x1b[?6n\x1b]11;?\x07\x1b]52;c;bGl2ZQ==\x07Unclassified'
    const after = '\x1b[cLast'
    await act(async () => {
      receive(output(0, before, { profile, queryEndBytes: [] }))
      receive(output(before.length, unclassified, { profile, queryEndBytes: null }))
      receive(output(before.length + unclassified.length, after, { profile, queryEndBytes: [] }))
      await vi.waitFor(() => expect(contents(terminal)).toContain('FirstUnclassifiedLast'))
      terminal.input('\x1b[1;6R', true)
    })
    expect(copied.mock.calls).toEqual([['live']])
    expect(container.textContent).toContain('Confirming terminal replies')
    expect(write.mock.calls.map(([, data, source]) => [data, source])).toEqual([
      ...(profile === 'native_dsr_da' ? [['\x1b[>0;276;0c', 'terminal-protocol']] : []),
      ['\x1b[?1;6R', 'terminal-protocol'],
      [expect.stringMatching(/^\x1b\]11;rgb:/), 'terminal-protocol'],
      ['\x1b[?62;4;9;22c', 'terminal-protocol'],
      ['\x1b[1;6R', 'user']
    ])
  })

function holdWrite(terminal: BrowserTerminal, marker: string) {
  let release: () => void = () => {}
  let landed!: () => void
  const started = new Promise<void>(resolve => {landed=resolve})
  const original = terminal.write.bind(terminal)
  const spy = vi.spyOn(terminal,'write').mockImplementation((data, callback) => {
    const text = typeof data === 'string' ? data : new TextDecoder().decode(data)
    if (text !== marker) { original(data,callback); return }
    original(data,()=>{release=()=>callback?.();landed()})
  })
  releases.push(()=>{release();spy.mockRestore()})
  return {started,release:()=>release()}
}

async function holdAttach() {
  let release!: (result: SessionAttachResult) => void
  attach.mockReturnValueOnce(new Promise<SessionAttachResult>(resolve => { release = resolve }))
  state()
  await render()
  await vi.waitFor(() => expect(attach).toHaveBeenCalledOnce())
  return { release, terminal: fixture.terminals[0]! }
}

it.each([1, 255])('releases the transport event at admission with %i live fragments awaiting attach', async count => {
  const { release, terminal } = await holdAttach()
  let lateReads = 0
  function deliver(incoming: RuntimeEvent) {
    let admitted = false
    receive({ ...incoming, event: new Proxy(incoming.event, {
      get(target, key, receiver) {
        if (admitted) lateReads++
        return Reflect.get(target, key, receiver)
      }
    }) })
    admitted = true
  }

  // The replay already covers A. At capacity it and the resize fall off
  // the startup queue, but the retained bytes still belong to that grid.
  await act(async () => {
    const tail = '\x1b[6nTail\x1b[?6n'
    deliver(output(0, 'A'))
    deliver({ type: 'core', hostId: session.hostId, event: { type: 'terminal-resized',
      run: session.control.run, throughByte: 1, resizeRevision: 1, cols: 88, rows: 24 } })
    for (let i = 0; i < count; i++) deliver(output(i + 1, '.'))
    deliver(output(count + 1, tail, { profile: 'xterm_sixel_identity', queryEndBytes: [count + 5] }))
    expect(rendererPerformance.snapshot().terminals[0]).toMatchObject(count === 1
      ? { pendingItems: 4, pendingBytes: 2 + tail.length }
      : { pendingItems: 256, pendingBytes: count + tail.length })
    expect(contents(terminal)).not.toContain('Tail')
    release(replay('A'))
    await vi.waitFor(() => expect(contents(terminal)).toContain('Tail'))
  })
  expect(contents(terminal).replace(/\n/g, '')).toContain('A' + '.'.repeat(count) + 'Tail')
  // Native already answered the first query. Only the live private query
  // may reply, at the cursor reached by parsing those bytes on the new grid.
  expect(write.mock.calls.map(([target, data, source]) => [target, data, source])).toEqual([
    [session.control, count === 1 ? '\x1b[?1;7R' : '\x1b[?3;85R', 'terminal-protocol']
  ])
  expect(recover).not.toHaveBeenCalled()
  expect(rendererPerformance.snapshot().terminals[0]).toMatchObject({ pendingItems: 0, pendingBytes: 0 })
  expect(lateReads).toBe(0)
})

it('recovers an oversized startup event from the original attachment even without a following event', async () => {
  const { release, terminal } = await holdAttach()
  const bytes = new Uint8Array(512 * 1024 + 1)
  bytes.set(new TextEncoder().encode('Recovered'), bytes.length - 9)
  const history = vi.spyOn(api.sessions, 'replay').mockResolvedValue({ replay: replay(bytes).replay, gap: null })
  await act(async () => {
    receive(output(0, bytes))
    expect(rendererPerformance.snapshot().terminals[0]).toMatchObject({ pendingItems: 0, pendingBytes: 0 })
    release(replay(''))
    await vi.waitFor(() => expect(contents(terminal)).toContain('Recovered'))
  })
  expect(history.mock.calls).toEqual([['wheel-attachment', 0, bytes.length]])
  expect(recover).not.toHaveBeenCalled()
  expect(attach).toHaveBeenCalledOnce()
})

it('renders split original UTF-8 from byte-only Desktop events', async () => {
  const terminal = await ready(replay(''))
  const bytes = new TextEncoder().encode('前景终端')
  const deliver = (startByte: number, endByte: number) => receive({
    type: 'core', hostId: session.hostId, event: {
      type: 'terminal-output', run: session.control.run, dataBytes: bytes.subarray(startByte, endByte),
      evidence: { source: 'terminal-output', observedAt: 1, outputByteRange: { startByte, endByte } }
    }
  })
  await act(async () => {
    deliver(0, 2)
    await vi.waitFor(() => expect(fixture.writes.some(write => write.length === 2)).toBe(true))
    deliver(2, bytes.length)
    await vi.waitFor(() => expect(contents(terminal)).toContain('前景终端'))
    terminal.input('ordinary input', true)
  })
  expect(write.mock.calls.map(([, data, source]) => [data, source])).toEqual([['ordinary input', 'user']])
})

const noNativeQueries = { profile: 'native_dsr_da', queryEndBytes: [] } as const

it('keeps a fragmented hidden burst live through a blocked parser and resumes foreground input', async ({ task }) => {
  const terminal = await ready(replay(''))
  await render(session, false)
  const held = holdWrite(terminal, 'H')
  const before = fixture.writes.length
  const count = 8192
  await act(async () => {
    receive(output(0, 'H', noNativeQueries))
    await held.started
    try {
      for (let i = 0; i < count; i++) receive(output(i + 1, '.', noNativeQueries))
      const query = '\x1b[6n'
      receive(output(count + 1, query + 'Tail', { ...noNativeQueries, queryEndBytes: [count + 1 + query.length] }))
      const cost = rendererPerformance.snapshot().terminals[0]!.liveDelivery
      expect(cost.events).toBe(count + 2)
      expect(cost.evictedBytes).toBe(0)
    } finally { held.release() }
    await vi.waitFor(() => expect(contents(terminal)).toContain('Tail'))
  })
  expect(contents(terminal).replace(/\n/g, '')).toBe('H' + '.'.repeat(count) + 'Tail')
  expect(fixture.writes.slice(before)).toHaveLength(2)
  const { events, bytes, peakQueuedItems, evictedBytes } = rendererPerformance.snapshot().terminals[0]!.liveDelivery
  Object.assign(task.meta, { benchmark: { fragmented: {
    events, bytes, peakQueuedItems, evictedBytes, writes: fixture.writes.length - before
  } } })
  expect(recover).not.toHaveBeenCalled()
  expect(write).not.toHaveBeenCalled()
  await render(session, true)
  await act(async () => { terminal.input('continued input', true) })
  expect(write.mock.calls.map(([target, data, source]) => [target, data, source])).toEqual([
    [session.control, 'continued input', 'user']
  ])
})

it('batches periodic hidden output from the first queued byte and dispatches the idle head immediately', async () => {
  const terminal = await ready(replay(''))
  await render(session, false)
  const before = fixture.writes.length
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
  const origin = performance.now()
  let cursor = 0
  const advanceTo = async (ms: number, data?: string) => {
    await vi.advanceTimersByTimeAsync(ms - (performance.now() - origin))
    if (data) {
      receive(output(cursor, data, noNativeQueries))
      cursor += data.length
    }
    for (let i = 0; i < 2; i++) {
      await yieldTerminalWork(undefined, 'hidden-live')
      await vi.advanceTimersByTimeAsync(1)
    }
  }
  try {
    await act(async () => {
      await advanceTo(0, 'A')
      expect(contents(terminal).trim()).toBe('A')
      await advanceTo(60, 'B')
      await advanceTo(80)
      await advanceTo(120, 'C')
      await advanceTo(140)
      expect.soft(contents(terminal).trim()).toBe('ABC')
      await advanceTo(160)
      await advanceTo(180, 'D')
      await advanceTo(240, 'E')
      await advanceTo(260)
      expect.soft(contents(terminal).trim()).toBe('ABCDE')
      await advanceTo(320)
      await advanceTo(350, 'F')
      expect.soft(contents(terminal).trim()).toBe('ABCDEF')
      // Drain even an incorrectly deferred tail before comparing work counts.
      await advanceTo(440)
      expect(contents(terminal).trim()).toBe('ABCDEF')
    })
    expect(fixture.writes.slice(before).map(bytes => new TextDecoder().decode(bytes))).toEqual(['A', 'BC', 'DE', 'F'])
    const cost = rendererPerformance.snapshot().terminals[0]!
    expect(cost.liveDelivery).toMatchObject({ events: 6, bytes: 6, evictedBytes: 0 })
    expect(cost.liveDelivery.queueWait.maxMs).toBe(80)
    expect(cost.writes.live.completed).toBe(4)
    expect(cost.queuedItems).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})

it.each([
  'deadline', 'adoption into a visible window', 'urgent query', 'overdue packet', 'rejected wait'
] as const)('drains a hidden document on %s and preserves the next batch', async reason => {
  const terminal = await ready(replay(''))
  await render(session, false)
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  if (reason === 'adoption into a visible window') {
    // Moving the retained view changes its ownerDocument, but its JS timers still run in the original window.
    const frame = document.createElement('iframe')
    document.body.append(frame)
    const child = frame.contentDocument!
    child.body.append(child.adoptNode(container))
    expect(terminal.element!.parentElement!.ownerDocument).toBe(child)
    expect(child.visibilityState).toBe('visible')
  }
  const classified = { profile: 'xterm_sixel_identity', queryEndBytes: [] } as const
  const first = deferred<void>(), tail = deferred<void>()
  const wait = vi.spyOn(api, 'waitForTerminalBatch').mockReturnValueOnce(first.promise).mockReturnValueOnce(tail.promise)
  let now = Math.ceil(performance.now())
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  const before = fixture.writes.length
  // While hidden, advance xterm callbacks without reaching the document timer's deadline.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const settle = async () => {
    for (let i = 0; i < 2; i++) {
      await yieldTerminalWork(undefined, 'hidden-live')
      await vi.advanceTimersByTimeAsync(1)
    }
  }
  try {
    await act(async () => {
      receive(output(0, 'A', classified))
      await settle()
      expect(contents(terminal).trim()).toBe('A')
      expect(wait).not.toHaveBeenCalled()
      now += 10
      receive(output(1, 'B', classified))
      await settle()
      now += 50
      receive(output(2, 'C', classified))
      await settle()
      expect(fixture.writes.length - before).toBe(1)
      expect(wait).toHaveBeenCalledExactlyOnceWith(80)

      const urgent = reason === 'urgent query', overdue = reason === 'overdue packet'
      if (overdue || reason === 'deadline') now += 30
      if (urgent) receive(output(3, 'D\x1b[5n', { ...classified, queryEndBytes: [8] }))
      else if (overdue) receive(output(3, 'D', classified))
      else if (reason === 'rejected wait') first.reject(new Error('Batch clock unavailable'))
      else first.resolve()
      await settle()
      const pending = urgent || overdue
      expect(contents(terminal).trim()).toBe(pending ? 'ABCD' : 'ABC')

      // Restore only the window. The hidden Region's next wait must survive a late Main reply.
      if (pending) {
        visibility.mockReturnValue('visible')
        document.dispatchEvent(new Event('visibilitychange'))
      }
      now += 10
      const middle = urgent ? 'BCD\x1b[5\x18' : overdue ? 'BCD' : 'BC'
      receive(output(1 + middle.length, 'E', classified))
      await settle()
      expect(wait.mock.calls).toEqual(pending ? [[80]] : [[80], [80]])
      now += 10
      if (pending) first.resolve()
      await settle()
      expect(fixture.writes.length - before).toBe(2)
      now += 70
      if (pending) await vi.advanceTimersByTimeAsync(80)
      else tail.resolve()
      await settle()
      expect(contents(terminal).trim()).toBe(pending ? 'ABCDE' : 'ABCE')
      expect(fixture.writes.slice(before).map(bytes => new TextDecoder().decode(bytes))).toEqual(['A', middle, 'E'])
      expect(write).not.toHaveBeenCalled()
      expect(rendererPerformance.snapshot().terminals[0]!.liveDelivery.evictedBytes).toBe(0)
    })
  } finally {
    first.resolve(); tail.resolve()
    vi.useRealTimers()
  }
})

it.each(['ordinary', 'unclassified', 'client query'] as const)(
  'keeps the hidden batch decision for %s bytes admitted during a parser write', async kind => {
    const terminal = await ready(replay(''))
    await render(session, false)
    const held = holdWrite(terminal, 'A')
    const before = fixture.writes.length
    const start = performance.now()
    const clock = vi.spyOn(performance, 'now').mockReturnValue(start)
    try {
      await act(async () => {
        receive(output(0, 'A', noNativeQueries))
        await held.started
        clock.mockReturnValue(start + 60)
        const first = kind === 'client query' ? '\x1b[?6' : 'B'
        receive(output(1, first, kind === 'unclassified' ? undefined : noNativeQueries))
        receive(output(1 + first.length, kind === 'client query' ? 'nBC' : 'C', noNativeQueries))
      })
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
      const origin = Date.now()
      clock.mockImplementation(() => start + 60 + (Date.now() - origin))
      const advanceTo = (elapsed: number) => vi.advanceTimersByTimeAsync(origin + elapsed - Date.now())
      const turn = async () => {
        await yieldTerminalWork(undefined, 'hidden-live')
        await vi.advanceTimersByTimeAsync(1)
      }
      await act(async () => {
        await advanceTo(30)
        held.release()
        await turn()
        await turn()
        expect(contents(terminal).trim()).toBe(kind === 'unclassified' ? 'ABC' : 'A')
        if (kind !== 'unclassified') {
          // The original deadline survives both a late callback and a later packet.
          await advanceTo(60)
          receive(output(kind === 'client query' ? 8 : 3, 'D', noNativeQueries))
          await advanceTo(80)
          await turn()
        }
      })
      const tail = kind === 'unclassified' ? 'BC' : 'BCD'
      expect(contents(terminal).trim()).toBe('A' + tail)
      const query = kind === 'client query' ? '\x1b[?6n' : ''
      expect(fixture.writes.slice(before).map(bytes => new TextDecoder().decode(bytes))).toEqual(['A', query + tail])
      expect(write.mock.calls.map(([target, data, source]) => [target, data, source])).toEqual(query
        ? [[session.control, '\x1b[?1;2R', 'terminal-protocol']] : [])
    } finally {
      clock.mockRestore()
      vi.useRealTimers()
    }
  })

it.each(['reveal', 'document', 'retire', 'absent', 'unknown', 'owned', 'string', 'bytes', 'items'] as const)(
  'ends a hidden wait on %s without waiting for the cadence timer', async reason => {
    const terminal = await ready(replay(''))
    await render(session, false)
    const costs = () => rendererPerformance.snapshot().terminals[0]!
    const clock = vi.spyOn(performance, 'now').mockReturnValue(performance.now())
    await act(async () => {
      receive(output(0, 'A', noNativeQueries))
      await vi.waitFor(() => expect(costs().writes.live.completed).toBe(1))
    })
    const modes = '\x1b[?1h\x1b[?2004h'
    // Use real task turns but never advance the timer to the batch deadline.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const turn = async () => {
      await yieldTerminalWork(undefined, 'hidden-live')
      await vi.advanceTimersByTimeAsync(1)
    }
    try {
      await act(async () => {
        receive(output(1, modes, noNativeQueries))
        await turn()
        expect(costs().queuedItems).toBe(1)
        expect(terminal.modes.applicationCursorKeysMode).toBe(false)
      })
      const next = 1 + modes.length
      if (reason === 'reveal') await render()
      if (reason === 'retire') {
        await act(async () => root.render(null))
        await turn()
        expect(rendererPerformance.snapshot().terminals).toHaveLength(0)
        expect(terminal.modes.applicationCursorKeysMode).toBe(false)
        return
      }
      await act(async () => {
        if (reason === 'document') document.dispatchEvent(new Event('visibilitychange'))
        if (reason === 'absent') receive(output(next, 'B'))
        if (reason === 'unknown') receive(output(next, 'B', { ...noNativeQueries, queryEndBytes: null }))
        if (reason === 'owned') receive(output(next, '\x1b[5n', { ...noNativeQueries, queryEndBytes: [next + 4] }))
        if (reason === 'string') receive(output(next, background + '\x07', { ...nativeColors, cancelBytes: [next + background.length] }))
        if (reason === 'bytes') receive(output(next, new Uint8Array(64 * 1024), noNativeQueries))
        if (reason === 'items') {
          for (let i = 0; i < 4095; i++) receive(output(next + i, 'B', noNativeQueries))
        }
        await turn()
      })
      expect(terminal.modes.applicationCursorKeysMode).toBe(true)
      expect(terminal.modes.bracketedPasteMode).toBe(true)
      expect(costs().liveDelivery.evictedBytes).toBe(0)
      expect(write).not.toHaveBeenCalled()
      if (reason === 'reveal') {
        await act(async () => terminal.input('x', true))
        expect(write).toHaveBeenCalledExactlyOnceWith(session.control, 'x', 'user', expect.anything())
      }
      expect(fixture.terminals).toEqual([terminal])
      expect(attach).toHaveBeenCalledOnce()
    } finally {
      clock.mockRestore()
      vi.useRealTimers()
    }
  })

it.each([128,256])('admits %i real held-parser items with linear boundary work and preserves exact output and healthy input', async count => {
  const terminal = await ready(replay(repaint))
  const held = holdWrite(terminal,'HELD')
  await act(async()=>{receive(output(repaint.length,'HELD'));await held.started})
  fixture.boundaryReads = 0; fixture.composeCalls = 0
  await act(async()=>{
    for(let i=0;i<count;i++) receive(output(repaint.length+4+i,'Q'))
  })
  // This observes the actual production queue while the write callback holds its sole drain.
  // The old implementation rereads every old item on each admission (65,792 reads here).
  expect(fixture.boundaryReads).toBeGreaterThan(0)
  expect(fixture.boundaryReads).toBe(count*2)
  expect(fixture.composeCalls).toBe(0)
  await act(async()=>{held.release();await vi.waitFor(()=>expect(fixture.writes.at(-1)).toEqual(new TextEncoder().encode('Q'.repeat(count))))})
  expect(contents(terminal).replace(/\n/g,'')).toContain('Private screenHELD'+'Q'.repeat(count))
  expect(fixture.composeCalls).toBe(1)
  expect(fixture.terminals).toEqual([terminal])
  expect(recover).not.toHaveBeenCalled()
  await act(async()=>terminal.input('z'))
  expect(write).toHaveBeenCalledExactlyOnceWith(session.control,'z','user', {
    observerId: expect.any(String), source: 'user', sequence: expect.any(Number)
  })
})

it('drains overlaps received during a held write once and resumes at the first unseen byte', async () => {
  const terminal = await ready(replay(''))
  const held = holdWrite(terminal, 'ABCD')
  const before = fixture.writes.length
  await act(async () => {
    receive(output(0, 'ABCD'))
    await held.started
    receive(output(0, 'ABCD'))
    receive(output(2, 'CDEFG'))
    receive(output(5, 'FGHI'))
  })
  expect(contents(terminal).trim()).toBe('ABCD')
  await act(async () => {
    held.release()
    await vi.waitFor(() => expect(contents(terminal).trim()).toBe('ABCDEFGHI'))
    receive(output(7, 'HIJ'))
    await vi.waitFor(() => expect(contents(terminal).trim()).toBe('ABCDEFGHIJ'))
  })
  expect(Buffer.concat(fixture.writes.slice(before))).toEqual(Buffer.from('ABCDEFGHIJ'))
  expect(fixture.terminals).toEqual([terminal])
  expect(attach).toHaveBeenCalledTimes(1)
  expect(recover).not.toHaveBeenCalled()
})

it('composes a normal nonempty same-turn batch only once through the mounted consumer', async () => {
  const terminal=await ready(replay(repaint))
  fixture.composeCalls=0
  await act(async()=>{
    receive(output(repaint.length,'NORMAL'))
    receive(output(repaint.length+6,'-TAIL'))
    await vi.waitFor(()=>expect(contents(terminal)).toContain('Private screenNORMAL-TAIL'))
  })
  expect(fixture.composeCalls).toBe(1)
  expect(fixture.writes.at(-1)).toEqual(new TextEncoder().encode('NORMAL-TAIL'))
  expect(fixture.terminals).toEqual([terminal])
  expect(recover).not.toHaveBeenCalled()
})

it('reuses terminal task ports across sequential real live writes without changing bytes or input', async () => {
  const terminal = await ready(replay(repaint))
  const initialChannels = channels.length
  let text = '', cursor = repaint.length
  for (let index = 0; index < 6; index++) {
    const next = `M${index}`
    text += next
    await act(async () => {
      receive(output(cursor, next))
      await vi.waitFor(() => expect(contents(terminal)).toContain('Private screen' + text))
    })
    cursor += next.length
  }
  expect(channels.length - initialChannels).toBe(0)
  expect(fixture.writes.slice(-6).map(bytes => new TextDecoder().decode(bytes))).toEqual(
    Array.from({ length: 6 }, (_, index) => `M${index}`))
  expect(readTerminalViewObservation({ regionId: origin.regionId, sessionId: session.id,
    runId: session.control.run.runId })).toMatchObject({ liveReady: true })
  await act(async () => terminal.input('z'))
  expect(write).toHaveBeenCalledExactlyOnceWith(session.control, 'z', 'user', {
    observerId: expect.any(String), source: 'user', sequence: expect.any(Number)
  })
  expect(recover).not.toHaveBeenCalled()
})

it('projects live delivery from a mounted terminal through the Store and Main, then releases the reader', async () => {
  // Wire the two sides in memory. Only Electron transport and the OS memory sample are synthetic.
  let request: (value: DesktopControlRequest) => void
  let cancel: (value: DesktopControlCancellation) => void
  const bridge = new DesktopControlIpcBridge({
    isAvailable: () => true, sendRequest: value => request(value), sendCancellation: value => cancel(value)
  })
  const control = createRendererControlApi({
    onRequest(listener) { request = listener; return () => {} },
    onCancellation(listener) { cancel = listener; return () => {} },
    respond: response => { bridge.accept(response) }
  })
  vi.spyOn(api.control, 'onRequest').mockImplementation(control.onRequest)
  vi.spyOn(api, 'readRendererMemory').mockImplementation(() => rendererMemoryFixture(process.pid))
  const dispose = await useAppStore.getState().initialize()
  const read = async () => {
    const result = await observeRendererResources(bridge, () => ({ windowId: 1, webContentsId: 2, generation: 3 }),
      new AbortController().signal, () => process.pid)
    expect(result.data.performance).toBeDefined()
    return result.data.performance.terminals
  }
  try {
    const terminal = await ready(replay(''))
    await act(async () => {
      receive(output(0, 'A'))
      receive(output(1, 'B'))
      await vi.waitFor(() => expect(contents(terminal)).toContain('AB'))
    })
    expect(await read()).toMatchObject([{
      runId: session.control.run.runId, sessionId: session.id,
      liveDelivery: { events: 2, bytes: 2, peakQueuedItems: 2, peakQueuedBytes: 2, evictedBytes: 0,
        queueWait: { count: 1 }, compose: { count: 1 } },
      writes: { live: { completed: 1 } }
    }])
    await act(async () => root.render(null))
    expect(await read()).toEqual([])
  } finally {
    dispose()
    bridge.dispose()
  }
})
