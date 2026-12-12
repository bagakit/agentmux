const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from 'react'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRoot, type Root } from 'react-dom/client'
import type { Terminal as BrowserTerminal } from '@xterm/xterm'
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from 'vitest'
import type { AgentMuxClient } from '../../../packages/core/src/client'
import type { AgentMuxRunAttachment, AgentMuxTerminalContinuation } from '@agentmux/core'
import type { RuntimeEvent, AppConfig, SessionAttachResult, SessionSnapshot } from '../src/shared/contracts'
import { createWorkspaceLayout } from '@agentmux/layout'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { TerminalView } from '../src/renderer/src/components/TerminalView'
import type { TerminalSessionSource } from '../src/renderer/src/lib/terminal-session-source'
import { TERMINAL_REPLAY_BATCH_BYTES, yieldTerminalWork } from '@agentmux/client-ui/terminal/replay'
import { rendererPerformance } from '../src/renderer/src/lib/renderer-performance'
import { parseRendererPerformanceSnapshot } from '@agentmux/core/control'
import { checkpointTerminalViewReadings, readTerminalViewObservation } from '../src/renderer/src/lib/terminal-view-observation'
import { clientIncidentDispatcher } from '../src/renderer/src/lib/client-incident-recorder'
import { RuntimeController } from '../src/main/runtime-controller'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
vi.mock('react-resizable-panels', async () => {
  const { createRequire } = await import('node:module')
  return createRequire(import.meta.url)('../node_modules/react-resizable-panels/dist/react-resizable-panels.browser.development.cjs.js')
})

// Real public xterm parser/buffers/modes, TerminalView, Store and viewport synchronizer.
// DOM painting/addons and Runtime IPC transport are fixture boundaries. Root's Native gate
// separately owns the real PTY checkpoint/SDK and Chromium wheel delivery.
const fixture = vi.hoisted(() => ({
  terminals: [] as BrowserTerminal[],
  beforeCallback: null as (() => void) | null, holdCallbacks: false, callbacks: [] as Array<() => void>,
  focus: vi.fn(), writes: [] as Uint8Array[], grids: [] as Array<{cols:number;rows:number}>,
  keyHandler: null as ((event: KeyboardEvent) => boolean) | null,
  parserReplies: [] as string[],
  writeFacts: [] as Array<{ cols: number; rows: number; scrollback: number | undefined }>
}))
vi.mock('@xterm/xterm', async () => {
  const { Terminal } = await vi.importActual<typeof import('@xterm/xterm')>('@xterm/xterm')
  return { Terminal: class extends Terminal {
    element: HTMLElement | undefined = undefined
    constructor(options: ConstructorParameters<typeof Terminal>[0]) {
      super(options)
      fixture.terminals.push(this)
      this.onData(data => fixture.parserReplies.push(data))
    }
    open(root: HTMLElement) {
      this.element = document.createElement('div'); this.element.dataset.privateWheelSurface = 'true'; root.append(this.element)
    }
    write(data: string | Uint8Array, callback?: () => void) {
      fixture.writes.push(typeof data === 'string' ? new TextEncoder().encode(data) : data.slice())
      fixture.writeFacts.push({ cols: this.cols, rows: this.rows, scrollback: this.options.scrollback })
      super.write(data, () => {
        const complete = () => { fixture.beforeCallback?.(); callback?.() }
        if (fixture.holdCallbacks) fixture.callbacks.push(complete); else complete()
      })
    }
    resize(cols: number, rows: number) { fixture.grids.push({cols,rows}); super.resize(cols,rows) }
    refresh() {}
    focus() { fixture.focus() }
    onRender = () => ({ dispose() {} })
    onSelectionChange = () => ({ dispose() {} })
    getSelection() { return '' }
    hasSelection() { return false }
    registerLinkProvider() { return { dispose() {} } }
    attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean) {
      super.attachCustomKeyEventHandler(handler)
      fixture.keyHandler = handler
    }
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
let refreshObservation: (() => Promise<void>) | null = null
const releases: Array<() => void> = []
let configuration: AppConfig
let receive: (event: RuntimeEvent) => void = () => {}
function state(current: SessionSnapshot = session) {
  const tab = createWorkbenchTab(origin.tabId, { regionId: origin.regionId, kind: current.kind, phase: 'attached', workspaceId: origin.workspaceId, sessionId: current.id })
  useAppStore.setState({ sessions: [current], tabs: { [tab.id]: tab }, layouts: { workspace: createWorkspaceLayout(origin.tabGroupId, [tab.id]) },
    activeWorkspaceId: origin.workspaceId, config: configuration, closingWorkbenchViews: {}, regionCaretFocus: null, timelines: {},
    pendingAgentLaunches: {}, recoveryCandidates: [], runtimeOwnershipWarnings: [], viewModes: {}, agentNames: {} })
}
function replay(data: string, current: SessionSnapshot = session): SessionAttachResult {
  return { attachmentId: 'wheel-attachment', session: current, currentSize: { cols: 80, rows: 24 }, gap: null, terminal: { type: 'unknown', reason: 'origin_unknown' }, resizeRevision: 0,
    replay: [{ type: 'data', runId: current.control.run.runId, startByte: 0, endByte: data.length, dataBytes: new TextEncoder().encode(data) }] }
}
async function render(current: SessionSnapshot = session, visible = true, linkOrigin = origin, sessionSource?: TerminalSessionSource) {
  await act(async () => root.render(createElement(TerminalView, { session: current,
    interactiveResize: false, visible, autoFocus: false, ...(sessionSource ? { sessionSource } : {}), themeId: configuration.appearance.terminalTheme, linkOrigin,
    onObservationRefresh: (refresh: (() => Promise<void>) | null) => { refreshObservation = refresh } })))
}
async function ready(result: SessionAttachResult) {
  state(result.session); attach.mockResolvedValue(result); await render(result.session)
  await act(async () => await vi.waitFor(() => expect(readTerminalViewObservation({regionId: origin.regionId, sessionId: result.session.id, runId: result.session.control.run.runId})).toMatchObject({liveReady:true})))
  expect(fixture.terminals).toHaveLength(1); return fixture.terminals[0]!
}
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  fixture.beforeCallback = null; fixture.holdCallbacks = false; fixture.callbacks.length = 0
  fixture.keyHandler = null; fixture.parserReplies.length = 0
  fixture.terminals.length = 0; fixture.writes.length = 0; fixture.grids.length = 0; fixture.writeFacts.length = 0; fixture.focus.mockClear()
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


const fence = 10 * 1024 * 1024
const encoder = new TextEncoder()
function continuation(seed: string, tail = '', resizes: Extract<AgentMuxTerminalContinuation, {type:'basic-vt'}>['resizes'] = []): SessionAttachResult {
  const dataBytes = encoder.encode(tail)
  const endByte = fence + dataBytes.byteLength
  return {
    attachmentId:'wheel-attachment', session:{...session, latestOutputBytes:endByte},
    currentSize:resizes.at(-1)?.size ?? {cols:80,rows:24}, gap:null, resizeRevision:resizes.at(-1)?.resizeRevision ?? 3,
    terminal:{type:'basic-vt',checkpoint:{runId:session.control.run.runId,throughByte:fence,resizeRevision:3,size:{cols:80,rows:24},
      restoreSize:{cols:80,rows:24},restoreScrollbackRows:null,resizeAfterRestoreBytes:0,historyPolicy:{status:'observed',scrollbackRows:10_000}},
      restoreBytes:encoder.encode(seed),resizes},
    replay:dataBytes.length ? [{type:'data',runId:session.control.run.runId,startByte:fence,endByte,dataBytes}] : []
  }
}
function output(startByte: number, data: string): RuntimeEvent {
  const dataBytes = encoder.encode(data)
  return {type:'core',hostId:'local',event:{type:'terminal-output',agentSessionId:session.id,run:session.control.run,dataBytes,
    evidence:{source:'terminal-output',observedAt:1,outputByteRange:{startByte,endByte:startByte+dataBytes.byteLength}}}}
}
function resized(throughByte: number, resizeRevision: number, cols: number, rows: number): RuntimeEvent {
  return {type:'core',hostId:'local',event:{type:'terminal-resized',agentSessionId:session.id,run:session.control.run,throughByte,resizeRevision,cols,rows}}
}
function contents(terminal: BrowserTerminal) {
  const buffer = terminal.buffer.active
  return Array.from({length:buffer.length},(_,i)=>buffer.getLine(i)!.translateToString(true)).join('\n')
}

it('imports prefix and suffix at their distinct owner grids with temporary scrollback before live bytes and input continue', async () => {
  const prefix = '0123456789ABC\r\nfirst line\r\n', suffix = 'final-seed'
  const result = continuation(prefix + suffix)
  if (result.terminal.type !== 'basic-vt') throw new Error('Missing test checkpoint')
  result.terminal.checkpoint.restoreSize = { cols: 12, rows: 6 }
  result.terminal.checkpoint.restoreScrollbackRows = 31
  result.terminal.checkpoint.resizeAfterRestoreBytes = encoder.encode(prefix).length
  const terminal = await ready(result)
  expect(fixture.writeFacts.slice(0, 2)).toEqual([
    { cols: 12, rows: 6, scrollback: 31 }, { cols: 80, rows: 24, scrollback: 10_000 }
  ])
  expect(terminal.options.scrollback).toBe(10_000)
  const actual = await vi.importActual<typeof import('@xterm/xterm')>('@xterm/xterm')
  const reference = new actual.Terminal({ cols: 12, rows: 6, scrollback: 31 })
  try {
    await new Promise<void>(resolve => reference.write(prefix, resolve))
    reference.options.scrollback = 10_000
    reference.resize(80, 24)
    await new Promise<void>(resolve => reference.write(suffix, resolve))
    reference.options.scrollback = terminal.options.scrollback!
    expect(contents(terminal)).toBe(contents(reference))
    await delivered(output(fence, 'RAW'))
    expect(contents(terminal)).toContain('final-seedRAW')
    await act(async () => terminal.input('z'))
    expect(write).toHaveBeenCalledExactlyOnceWith(session.control, 'z', 'user', expect.objectContaining({ source: 'user' }))
  } finally { reference.dispose() }
})
async function delivered(event: RuntimeEvent) {
  await act(async () => { receive(event); await new Promise(resolve => setTimeout(resolve,25)) })
}

function sendLiveOutput(startByte = fence) {
  let cursor = startByte
  return async (...expectedWrites: string[]) => {
    const data = expectedWrites.join('')
    const start = fixture.writes.length
    const parsed = vi.fn()
    fixture.beforeCallback = parsed
    try {
      await act(async () => {
        receive(output(cursor, data))
        await vi.waitFor(() => expect(parsed).toHaveBeenCalledTimes(expectedWrites.length))
        expect(fixture.writes.slice(start)).toEqual(expectedWrites.map(part => encoder.encode(part)))
      })
    } finally {
      fixture.beforeCallback = null
    }
    cursor += encoder.encode(data).byteLength
  }
}

async function expectShiftEnter(bytes: string) {
  expect(write).not.toHaveBeenCalled()
  await act(async () => {
    const event = new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, cancelable: true })
    expect(fixture.keyHandler?.(event)).toBe(false)
  })
  expect(write).toHaveBeenCalledExactlyOnceWith(session.control, bytes, 'user', expect.objectContaining({ source: 'user' }))
  write.mockClear()
}

it('updates kitty input mode from split live commands and ignores ordinary text, string payloads, and queries', async () => {
  const terminal = await ready(continuation('seed\r\n'))
  const send = sendLiveOutput()
  await expectShiftEnter('\x1b\r')
  // One output event. The OSC and DCS terminators have separate parser scopes.
  await send('中 [>7u\x1b]0;title [>7u')
  await send('\x1b\\\x1bPqpayload [>7u', '\x1b\\\x1b[?')
  await send('u\x1b[?7u\x1b[>7:1u')
  expect(contents(terminal)).toContain('中 [>7u')
  expect(contents(terminal)).not.toContain('payload')
  await expectShiftEnter('\x1b\r')
  await send('\x1b[>7')
  await expectShiftEnter('\x1b\r')
  await send('u\x1b[?')
  await send('u\x1b[?0u')
  await expectShiftEnter('\x1b[13;2u')
  await send('\x1b[<u')
  await expectShiftEnter('\x1b\r')
  expect(fixture.parserReplies).toEqual([])
})

it('applies kitty input mode before the original parser write completion reaches TerminalView', async () => {
  await ready(continuation('seed'))
  fixture.holdCallbacks = true
  try {
    await act(async () => {
      receive(output(fence, '\x1b[>7u'))
      await vi.waitFor(() => expect(fixture.callbacks).toHaveLength(1))
    })
    await expectShiftEnter('\x1b[13;2u')
  } finally {
    await act(async () => {
      fixture.holdCallbacks = false
      for (const callback of fixture.callbacks.splice(0)) callback()
    })
  }
})

it('restores kitty input mode from checkpoint and tail, isolating the active buffer in a single parser batch', async () => {
  const result = continuation('\x1b[>1u\x1b[?u', '\x1b[=4;2u\x1b[?u')
  const terminal = await ready(result)
  const send = sendLiveOutput(result.session.latestOutputBytes)
  await expectShiftEnter('\x1b[13;2u')
  await send('\x1b[=1;3u')
  await expectShiftEnter('\x1b[13;2u') // Replay tail enabled bit 4 over the checkpoint's bit 1.
  await send('\x1b[?1049h\x1b[>2u\x1b[=2;3u\x1b[?1049l')
  expect(terminal.buffer.active.type).toBe('normal')
  await expectShiftEnter('\x1b[13;2u')
  await send('\x1b[?104')
  await send('9h')
  expect(terminal.buffer.active.type).toBe('alternate')
  await expectShiftEnter('\x1b\r')
  await send('\x1b[=2;2u\x1b')
  await expectShiftEnter('\x1b[13;2u')
  await send('cafter reset')
  expect(terminal.buffer.active.type).toBe('normal')
  expect(contents(terminal)).toContain('after reset')
  await expectShiftEnter('\x1b\r')
  await send('\x1b[?1049h')
  expect(terminal.buffer.active.type).toBe('alternate')
  await expectShiftEnter('\x1b\r')
  expect(fixture.parserReplies).toEqual([])
})

it('bounds the kitty input mode stack and clears flags when it becomes empty', async () => {
  const terminal = await ready(continuation('seed'))
  const send = sendLiveOutput()
  await send('\x1b[=4u\x1b[>u')
  await expectShiftEnter('\x1b\r')
  await send('\x1b[<0u') // The xterm parser exposes both an omitted count and an explicit 0 as zero.
  await expectShiftEnter('\x1b\r')
  await send('\x1b[>4u\x1b[>2u' + '\x1b[>1u'.repeat(13) + '\x1b[>16u\x1b[>8u')
  await expectShiftEnter('\x1b[13;2u')
  await send('\x1b[<15u')
  expect(terminal.modes.kittyKeyboardFlags).toBe(2)
  await expectShiftEnter('\x1b[13;2u')
  await send('\x1b[<u')
  await expectShiftEnter('\x1b\r')
  await send('\x1b[>4u\x1b[<1000u')
  await expectShiftEnter('\x1b\r')
})

it('keeps kitty flags isolated when a screen switch is repeated', async () => {
  const terminal = await ready(continuation('seed'))
  const send = sendLiveOutput()
  await send('\x1b[>1u\x1b[?1049h\x1b[?1049h')
  expect(terminal.buffer.active.type).toBe('alternate')
  await expectShiftEnter('\x1b\r')
  await send('\x1b[>2u\x1b[?1049l')
  expect(terminal.buffer.active.type).toBe('normal')
  await expectShiftEnter('\x1b[13;2u')
  await send('\x1b[=0u\x1b[?1049l\x1b[?1049h')
  expect(terminal.buffer.active.type).toBe('alternate')
  await expectShiftEnter('\x1b[13;2u')
})

it('reports ordinary writes by exact terminal instance, cause and real parser completion without retaining mutable counters', async () => {
  const seed = 'checkpoint seed\r\n', tail = 'history tail'
  const result = continuation(seed, tail)
  const terminal = await ready(result)
  const read = () => parseRendererPerformanceSnapshot(rendererPerformance.snapshot()).terminals.find(row => row.runId === session.control.run.runId)!
  const initial = read()
  expect(initial).toMatchObject({ hostId: session.control.hostId, sessionId: session.id, regionId: origin.regionId,
    writes: { checkpoint: { started: 1, completed: 1, bytes: encoder.encode(seed).length, stringCodeUnits: 0, callbackWall: { count: 1 } },
      history: { started: 1, completed: 1, bytes: encoder.encode(tail).length, callbackWall: { count: 1 } },
      live: { started: 0, completed: 0, bytes: 0, callbackWall: { count: 0 } } } })
  expect(initial.instanceId).toBeGreaterThan(0)
  fixture.holdCallbacks = true
  await act(async () => { receive(output(result.session.latestOutputBytes, 'ordinary')); await vi.waitFor(() => expect(fixture.callbacks).toHaveLength(1)) })
  expect(read().writes.live).toMatchObject({ started: 1, completed: 0, bytes: 8, callbackWall: { count: 0 } })
  await act(async () => { fixture.holdCallbacks = false; fixture.callbacks.splice(0).forEach(callback => callback()); await vi.waitFor(() => expect(read().writes.live.completed).toBe(1)) })
  const completed = read()
  expect(completed.writes.live.callbackWall.count).toBe(1)
  expect(completed.writes.live.callbackWall.totalMs).toBeGreaterThan(0)
  expect(completed.writes.live.callbackWall.maxMs).toBe(completed.writes.live.callbackWall.totalMs)
  completed.writes.live.started = 999
  completed.writes.live.callbackWall.count = 999
  expect(read().writes.live).toMatchObject({ started: 1, completed: 1, callbackWall: { count: 1 } })
  await render(result.session, false)
  await delivered(output(result.session.latestOutputBytes + 8, ' hidden'))
  expect(read()).toMatchObject({ visible: false, instanceId: initial.instanceId, writes: { live: { started: 2, completed: 2, bytes: 15 } } })
  expect(contents(terminal)).toContain('history tailordinary hidden')
  expect(initial.writes.live).toMatchObject({ started: 0, completed: 0, bytes: 0 })
  const second = { ...session, id: 'second-agent', hostId: 'second-host', control: { ...session.control, hostId: 'second-host', agentSessionId: 'second-core-session', run: { runId: 'second-run' } } }
  state(second); attach.mockResolvedValue(replay('second', second)); await render(second)
  await act(async () => await vi.waitFor(() => expect(rendererPerformance.snapshot().terminals.find(row => row.runId === 'second-run')?.liveReady).toBe(true)))
  const replaced = parseRendererPerformanceSnapshot(rendererPerformance.snapshot()).terminals
  expect(replaced.some(row => row.instanceId === initial.instanceId)).toBe(false)
  const secondRow = replaced.find(row => row.runId === 'second-run')!
  expect(secondRow.hostId).toBe('second-host'); expect(secondRow.sessionId).toBe('second-core-session')
  expect(secondRow.instanceId).toBeGreaterThan(initial.instanceId)
  expect(secondRow.writes).toMatchObject({ history: { started: 1, completed: 1, bytes: 6 }, live: { started: 0, completed: 0 } })
  expect(recover).not.toHaveBeenCalled()
})

it('restores both buffers and declared mouse modes from an independent seed after raw prefix eviction', async () => {
  const history = Array.from({length:45},(_,i)=>'normal-'+i+'\r\n').join('')
  const result = continuation(history+'\x1b[?1049h\x1b[?1000h\x1b[?1006h\x1b[?2004h\x1b[1;1Halternate-restored')
  const terminal = await ready(result)
  expect(terminal.buffer.active.type).toBe('alternate')
  expect(terminal.modes.mouseTrackingMode).toBe('vt200')
  expect(terminal.modes.bracketedPasteMode).toBe(true)
  expect(contents(terminal)).toContain('alternate-restored')
  expect(terminal.buffer.normal.length).toBeGreaterThan(terminal.rows)
  expect(terminal.buffer.normal.getLine(0)!.translateToString(true)).toBe('normal-0')
  expect(write).not.toHaveBeenCalled()
  await delivered(output(fence,'\x1b[?1049l'))
  expect(terminal.buffer.active.type).toBe('normal')
  expect(contents(terminal)).toContain('normal-44')
  await act(async () => terminal.input('z'))
  expect(write).toHaveBeenCalledExactlyOnceWith(session.control,'z','user', expect.objectContaining({ source: 'user' }))
  expect(attach).toHaveBeenCalledExactlyOnceWith(session.control, 0, { kind: 'terminal-read' })
})

it('parses original tail and every same-byte resize at the checkpoint source grid', async () => {
  const result = continuation('start', 'ABCDEFGHIJKLMNOP', [
    {throughByte:fence+8,resizeRevision:4,size:{cols:4,rows:24}},
    {throughByte:fence+8,resizeRevision:5,size:{cols:80,rows:24}}
  ])
  const terminal = await ready(result)
  expect(fixture.grids.slice(0,3)).toEqual([{cols:80,rows:24},{cols:4,rows:24},{cols:80,rows:24}])
  // xterm owns shrink/expand reflow, including any lost cells. Compare with an uninterrupted
  // public parser at the same real byte fences rather than inventing a screen-layout expectation.
  const actual = await vi.importActual<typeof import('@xterm/xterm')>('@xterm/xterm')
  const reference = new actual.Terminal({ cols:80,rows:24,scrollback:5000 })
  try {
    await new Promise<void>(resolve=>reference.write('startABCDEFGH',resolve))
    reference.resize(4,24); reference.resize(80,24)
    await new Promise<void>(resolve=>reference.write('IJKLMNOP',resolve))
    expect(contents(terminal).trim().length).toBeGreaterThan(0)
    expect(contents(terminal)).toBe(contents(reference))
    expect(terminal.buffer.active.cursorX).toBe(reference.buffer.active.cursorX)
  } finally { reference.dispose() }
  expect([terminal.cols,terminal.rows]).toEqual([80,24])
  expect(write).not.toHaveBeenCalled()
})

it('uses the raw checkpoint fence rather than seed length and skips snapshot-covered live geometry', async () => {
  let release!: (value: SessionAttachResult) => void
  attach.mockReturnValue(new Promise(resolve => { release=resolve }))
  const result = continuation('seed-screen')
  state(result.session); await render(result.session)
  await act(async () => {
    receive(output(fence-4,'OLD!NEW'))
    receive(resized(fence,2,20,10))
    release(result)
  })
  await act(async () => await vi.waitFor(()=>expect(readTerminalViewObservation({regionId:origin.regionId,sessionId:session.id,runId:session.control.run.runId})).toMatchObject({liveReady:true})))
  const terminal=fixture.terminals[0]!
  await act(async()=>await vi.waitFor(()=>expect(contents(terminal)).toContain('seed-screenNEW')))
  expect(contents(terminal)).not.toContain('OLD!')
  expect(fixture.grids).not.toContainEqual({cols:20,rows:10})
  expect(write).not.toHaveBeenCalled()
  await act(async () => {
    receive(resized(fence+3,4,40,24))
    receive(resized(fence+3,5,80,24))
    await vi.waitFor(()=>expect(fixture.grids.slice(-2)).toEqual([{cols:40,rows:24},{cols:80,rows:24}]))
  })
  expect(container.textContent).not.toContain('Restoring terminal state')
})

it.each(['unknown','unavailable'] as const)('keeps %s continuation visible and a healthy Run usable without invented modes', async type => {
  const result=replay('retained-current-screen')
  result.terminal={type,reason:type==='unknown'?'origin_unknown':'checkpoint_too_large'}
  result.session={...session,latestOutputBytes:result.replay[0]!.endByte}
  const terminal=await ready(result)
  expect(container.textContent).toContain('Restoring terminal state')
  expect(container.textContent).toContain('Live input remains available')
  expect(contents(terminal)).toContain('retained-current-screen')
  expect(terminal.buffer.active.type).toBe('normal')
  expect(terminal.modes.mouseTrackingMode).toBe('none')
  await act(async () => terminal.input('z'))
  expect(write).toHaveBeenCalledExactlyOnceWith(session.control,'z','user', expect.objectContaining({ source: 'user' }))
  expect(recover).not.toHaveBeenCalled()
})

it('keeps unknown replay geometry distinct from a confirmed repaint of the original live Run', async () => {
  const result = replay('RETAINED', { ...session, latestOutputBytes: 8 })
  result.currentSize = null
  const resize = vi.mocked(api.sessions.resize).mockImplementation(async (_attachment, cols, rows) => ({ cols, rows }))
  const terminal = await ready(result)
  await vi.waitFor(() => expect(resize.mock.calls.slice(-2)).toEqual([
    [result.attachmentId, 80, 23], [result.attachmentId, 80, 24]
  ]))
  expect(container.textContent).toContain('Confirming replay geometry')
  expect(container.textContent).toContain('Retained output may have an incorrect layout because its size is unknown.')
  expect(container.textContent).toContain('Resize the pane to retry')
  expect(container.textContent).not.toContain('Synchronizing terminal size')
  expect(contents(terminal)).toContain('RETAINED')
  await act(async () => terminal.input('z'))
  expect(write).toHaveBeenCalledExactlyOnceWith(session.control, 'z', 'user', expect.objectContaining({ source: 'user' }))
  vi.spyOn(api.sessions, 'refresh').mockResolvedValue(result.session)
  const refresh = vi.spyOn(api.sessions, 'refreshAttachment').mockResolvedValue({ ...result, currentSize: { cols: 80, rows: 24 }, replay: [] })
  await act(async () => { await refreshObservation!() })
  expect(refresh).toHaveBeenCalledExactlyOnceWith(session.control, result.attachmentId, 8)
  expect(container.textContent).not.toContain('Confirming replay geometry')
  await delivered(output(8, '-LIVE'))
  expect(contents(terminal)).toContain('RETAINED-LIVE')
  expect(attach).toHaveBeenCalledOnce()
  expect(recover).not.toHaveBeenCalled()
})

it.each(['empty', 'checkpoint'])('does not report unknown replay geometry when current size is absent (%s)', async kind => {
  const result = kind === 'empty' ? { ...replay(''), replay: [] } : continuation('RESTORED')
  const terminal = await ready({ ...result, currentSize: null })
  expect(container.textContent).not.toContain('Confirming replay geometry')
  await delivered(output(result.session.latestOutputBytes, 'LIVE'))
  expect(contents(terminal)).toContain(kind === 'empty' ? 'LIVE' : 'RESTOREDLIVE')
})

it('waits for replay before resizing and clears the size warning only after the same attachment confirms a retry', async () => {
  const result = continuation('VISIBLE')
  let confirm!: (size: { cols: number; rows: number }) => void
  const retry = new Promise<{ cols: number; rows: number }>(resolve => { confirm = resolve })
  const resize = vi.mocked(api.sessions.resize).mockRejectedValueOnce(Error('Size unconfirmed')).mockReturnValueOnce(retry)
  fixture.holdCallbacks = true
  state(result.session)
  attach.mockResolvedValue(result)
  await render(result.session)
  await act(async () => { await vi.waitFor(() => expect(fixture.callbacks).toHaveLength(1)) })
  expect(resize).not.toHaveBeenCalled()
  fixture.holdCallbacks = false
  await act(async () => {
    fixture.callbacks.shift()!()
    await vi.waitFor(() => expect(resize).toHaveBeenCalledTimes(2))
  })
  expect(resize.mock.calls).toEqual([[result.attachmentId, 80, 24], [result.attachmentId, 80, 24]])
  expect(container.textContent).toContain('Synchronizing terminal size')
  expect(container.textContent).toContain('The terminal remains available, but the Runtime has not confirmed the requested screen size.')
  expect(container.textContent).toContain('Resize the pane or return to this tab to retry.')
  expect(container.textContent).not.toContain('Confirming replay geometry')
  const terminal = fixture.terminals[0]!
  await act(async () => terminal.input('x'))
  expect(write).toHaveBeenCalledExactlyOnceWith(session.control, 'x', 'user', expect.objectContaining({ source: 'user' }))
  await act(async () => confirm({ cols: 80, rows: 24 }))
  expect(container.textContent).not.toContain('Synchronizing terminal size')
  await delivered(output(fence, '-LIVE'))
  expect(contents(terminal)).toContain('VISIBLE-LIVE')
  expect(attach).toHaveBeenCalledExactlyOnceWith(session.control, 0, { kind: 'terminal-read' })
  expect(recover).not.toHaveBeenCalled()
})

it('bounds synthetic parser writes without advancing the original byte cursor or inspecting input extensions', async () => {
  const seed='\x1b[>1u'+' '.repeat(TERMINAL_REPLAY_BATCH_BYTES+100)+'\x1b[1;1Hseed-tail'
  const terminal=await ready(continuation(seed))
  expect(fixture.writes.length).toBeGreaterThan(1)
  expect(Math.max(...fixture.writes.map(part=>part.byteLength))).toBeLessThanOrEqual(TERMINAL_REPLAY_BATCH_BYTES)
  expect(fixture.writes.reduce((sum,part)=>sum+part.length,0)).toBe(encoder.encode(seed).length)
  expect(write).not.toHaveBeenCalled()
  await delivered(output(fence,'RAW'))
  expect(contents(terminal)).toContain('seed-tailRAW')
  await act(async () => terminal.input('z'))
  expect(write).toHaveBeenCalledExactlyOnceWith(session.control,'z','user', expect.objectContaining({ source: 'user' }))
})

it('shows a lost live geometry ordering proof without blocking the same Run input', async () => {
  const terminal=await ready(continuation('live'))
  await delivered(resized(fence,5,80,24))
  expect(container.textContent).toContain('source gap')
  await act(async () => terminal.input('z'))
  expect(write).toHaveBeenCalledExactlyOnceWith(session.control,'z','user', expect.objectContaining({ source: 'user' }))
  expect(recover).not.toHaveBeenCalled()
})

function snapshot(result: SessionAttachResult): RuntimeEvent {
  const run: AgentMuxRunAttachment['run'] = {nativeService:null,runId:session.control.run.runId,kind:'agent',providerId:'codex',executorId:'codex',
    agentSessionId:session.id,workspacePath:session.workspacePath,pid:123,state:'running',
    cols:result.currentSize?.cols ?? null,rows:result.currentSize?.rows ?? null,observedAt:2,
    latestOutputBytes:result.session.latestOutputBytes,acceptedInputBytes:0}
  return {type:'core',hostId:session.hostId,event:{type:'terminal-snapshot',agentSessionId:session.id,afterByte:fence,run,
    terminal:result.terminal,replay:result.replay,gap:result.gap,resizeRevision:result.resizeRevision}}
}
function holdWrite(terminal: BrowserTerminal, marker: string) {
  let release: () => void = () => {}
  let landed!: () => void
  const started = new Promise<void>(resolve => {landed=resolve})
  const original=terminal.write.bind(terminal)
  const spy=vi.spyOn(terminal,'write').mockImplementation((data, callback) => {
    const text=typeof data==='string' ? data : new TextDecoder().decode(data)
    if (text!==marker) { original(data,callback); return }
    original(data,()=>{release=()=>callback?.(); landed()})
  })
  releases.push(()=>{release();spy.mockRestore()})
  return {started, release:()=>release()}
}

it('retains the existing drain after a held write, reports a newer checkpoint gap and keeps later live bytes', async () => {
  const terminal=await ready(continuation('old-canvas'))
  const held=holdWrite(terminal,'HELD')
  await act(async()=>{receive(output(fence,'HELD'));await held.started})
  const first=continuation('\x1bcobsolete-seed');
  if(first.terminal.type==='basic-vt') first.terminal.checkpoint.throughByte=fence+100
  first.session={...session,latestOutputBytes:fence+100}
  const latest=continuation('\x1bclatest-seed','TAIL',[
    {throughByte:fence+200,resizeRevision:4,size:{cols:40,rows:24}},
    {throughByte:fence+200,resizeRevision:5,size:{cols:80,rows:24}}])
  if(latest.terminal.type==='basic-vt') latest.terminal.checkpoint.throughByte=fence+200
  latest.replay=latest.replay.map(chunk=>({...chunk,startByte:fence+200,endByte:fence+204}))
  latest.session={...session,latestOutputBytes:fence+204}
  await act(async()=>{
    receive(snapshot(first)); receive(output(fence+204,'FUTURE')); receive(snapshot(latest))
    receive(resized(fence+100,4,20,10))
    expect(new TextDecoder().decode(Uint8Array.from(fixture.writes.flatMap(bytes=>[...bytes])))).not.toContain('latest-seed')
    held.release()
    await vi.waitFor(()=>expect(contents(terminal)).toContain('old-canvasHELDFUTURE'))
  })
  expect(fixture.terminals).toEqual([terminal])
  expect(fixture.writes.map(bytes=>new TextDecoder().decode(bytes))).toEqual(['old-canvas','HELD','FUTURE'])
  expect(contents(terminal)).not.toContain('obsolete-seed')
  expect(fixture.grids).not.toContainEqual({cols:40,rows:24})
  expect(fixture.grids).not.toContainEqual({cols:20,rows:10})
  expect(attach).toHaveBeenCalledTimes(1)
  expect(recover).not.toHaveBeenCalled()
  expect(container.textContent).toContain('existing display may be incomplete')
})

it('keeps healthy raw input available during a held reconnect suffix and suppresses its OSC side effects', async () => {
  const terminal=await ready(continuation('original'))
  const tail='held-tail\x1b]10;?\x07'
  const held=holdWrite(terminal,tail)
  await act(async()=>{receive(snapshot(continuation('\x1bcnew-canvas',tail)));await held.started})
  expect(readTerminalViewObservation({regionId:origin.regionId,sessionId:session.id,runId:session.control.run.runId}))
    .toMatchObject({liveReady:true,acceptsInput:true})
  await act(async()=>terminal.input('z'))
  expect(write).toHaveBeenCalledExactlyOnceWith(session.control,'z','user', expect.objectContaining({ source: 'user' }))
  await act(async()=>{held.release();await vi.waitFor(()=>expect(contents(terminal)).toContain('originalheld-tail'))})
  expect(contents(terminal)).not.toContain('new-canvas')
  expect(write).toHaveBeenCalledTimes(1)
  expect(fixture.terminals).toEqual([terminal])
})

it.each(['unknown','unavailable'] as const)('keeps the canvas on %s reconnect, skips uncertain historical geometry and resumes real new output', async type => {
  const terminal=await ready(continuation('keep-canvas'))
  const uncertain=replay('UNCERTAIN-HISTORICAL-TAIL')
  uncertain.replay=uncertain.replay.map(chunk=>({...chunk,startByte:fence,endByte:fence+chunk.dataBytes.length}))
  uncertain.session={...session,latestOutputBytes:uncertain.replay[0]!.endByte}
  uncertain.terminal={type,reason:type==='unknown'?'origin_unknown':'source_gap'}
  uncertain.currentSize={cols:60,rows:24};uncertain.resizeRevision=8
  const replaySpy=vi.spyOn(api.sessions,'replay')
  await delivered(snapshot(uncertain))
  expect(contents(terminal)).toContain('keep-canvas')
  expect(contents(terminal)).not.toContain('UNCERTAIN-HISTORICAL-TAIL')
  expect([terminal.cols,terminal.rows]).toEqual([60,24])
  expect(container.textContent).toContain('existing display may be incomplete')
  await delivered(output(uncertain.session.latestOutputBytes,'NEW-LIVE'))
  expect(contents(terminal)).toContain('keep-canvasNEW-LIVE')
  expect(container.textContent).toContain('existing display may be incomplete')
  expect(replaySpy).not.toHaveBeenCalled()
  expect(write).not.toHaveBeenCalled()
  await act(async()=>terminal.input('z'))
  expect(write).toHaveBeenCalledExactlyOnceWith(session.control,'z','user', expect.objectContaining({ source: 'user' }))
  const known=continuation('\x1bcproven-canvas')
  if(known.terminal.type==='basic-vt') known.terminal.checkpoint.throughByte=uncertain.session.latestOutputBytes+8
  known.session={...session,latestOutputBytes:uncertain.session.latestOutputBytes+8}
  await delivered(snapshot(known))
  expect(contents(terminal)).toContain('keep-canvasNEW-LIVE')
  expect(contents(terminal)).not.toContain('proven-canvas')
  expect(container.textContent).toContain('existing display may be incomplete')
  expect(fixture.terminals).toEqual([terminal])
  expect(recover).not.toHaveBeenCalled()
})

it('uses an empty unknown snapshot processing fence without historical backfill or redraw, while new output and input stay usable', async () => {
  const terminal=await ready(continuation('unchanged'))
  const unknown=replay(''); unknown.terminal={type:'unknown',reason:'origin_unknown'}
  unknown.session={...session,latestOutputBytes:fence+500};unknown.resizeRevision=9
  const replaySpy=vi.spyOn(api.sessions,'replay')
  const resizeCalls=vi.mocked(api.sessions.resize).mock.calls.length
  await delivered(snapshot(unknown))
  await delivered(output(fence+500,'REAL-NEW'))
  expect(contents(terminal)).toContain('unchangedREAL-NEW')
  expect(container.textContent).toContain('existing display may be incomplete')
  expect(replaySpy).not.toHaveBeenCalled()
  expect(api.sessions.resize).toHaveBeenCalledTimes(resizeCalls)
  expect(write).not.toHaveBeenCalled()
  await act(async()=>terminal.input('z'))
  expect(write).toHaveBeenCalledExactlyOnceWith(session.control,'z','user', expect.objectContaining({ source: 'user' }))
})

it('reports an invalid reconnect checkpoint without closing healthy input or retrying unproven history', async () => {
  const terminal=await ready(continuation('initial'))
  const invalid=continuation('\x1bcreceived-but-unproven')
  invalid.session={...session,latestOutputBytes:fence+500}
  const warning=vi.spyOn(console,'warn').mockImplementation(()=>{})
  const replaySpy=vi.spyOn(api.sessions,'replay')
  await delivered(snapshot(invalid))
  expect(contents(terminal)).toContain('initial')
  expect(contents(terminal)).not.toContain('received-but-unproven')
  expect(container.textContent).toContain('could not validate the terminal checkpoint')
  expect(container.textContent).toContain('existing display may be incomplete')
  expect(warning).toHaveBeenCalledTimes(1)
  await delivered(output(fence+500,'LIVE-AFTER-FAILURE'))
  expect(contents(terminal)).toContain('LIVE-AFTER-FAILURE')
  expect(replaySpy).not.toHaveBeenCalled()
  expect(container.textContent).toContain('existing display may be incomplete')
  await act(async()=>terminal.input('z'))
  expect(write).toHaveBeenCalledExactlyOnceWith(session.control,'z','user', expect.objectContaining({ source: 'user' }))
  expect(fixture.terminals).toEqual([terminal])
  expect(recover).not.toHaveBeenCalled()
})


it('preserves the same history reading line through ordered row shrink and growth, while latest keeps following', async () => {
  const history = Array.from({ length: 600 }, (_, i) => `ROW${String(i).padStart(3, '0')}\r\n`).join('')
  const terminal = await ready(continuation(history))
  const populated = () => {
    const buffer = terminal.buffer.active
    const lines = Array.from({ length: buffer.length }, (_, i) => buffer.getLine(i)!.translateToString(true))
    while (lines.at(-1) === '') lines.pop()
    return lines
  }
  const before = populated()
  expect(before).toEqual(Array.from({ length: 600 }, (_, i) => `ROW${String(i).padStart(3, '0')}`))
  await act(async () => terminal.scrollToLine(300))
  expect(terminal.buffer.active.viewportY).toBe(300)
  await delivered(resized(fence, 4, 80, 9))
  expect(terminal.rows).toBe(9)
  expect(terminal.buffer.active.baseY).toBe(terminal.buffer.active.length - terminal.rows)
  expect(terminal.buffer.active.viewportY).toBe(300)
  expect(terminal.buffer.active.getLine(terminal.buffer.active.viewportY)!.translateToString(true)).toBe('ROW300')
  expect(populated()).toEqual(before)
  await delivered(resized(fence, 5, 80, 24))
  expect(terminal.rows).toBe(24)
  expect(terminal.buffer.active.viewportY).toBe(300)
  expect(populated()).toEqual(before)
  await act(async () => terminal.scrollToBottom())
  await delivered(resized(fence, 6, 80, 9))
  expect(terminal.buffer.active.viewportY).toBe(terminal.buffer.active.baseY)
  await delivered(resized(fence, 7, 80, 24))
  expect(terminal.buffer.active.viewportY).toBe(terminal.buffer.active.baseY)
  expect(populated()).toEqual(before)
  expect(write).not.toHaveBeenCalled()
  expect(attach).toHaveBeenCalledExactlyOnceWith(session.control, 0, { kind: 'terminal-read' })
})


it('tracks retained reading and selection coordinates when a full normal buffer trims during row resize', async () => {
  const history = Array.from({ length: 11000 }, (_, i) => `LONG${String(i).padStart(4, '0')}\r\n`).join('')
  const terminal = await ready(continuation(history))
  expect(terminal.buffer.active.length).toBe(10024)
  expect(terminal.markers).toEqual([])
  await act(async () => terminal.scrollToLine(300))
  const anchor = terminal.buffer.active.getLine(300)!.translateToString(true)
  expect(anchor).toBe('LONG1277')
  await render(session, false)
  vi.spyOn(terminal, 'getSelectionSnapshot').mockReturnValue({ mode: 'normal', selectAll: false, anchor: { x: 0, y: 300 }, active: { x: 8, y: 300 } })
  // open() omits DOM SelectionService; only selection API delivery is a fixture boundary.
  // The public parser, markers, trim and reading viewport remain real.
  const selected = vi.spyOn(terminal, 'restoreSelection').mockImplementation(() => {})
  await delivered(resized(fence, 4, 80, 9))
  expect(terminal.rows).toBe(9)
  expect(terminal.buffer.active.length).toBe(10009)
  expect(terminal.buffer.active.viewportY).toBe(285)
  expect(terminal.buffer.active.getLine(terminal.buffer.active.viewportY)!.translateToString(true)).toBe(anchor)
  expect(selected).toHaveBeenCalledExactlyOnceWith({ mode: 'normal', selectAll: false, anchor: { x: 0, y: 285 }, active: { x: 8, y: 285 } })
  await render(session, true)
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)) })
  expect(terminal.buffer.active.getLine(terminal.buffer.active.viewportY)!.translateToString(true)).toBe(anchor)
  expect(terminal.markers).toEqual([])
  expect(write).not.toHaveBeenCalled()
})

it('keeps the tracked reading line when a successful observation refresh applies a full-buffer row resize', async () => {
  const history = Array.from({ length: 11000 }, (_, i) => `LONG${String(i).padStart(4, '0')}\r\n`).join('')
  const terminal = await ready(continuation(history))
  expect(terminal.buffer.active.length).toBe(10024)
  await act(async () => terminal.scrollToLine(300))
  expect(terminal.buffer.active.getLine(300)!.translateToString(true)).toBe('LONG1277')
  vi.spyOn(api.sessions, 'refresh').mockResolvedValue({ ...session, latestOutputBytes: fence })
  const refresh = vi.spyOn(api.sessions, 'refreshAttachment').mockResolvedValue(continuation('\x1bc', '', [
    { throughByte: fence, resizeRevision: 4, size: { cols: 80, rows: 9 } }
  ]))
  expect(refreshObservation).toBeTypeOf('function')
  await act(async () => { await refreshObservation!() })
  expect(refresh).toHaveBeenCalledExactlyOnceWith(session.control, 'wheel-attachment', fence)
  expect(terminal.rows).toBe(9)
  expect(terminal.buffer.active.viewportY).toBe(285)
  expect(terminal.buffer.active.getLine(285)!.translateToString(true)).toBe('LONG1277')
  expect(terminal.markers).toEqual([])
  expect(write).not.toHaveBeenCalled()
  expect(attach).toHaveBeenCalledExactlyOnceWith(session.control, 0, { kind: 'terminal-read' })
})


it('actual mounted checkpoint, history and live parser writers retain explicit cause, units and begin owner', async () => {
  let mono = performance.now() + 1
  vi.spyOn(performance, 'now').mockImplementation(() => mono)
  fixture.beforeCallback = () => { mono += 80 }
  const observed = vi.spyOn(rendererPerformance, 'terminalWrite')
  const result = continuation('checkpoint-seed', 'replayed-tail')
  if (result.terminal.type !== 'basic-vt') throw new Error('Expected checkpoint fixture')
  result.terminal.checkpoint.resizeAfterRestoreBytes = 5
  const terminal = await ready(result)
  await delivered(output(fence + 'replayed-tail'.length, 'LIVE'))
  const calls = observed.mock.calls
  expect(calls.length).toBeGreaterThanOrEqual(4)
  expect(calls.map(call => call[5])).toEqual(['checkpoint', 'checkpoint', 'history', 'live'])
  const instanceId = calls[0]![3].instanceId
  expect(instanceId).toBeGreaterThan(0)
  expect(calls[0]![3]).toEqual({ hostId: 'local', sessionId: session.control.agentSessionId,
    runId: session.control.run.runId, instanceId })
  for (const call of calls) {
    expect(call[3]).toBe(calls[0]![3])
    expect(call[4]).toBe(origin.regionId)
  }
  const recorded = rendererPerformance.snapshot().slowEvents.filter(event => event.terminal?.instanceId === instanceId)
  expect(recorded.length).toBeGreaterThanOrEqual(4)
  expect(recorded.map(event => event.terminal!.cause)).toEqual(['checkpoint', 'checkpoint', 'history', 'live'])
  expect(recorded.every(event => event.terminal!.payload.unit === 'bytes')).toBe(true)
  expect(recorded.at(-1)!.terminal!.payload.length).toBe(4)
  expect(contents(terminal)).toContain('checkpoint-seedreplayed-tailLIVE')
  expect(write).not.toHaveBeenCalled(); expect(recover).not.toHaveBeenCalled()
})

it('actual pending parser completion keeps its begin Region/Run and a replacement or remount gets a fresh recorder serial', async () => {
  let mono = performance.now() + 1
  vi.spyOn(performance, 'now').mockImplementation(() => mono)
  fixture.beforeCallback = () => { mono += 80 }
  const observed = vi.spyOn(rendererPerformance, 'terminalWrite')
  await ready(continuation('seed'))
  const originalInstance = observed.mock.calls[0]![3].instanceId
  fixture.holdCallbacks = true
  await act(async () => { receive(output(fence, 'PENDING')); await vi.waitFor(() => expect(fixture.callbacks).toHaveLength(1)) })
  const nextOrigin = { ...origin, regionId: 'replacement-region' }
  await render(session, false, nextOrigin)
  fixture.holdCallbacks = false
  const replacement = { ...session, control: { ...session.control, run: { runId: 'replacement-run' } } }
  attach.mockResolvedValue(replay('replacement', replacement))
  state(replacement)
  await render(replacement, false, nextOrigin)
  await act(async () => { await vi.waitFor(() => expect(observed.mock.calls.some(call => call[3].runId === 'replacement-run')).toBe(true)) })
  await act(async () => { mono += 100; fixture.callbacks.splice(0).forEach(done => done()); await Promise.resolve() })
  const late = observed.mock.calls.find(call => new TextDecoder().decode(call[1] as Uint8Array) === 'PENDING')!
  expect(late).toBeDefined()
  expect(late[0]).toBe(true)
  expect(late.slice(3)).toEqual([{ hostId: 'local', sessionId: session.control.agentSessionId, runId: 'wheel-run', instanceId: originalInstance }, origin.regionId, 'live'])
  expect(rendererPerformance.snapshot().slowEvents.find(event => event.terminal?.instanceId === originalInstance
    && event.terminal.cause === 'live')).toMatchObject({ detail: 'visible', terminal: { runId: 'wheel-run', regionId: origin.regionId } })
  const replacementInstance = observed.mock.calls.find(call => call[3].runId === 'replacement-run')![3].instanceId
  expect(replacementInstance).toBeGreaterThan(originalInstance)
  await act(async () => root.render(null))
  await render(replacement, false, nextOrigin)
  await act(async () => { await vi.waitFor(() => expect(observed.mock.calls.some(call => call[3].instanceId > replacementInstance)).toBe(true)) })
  expect(write).not.toHaveBeenCalled(); expect(recover).not.toHaveBeenCalled()
})


it('actual retained backfill writer reports history and preserves the original continuous byte cursor', async () => {
  let mono = performance.now() + 1
  vi.spyOn(performance, 'now').mockImplementation(() => mono)
  fixture.beforeCallback = () => { mono += 80 }
  const observed = vi.spyOn(rendererPerformance, 'terminalWrite')
  const terminal = await ready(continuation('seed'))
  const instance = observed.mock.calls[0]![3].instanceId
  const history = encoder.encode('GAP')
  const read = vi.spyOn(api.sessions, 'replay').mockResolvedValue({ replay: [{ type: 'data', runId: 'wheel-run', startByte: fence, endByte: fence + 3, dataBytes: history }], gap: null })
  await delivered(output(fence + 3, 'LIVE'))
  expect(read).toHaveBeenCalledExactlyOnceWith('wheel-attachment', fence, fence + history.length)
  expect(contents(terminal)).toContain('seedGAPLIVE')
  expect(observed.mock.calls.filter(call => call[3].instanceId === instance).map(call => call[5])).toEqual(['checkpoint', 'history', 'live'])
  expect(write).not.toHaveBeenCalled(); expect(recover).not.toHaveBeenCalled()
})

it.each([['normal', null], ['alternate', null], ['normal', 6000], ['alternate', 6000]] as const)('retained seed prefix stays readable after restore in %s with policy %s', async (mode, restoreRows) => {
  const seed = Array.from({length:6000},(_,i)=>`ORIGINAL-${String(i).padStart(4,'0')}\r\n`).join('')
    + (mode==='alternate'?'\x1b[?1049h\x1b[1;1HALTERNATE-ORIGINAL':'')
  const result=continuation(seed)
  if(result.terminal.type!=='basic-vt')throw Error('Original ABI fixture needs a checkpoint')
  result.terminal.checkpoint.restoreScrollbackRows=restoreRows
  result.terminal.checkpoint.historyPolicy={status:'observed',scrollbackRows:7331}
  const terminal=await ready(result)
  expect(terminal.buffer.normal.getLine(0)?.translateToString(true),'Original imported normal history prefix is retained').toBe('ORIGINAL-0000')
  expect(terminal.options.scrollback).toBe(7331)
  expect(attach).toHaveBeenCalledExactlyOnceWith(session.control, 0, { kind: 'terminal-read' })
  expect(write).not.toHaveBeenCalled()
})

it.each(['unavailable', 'absent'] as const)('keeps %s policy observation separate from a byte Gap, preserves input and refreshes the same original history', async observation => {
  const seed='\x1bc'+Array.from({length:6000},(_,i)=>`ORIGINAL-${String(i).padStart(4,'0')}\r\n`).join('')
  const result=continuation(seed)
  if(result.terminal.type!=='basic-vt')throw Error('Expected original checkpoint')
  if(observation==='absent') delete result.terminal.checkpoint.historyPolicy
  else result.terminal.checkpoint.historyPolicy={status:'unavailable',message:'Original policy read was cancelled'}
  const terminal=await ready(result)
  expect(fixture.writes).toEqual([])
  expect(container.textContent).toContain('Confirming the original terminal history policy')
  expect(container.textContent).not.toContain('Runtime reported a history gap')
  await delivered(output(fence,'LIVE'))
  expect(contents(terminal)).toContain('LIVE')
  await act(async()=>terminal.input('z'))
  expect(write).toHaveBeenCalledExactlyOnceWith(session.control,'z','user',expect.objectContaining({source:'user'}))
  vi.spyOn(api.sessions,'refresh').mockResolvedValue({...session,latestOutputBytes:fence+4})
  const refreshed=vi.spyOn(api.sessions,'refreshAttachment').mockResolvedValue(continuation(seed,'LIVE'))
  await act(async()=>{await refreshObservation!()})
  expect(refreshed).toHaveBeenCalledExactlyOnceWith(session.control,'wheel-attachment',fence+4)
  expect(fixture.terminals).toEqual([terminal])
  expect(terminal.buffer.normal.getLine(0)?.translateToString(true)).toBe('ORIGINAL-0000')
  expect(contents(terminal).match(/LIVE/g)).toHaveLength(1)
  expect(container.textContent).not.toContain('Confirming the original terminal history policy')
  expect(recover).not.toHaveBeenCalled()
})

it('keeps input when the real xterm cannot represent the checkpoint grid', async () => {
  const result = continuation('\x1bcA')
  if (result.terminal.type !== 'basic-vt') throw Error('Expected original checkpoint')
  result.currentSize = result.terminal.checkpoint.size = result.terminal.checkpoint.restoreSize = { cols: 1, rows: 4 }
  const terminal = await ready(result)
  expect(terminal.cols).toBe(2)
  expect(container.textContent).toContain('Cell positions are unconfirmed')
  await delivered(resized(fence, 4, 12, 4))
  await delivered(output(fence, 'B'))
  expect(contents(terminal)).toContain('AB')
  expect(container.textContent).toContain('Cell positions are unconfirmed')
  await act(async () => terminal.input('z'))
  expect(write).toHaveBeenCalledExactlyOnceWith(session.control, 'z', 'user', expect.objectContaining({ source: 'user' }))
})

it.each(['same', 'skipped'])('keeps live OSC continuity only at the same unreadable checkpoint cursor (%s)', async cut => {
  const copied = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const partial = '\x1b]52;c;YQ==\x1b'
  const tail = partial + (cut === 'skipped' ? '!' : '')
  const unreadable = (text: string) => {
    const value = continuation('unused seed', text)
    if (value.terminal.type !== 'basic-vt') throw Error('Expected original checkpoint')
    value.terminal.checkpoint.historyPolicy = { status: 'unavailable', message: 'Policy read interrupted' }
    return value
  }
  const terminal = await ready(unreadable(''))
  await act(async () => {
    receive(output(fence, partial))
    await vi.waitFor(() => expect(rendererPerformance.snapshot().terminals[0]?.writes.live.completed).toBe(1))
  })
  expect(copied).not.toHaveBeenCalled()
  await act(async () => {
    receive(snapshot(unreadable(tail)))
    receive(output(fence + tail.length, '\\\x1b]52;c;Yg==\x07Tail'))
    await vi.waitFor(() => expect(contents(terminal)).toContain('Tail'))
  })
  expect(copied.mock.calls).toEqual(cut === 'same' ? [['a'], ['b']] : [['b']])
})

it('reports the handoff cut separately from the first xterm raw-byte receipt', async () => {
  const reports = vi.spyOn(clientIncidentDispatcher(), 'send').mockImplementation(() => {})
  const initial = continuation('unused seed')
  if (initial.terminal.type !== 'basic-vt') throw Error('Expected original checkpoint')
  initial.terminal.checkpoint.historyPolicy = { status: 'unavailable', message: 'Original read was cancelled' }
  const terminal = await ready(initial)
  vi.spyOn(api.sessions, 'refresh').mockResolvedValue({ ...session, latestOutputBytes: fence })
  const refresh = vi.spyOn(api.sessions, 'refreshAttachment').mockResolvedValue(initial)
  await act(async () => { await refreshObservation!() })
  const requested = () => reports.mock.calls.map(([report]) => report).reverse().find(report => report.stage === 'refresh-requested')
  expect(requested()?.metadata).toMatchObject({ latestOutputBytes: fence, cursorBytes: fence })
  expect(requested()?.metadata).not.toHaveProperty('parserAppliedBytes')

  await delivered(output(fence, 'LIVE'))
  expect(contents(terminal)).toContain('LIVE')
  await act(async () => { await refreshObservation!() })
  expect(refresh).toHaveBeenLastCalledWith(session.control, 'wheel-attachment', fence + 4)
  expect(requested()?.metadata).toMatchObject({ latestOutputBytes: fence + 4, cursorBytes: fence + 4, parserAppliedBytes: fence + 4 })
})

for (const [query, response] of [['\x1b[5n', '\x1b[0n'], ['\x1b[6n', '\x1b[1;6R']] as const) {
  it.each(['live', 'history', 'missing-prefix', 'discontinuous'] as const)(
    'merges %s output under refresh without changing the origin of ' + JSON.stringify(query), async origin => {
      const terminal = await ready(continuation('seed'))
      const before = fixture.writes.length
      const first = 'A'
      const fragment = origin === 'discontinuous' ? '\x1b[' : ''
      const absent = origin === 'missing-prefix' ? '\x1b[5n' : origin === 'discontinuous' ? '!' : ''
      const suffix = (origin === 'discontinuous' ? '5n\x1b[1;6H' : '') + query + 'Q'
      const throughByte = fence + first.length
      const start = throughByte + fragment.length + absent.length
      const result = continuation('seed', first + fragment + absent + suffix, [
        { throughByte, resizeRevision: 4, size: { cols: 72, rows: 24 } }
      ])
      vi.spyOn(api.sessions, 'refresh').mockResolvedValue(result.session)
      const replay = vi.spyOn(api.sessions, 'replay').mockResolvedValue(origin === 'discontinuous'
        ? { gap: { requestedAfterByte: throughByte + fragment.length, firstAvailableByte: start }, replay: [] }
        : { gap: null, replay: result.replay })
      let reply!: (value: SessionAttachResult) => void
      const refresh = vi.spyOn(api.sessions, 'refreshAttachment').mockReturnValue(new Promise(resolve => { reply = resolve }))
      fixture.holdCallbacks = true
      try {
        await act(async () => {
          const done = refreshObservation!()
          await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce())
          receive(output(fence, first))
          await vi.waitFor(() => expect(fixture.callbacks).toHaveLength(1))
          receive(resized(throughByte, 4, 72, 24))
          if (fragment) receive(output(throughByte, fragment))
          if (origin !== 'history') {
            receive(output(start, suffix.slice(0, 2)))
            receive(output(start + 2, suffix.slice(2)))
          }
          reply(result)
          await yieldTerminalWork()
          terminal.input(response)
          fixture.holdCallbacks = false
          fixture.callbacks.shift()!()
          await done
          await vi.waitFor(() => expect(contents(terminal)).toContain('seedAQ'))
        })
        expect(terminal.cols).toBe(72)
        expect(fixture.terminals).toEqual([terminal])
        expect(write.mock.calls.map(([, data, source]) => [data, source])).toEqual([
          [response, 'user'], ...(origin === 'history' ? [] : [[response, 'terminal-protocol']])
        ])
        expect(replay).toHaveBeenCalledTimes(absent ? 1 : 0)
        if (origin !== 'discontinuous') {
          expect(Buffer.concat(fixture.writes.slice(before)).toString()).toBe(first + absent + suffix)
        }
      } finally {
        fixture.holdCallbacks = false
        await act(async () => {
          fixture.callbacks.splice(0).forEach(callback => callback())
          reply(result)
          await yieldTerminalWork()
        })
      }
    })
}

it.each([1, 1024])('refreshes the original terminal with %i later output events still arriving', async laterEvents => {
  const terminal = await ready(continuation('seed'))
  const writesBefore = fixture.writes.length
  const first = 'FIRST '
  const accepted = 'ACCEPTED '
  const whileReading = '\x1b[5nLIVE '
  const afterAccepted = fence + first.length + accepted.length
  const afterReading = afterAccepted + whileReading.length
  const resize = { throughByte: afterAccepted, resizeRevision: 4, size: { cols: 81, rows: 24 } }
  const result = continuation('seed', first + accepted + whileReading, [resize])
  const metadata = vi.spyOn(api.sessions, 'refresh').mockResolvedValue(result.session)
  const replay = vi.spyOn(api.sessions, 'replay')
  let reply!: (value: SessionAttachResult) => void
  const response = new Promise<SessionAttachResult>(resolve => { reply = resolve })
  releases.push(() => reply(result))
  const refresh = vi.spyOn(api.sessions, 'refreshAttachment').mockReturnValue(response)
  const waitForWrite = () => vi.waitFor(() => expect(fixture.callbacks).toHaveLength(1))
  let completed = false
  fixture.holdCallbacks = true
  try {
    await act(async () => {
      receive(output(fence, first))
      await waitForWrite()
      receive(output(fence + first.length, accepted))
      receive(resized(afterAccepted, 4, 81, 24))
      void refreshObservation!().then(() => { completed = true })
      receive(output(afterAccepted, whileReading))
      await yieldTerminalWork()
      expect(refresh).not.toHaveBeenCalled()
      fixture.callbacks.shift()!()
      await waitForWrite()
      expect(refresh).not.toHaveBeenCalled()
      fixture.callbacks.shift()!()
      await vi.waitFor(() => expect(refresh).toHaveBeenCalledExactlyOnceWith(session.control, 'wheel-attachment', afterAccepted))
      await waitForWrite()
    })
    expect(terminal.cols).toBe(81)
    expect(write).toHaveBeenCalledExactlyOnceWith(session.control, '\x1b[0n', 'terminal-protocol', expect.anything())
    expect(completed).toBe(false)

    await act(async () => {
      for (let index = 0; index < laterEvents; index += 1) receive(output(afterReading + index, 'x'))
      reply(result)
      await yieldTerminalWork()
      fixture.callbacks.shift()!()
      await vi.waitFor(() => expect(completed).toBe(true))
      await waitForWrite()
    })
    expect(fixture.writes.slice(writesBefore).map(data => new TextDecoder().decode(data)))
      .toEqual([first, accepted, whileReading, 'x'.repeat(laterEvents)])
    expect(replay).not.toHaveBeenCalled()
    expect(metadata).toHaveBeenCalledWith(session.control)
    expect(fixture.terminals).toEqual([terminal])
    expect(attach).toHaveBeenCalledOnce()
    expect(recover).not.toHaveBeenCalled()
    expect(contents(terminal)).toContain('seedFIRST ACCEPTED LIVE ')
  } finally {
    fixture.holdCallbacks = false
    await act(async () => {
      fixture.callbacks.splice(0).forEach(complete => complete())
      reply(result)
      await yieldTerminalWork()
    })
  }
})

it('retains the imported normal prefix when the suffix parser fails, then recovers the same attachment explicitly', async () => {
  const prefix='\x1bc'+Array.from({length:6000},(_,i)=>`ORIGINAL-${String(i).padStart(4,'0')}\r\n`).join('')
  const result=continuation(prefix+'suffix')
  if(result.terminal.type!=='basic-vt')throw Error('Expected original checkpoint')
  result.terminal.checkpoint.restoreScrollbackRows=6000
  result.terminal.checkpoint.resizeAfterRestoreBytes=encoder.encode(prefix).length
  let failedWrite:MockInstance<BrowserTerminal['write']>|undefined
  fixture.beforeCallback=()=>{fixture.beforeCallback=null;failedWrite=vi.spyOn(fixture.terminals[0]!,'write').mockImplementation(()=>{throw Error('Original suffix parser failed')})}
  state(result.session);attach.mockResolvedValue(result);await render(result.session)
  await act(async()=>{await vi.waitFor(()=>expect(container.textContent).toContain('Original suffix parser failed'))})
  const terminal=fixture.terminals[0]!
  expect(terminal.buffer.normal.getLine(0)?.translateToString(true)).toBe('ORIGINAL-0000')
  expect(terminal.buffer.normal.length).toBe(6001)
  expect(terminal.options.scrollback).toBe(10_000)
  failedWrite!.mockRestore()
  vi.spyOn(api.sessions,'refresh').mockResolvedValue({...session,latestOutputBytes:fence})
  const refreshed=vi.spyOn(api.sessions,'refreshAttachment').mockResolvedValue(result)
  await act(async()=>{await refreshObservation!()})
  expect(refreshed).toHaveBeenCalledExactlyOnceWith(session.control,'wheel-attachment',0)
  expect(terminal.buffer.normal.getLine(0)?.translateToString(true)).toBe('ORIGINAL-0000')
  expect(contents(terminal)).toContain('suffix')
  expect(fixture.terminals).toEqual([terminal])
  expect(recover).not.toHaveBeenCalled()
})

it('cancels the View after actual prefix parsing without clipping its normal buffer, and reattaches the same original', async () => {
  const prefix='\x1bc'+Array.from({length:6000},(_,i)=>`ORIGINAL-${String(i).padStart(4,'0')}\r\n`).join('')
  const result=continuation(prefix+'suffix')
  if(result.terminal.type!=='basic-vt')throw Error('Expected original checkpoint')
  result.terminal.checkpoint.restoreScrollbackRows=6000
  result.terminal.checkpoint.resizeAfterRestoreBytes=encoder.encode(prefix).length
  fixture.holdCallbacks=true
  state(result.session);attach.mockResolvedValue(result);await render(result.session)
  await act(async()=>{await vi.waitFor(()=>expect(fixture.callbacks).toHaveLength(1))})
  const cancelled=fixture.terminals[0]!
  expect(cancelled.buffer.normal.getLine(0)?.translateToString(true)).toBe('ORIGINAL-0000')
  await act(async()=>root.render(null))
  await act(async()=>{fixture.holdCallbacks=false;fixture.callbacks.splice(0).forEach(complete=>complete());await Promise.resolve()})
  expect(cancelled.buffer.normal.length).toBe(6001)
  expect(cancelled.buffer.normal.getLine(0)?.translateToString(true)).toBe('ORIGINAL-0000')
  expect(cancelled.options.scrollback).toBe(10_000)
  await render(result.session)
  await act(async()=>{await vi.waitFor(()=>expect(readTerminalViewObservation({regionId:origin.regionId,sessionId:session.id,runId:session.control.run.runId})).toMatchObject({liveReady:true}))})
  expect(attach.mock.calls).toEqual([
    [session.control, 0, { kind: 'terminal-read' }],
    [session.control, 0, { kind: 'terminal-read' }]
  ])
  expect(fixture.terminals[1]!.buffer.normal.getLine(0)?.translateToString(true)).toBe('ORIGINAL-0000')
  expect(write).not.toHaveBeenCalled();expect(recover).not.toHaveBeenCalled()
})

it.each(['unavailable', 'absent'] as const)('continues an already authoritative canvas from original tail bytes when optional policy is %s', async observation => {
  const terminal=await ready(continuation('original-canvas'))
  const refresh=continuation('\x1bcPOISON-REPLACEMENT','TAIL')
  if(refresh.terminal.type!=='basic-vt')throw Error('Expected original checkpoint')
  if(observation==='absent') delete refresh.terminal.checkpoint.historyPolicy
  else refresh.terminal.checkpoint.historyPolicy={status:'unavailable',message:'This optional policy reader failed'}
  vi.spyOn(api.sessions,'refresh').mockResolvedValue({...session,latestOutputBytes:fence+4})
  vi.spyOn(api.sessions,'refreshAttachment').mockResolvedValue(refresh)
  await act(async()=>{await refreshObservation!()})
  expect(contents(terminal)).toContain('original-canvasTAIL')
  expect(contents(terminal)).not.toContain('POISON-REPLACEMENT')
  expect(fixture.terminals).toEqual([terminal])
  expect(container.textContent).toContain('Confirming the original terminal history policy')
  expect(recover).not.toHaveBeenCalled()
  await act(async()=>terminal.input('z'))
  expect(write).toHaveBeenCalledExactlyOnceWith(session.control,'z','user',expect.objectContaining({source:'user'}))
})

it('releases unused local default capacity to the current owner policy without clipping actual normal history', async () => {
  const result=continuation('\x1bcORIGINAL')
  if(result.terminal.type!=='basic-vt')throw Error('Expected original checkpoint')
  result.terminal.checkpoint.historyPolicy={status:'observed',scrollbackRows:7}
  const terminal=await ready(result)
  expect(terminal.options.scrollback).toBe(7)
  expect(contents(terminal)).toContain('ORIGINAL')
})

async function memberAttachment(core: AgentMuxClient, agentSessionId: string, data: string) {
  const subject = await core.runtimeSubject({ kind: 'agent-session', agentSessionId })
  if (subject.kind !== 'agent') throw Error('Expected the original Agent')
  const dataBytes = encoder.encode(data)
  const attachment: AgentMuxRunAttachment = {
    run: { ...subject.run, latestOutputBytes: dataBytes.length }, gap: null, resizeRevision: 0,
    terminal: { type: 'unknown', reason: 'origin_unknown' },
    replay: [{ type: 'data', runId: subject.run.runId, startByte: 0, endByte: dataBytes.length, data, dataBytes }]
  }
  return attachment
}

async function memberTerminal(core: AgentMuxClient, agentSessionId: string, data: string) {
  // Native resolution is isolated. Hosted attachment still reads the exact durable Session from Core.
  vi.spyOn(core.metadata, 'resolveRaw').mockImplementation(async id => {
    const original = await core.readAgentSession(id)
    if (!original) throw Error('Expected the original durable Session')
    return original
  })
  vi.spyOn(core, 'resizeAgent').mockImplementation(async (_id, run, cols, rows) => ({ ...run, cols, rows }))
  return vi.spyOn(core, 'refreshRunAttachment').mockResolvedValue(await memberAttachment(core, agentSessionId, data))
}

it('an explicit member source runs the real Terminal reader through original Core and trusted Main without observer-local IO',async()=>{
  const { createSpaceSessionsFixture } = await import('../../../packages/core/test/helpers/space-session-fixture')
  const { DEFAULT_CONFIG } = await import('../src/main/config-store')
  const { spaceMountTransport } = await import('./helpers/space-mount-fixture')
  const { spaceMemberTerminalSource } = await import('../src/renderer/src/lib/space-member-terminal')
  const cleanup:Array<()=>unknown|Promise<unknown>>=[]
  try {
    const f=await createSpaceSessionsFixture(cleanup),sid='original-scoped-terminal'
    const original=await f.d.put(sid),admitted=await f.admit('D-in-B',f.d.owner.runtimeId,sid,'scoped-terminal-creation')
    const nativeReader = await memberTerminal(f.d.core, sid, 'source-D-only\r\n')
    const nativeRelease=vi.spyOn(f.d.core,'releaseRunAttachment').mockResolvedValue()
    const nativeWrite=vi.spyOn(f.d.core,'writeAgent').mockResolvedValue({runId:original.run.runId,appliedByteRange:{startByte:0,endByte:4},acceptedThroughByte:4})
    const carrier={forwardRpc:f.b.rpc.call.bind(f.b.rpc),subscribeRpc:f.b.rpc.subscribe.bind(f.b.rpc)}
    const main=spaceMountTransport(cleanup,[{id:'source-b-carrier',carrier}],structuredClone(DEFAULT_CONFIG))
    const listeners=new Set<(event:RuntimeEvent)=>void>()
    const surface=await main.api.member({hostId:'source-b-carrier',target:{reference:f.reference,regionId:admitted.address.regionId,runtimeId:f.d.owner.runtimeId,agentSessionId:sid,expectedRun:original.run}},event=>{if(event.type==='runtime')listeners.forEach(listener=>listener(event.event))})
    cleanup.push(()=>surface.dispose())
    const current=await surface.call('read',{})
    if(current.kind!=='agent')throw Error('Expected the original Agent snapshot')
    const source=spaceMemberTerminalSource(surface,{reference:f.reference,regionId:admitted.address.regionId,runtimeId:f.d.owner.runtimeId,agentSessionId:sid,expectedRun:original.run},listener=>{listeners.add(listener);return()=>{listeners.delete(listener)}})
    const before=useAppStore.getState(),localDetach=vi.mocked(api.sessions.detach)
    attach.mockClear();write.mockClear();localDetach.mockClear()
    await render(current,true,origin,source)
    await act(async()=>{await vi.waitFor(()=>expect(fixture.terminals).toHaveLength(1));await vi.waitFor(()=>expect(contents(fixture.terminals[0]!)).toContain('source-D-only'))})
    fixture.terminals[0]!.input('ping')
    await vi.waitFor(()=>expect(nativeWrite).toHaveBeenCalledTimes(1))
    expect(nativeWrite.mock.calls[0]![0]).toMatchObject({agentSessionId:sid,expectedRun:original.run,data:'ping'})
    const openExternal=vi.spyOn(api.ui,'openExternal').mockResolvedValue()
    const activate=fixture.terminals[0]!.options.linkHandler?.activate
    if(!activate)throw Error('Expected the actual original Terminal link handler')
    const range={start:{x:1,y:1},end:{x:5,y:1}}
    await act(async()=>activate(new MouseEvent('mouseup',{button:0}),'https://example.test/original-public',range))
    expect(openExternal).toHaveBeenCalledExactlyOnceWith('https://example.test/original-public')
    for(const url of ['http://localhost:3000','http://LOCALHOST.:3000','http://127.42.0.1:3000','http://127.1:3000','http://0x7f000001:3000','http://2130706433:3000','http://[::1]:3000','http://[0:0:0:0:0:0:0:1]:3000','http://[::ffff:127.2.3.4]:3000']){
      await act(async()=>activate(new MouseEvent('mouseup',{button:0}),url,range))
      expect(openExternal).toHaveBeenCalledTimes(1)
    }
    expect(useAppStore.getState().error).toContain('original Agent device')
    const openObject=vi.spyOn(api.ui,'openObjectLink').mockResolvedValue()
    for(const uri of ['amux://agent/same-id','amux://capsule/same-id','amux://host/original-node/agent/same-id']){
      await act(async()=>activate(new MouseEvent('mouseup',{button:0}),uri,range))
      expect(openObject).not.toHaveBeenCalled()
    }
    for(const uri of ['amux://host/original-node/agent/same-id?runtime=exact-D-runtime','amux://host/original-node/capsule/same-id?runtime=exact-D-runtime']){
      await act(async()=>activate(new MouseEvent('mouseup',{button:0}),uri,range))
      expect(openObject).toHaveBeenLastCalledWith(uri)
    }
    expect(openObject).toHaveBeenCalledTimes(2)

    const wrong={...current, id:'another-visible-view', control:{...current.control,agentSessionId:'other-visible-sid',run:{runId:'other-visible-run'}}}
    for(const control of [{...current.control,hostId:'another-visible-host'},{...current.control,agentSessionId:'another-visible-sid'},{...current.control,run:{runId:'another-visible-run'}}])
      await expect(source.sessions.write(control,'must-not-reach-D','user')).rejects.toThrow('another original Session or Run')
    expect(nativeWrite).toHaveBeenCalledTimes(1)
    await render(wrong,true,origin,source)
    await act(async()=>{await vi.waitFor(()=>expect(container.textContent).toContain('another original Session or Run'))})
    fixture.terminals.at(-1)!.input('wrong')
    await act(async()=>{await Promise.resolve()})
    expect(nativeWrite).toHaveBeenCalledTimes(1)
    await expect(source.sessions.attach(wrong.control,0)).rejects.toThrow('another original Session or Run')
    await expect(source.sessions.refreshAttachment(wrong.control,null,0)).rejects.toThrow('another original Session or Run')
    await expect(source.sessions.paste(wrong.control,'bad','bad')).rejects.toThrow('another original Session or Run')
    await expect(source.refresh(wrong.control)).rejects.toThrow('another original Session or Run')
    expect(()=>source.sessions.onEvent(()=>{},wrong.control)).toThrow('another original Session or Run')
    await source.sessions.write(current.control,'ping','user')
    expect(nativeWrite).toHaveBeenCalledTimes(2)

    expect(nativeReader).toHaveBeenCalledExactlyOnceWith(original.run, 0, 'terminal')
    expect(attach).not.toHaveBeenCalled();expect(write).not.toHaveBeenCalled()
    expect(useAppStore.getState().sessions).toBe(before.sessions)
    await act(async()=>root.render(null))
    await vi.waitFor(()=>expect(nativeRelease).toHaveBeenCalledTimes(1))
    const reading = { kind: 'terminal-read' as const, position: {
      seedId: '00000000-0000-4000-8000-000000000001', throughByte: 3, resizeRevision: 0
    } }
    const retry = await source.sessions.refreshAttachment(current.control, null, 0, reading)
    expect(nativeReader).toHaveBeenLastCalledWith(original.run, 0, reading)
    await source.sessions.detach(retry.attachmentId)
    await vi.waitFor(() => expect(nativeRelease).toHaveBeenCalledTimes(2))
    expect(localDetach).not.toHaveBeenCalled();expect(listeners.size).toBe(0)
  }finally{for(const close of cleanup.reverse())await close()}
})

it('the mounted Agent workface consumes the real member handle for original Terminal and rich Composer without joining observer Sessions',async()=>{
  const {createSpaceSessionsFixture}=await import('../../../packages/core/test/helpers/space-session-fixture')
  const {DEFAULT_CONFIG}=await import('../src/main/config-store')
  const {spaceMountTransport}=await import('./helpers/space-mount-fixture')
  const {MountedSpaceAgent}=await import('../src/renderer/src/components/MountedSpaceAgent')
  const {DesktopClientUiProvider}=await import('../src/renderer/src/components/DesktopClientUiProvider')
  const {spaceMountKey}=await import('../src/shared/space-mount')
  const store=await import('../src/renderer/src/store')
  const cleanup:Array<()=>unknown|Promise<unknown>>=[]
  try{
    const f=await createSpaceSessionsFixture(cleanup),sid='original-visible-member'
    const original=await f.d.put(sid),admitted=await f.admit('D-in-B',f.d.owner.runtimeId,sid,'visible-member-creation')
    const tabId=admitted.address.tabId,zoneId=admitted.address.zoneId;if(!zoneId)throw Error('Expected original admitted Zone');if(!tabId)throw Error('Expected original admitted Tab')
    await memberTerminal(f.d.core, sid, 'The original D terminal\r\n')
    const release=vi.spyOn(f.d.core,'releaseRunAttachment').mockResolvedValue()
    const bytes=vi.spyOn(f.d.core,'writeAgent').mockResolvedValue({runId:original.run.runId,appliedByteRange:null,acceptedThroughByte:1})
    const prompt=vi.spyOn(f.d.core,'submitAgentPrompt')
    // Fail only this member's update stream. Fixed reads and terminal IO use the original carrier.
    const subscribeRpc: typeof f.b.rpc.subscribe = async (method, params, handlers) => {
      if (method === 'space.member.watch' && 'call' in params && params.call.method === 'runtime.events')
        throw new Error('Private session updates unavailable')
      return f.b.rpc.subscribe(method, params, handlers)
    }
    const main=spaceMountTransport(cleanup,[{id:'original-B-carrier',carrier:{forwardRpc:f.b.rpc.call.bind(f.b.rpc),subscribeRpc}}],structuredClone(DEFAULT_CONFIG))
    let memberToken:unknown
    const originalMemberOpen=main.handlers.get('spaceMounts:member')!
    main.handlers.set('spaceMounts:member',(event,...args)=>{memberToken=args[0];return originalMemberOpen(event,...args)})
    vi.spyOn(api.spaceMounts,'member').mockImplementation(main.api.member)
    const target={hostId:'original-B-carrier',target:{reference:f.reference,regionId:admitted.address.regionId,runtimeId:f.d.owner.runtimeId,agentSessionId:sid,expectedRun:original.run,expectedAdmission:{kind:'creation' as const,operationId:'visible-member-creation'}}}
    const runtime=Object.assign(Object.create(RuntimeController.prototype),{hosts:new Map([['original-B-carrier',{client:{forwardRpc:f.b.rpc.call.bind(f.b.rpc),subscribeRpc:f.b.rpc.subscribe.bind(f.b.rpc)}}]]),hostOperations:new Map(),hostReconfigurationReservations:new Set()}) as RuntimeController
    vi.spyOn(api.sessions,'submitPrompt').mockImplementation((route,text,operationId,condition,choice,human,note,channel,_continuation,_pmo,_dispatch,capture,images)=>runtime.submitPrompt(route,text,operationId,condition,undefined,choice,human,note,channel,capture,images))
    vi.spyOn(api.sessions,'inspectInput').mockImplementation((route,input)=>runtime.inspectInput(route,input))
    cleanup.push(await useAppStore.getState().initialize())
    useAppStore.getState().mountSpace({hostId:target.hostId,reference:f.reference,zoneId,workspaceId:'original-b-project'})
    useAppStore.getState().setAgentComposerDraft(JSON.stringify([target.target.runtimeId, sid]),'Original visible rich message')
    const checkpoint=vi.spyOn(store,'checkpointMountedSpaceInputs').mockResolvedValue()
    const sessions=useAppStore.getState().sessions
    const view=(visible:boolean)=><DesktopClientUiProvider><MountedSpaceAgent target={target} visible={visible} active={visible} sourceTabId={tabId}/></DesktopClientUiProvider>
    await act(async()=>root.render(view(true)))
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(container.querySelector('.composer-send')).not.toBeNull()
      expect(fixture.terminals, container.textContent ?? '').toHaveLength(1)
      expect(contents(fixture.terminals[0]!)).toContain('The original D terminal')
      expect(container.textContent).toContain('Private session updates unavailable')
    })
    fixture.terminals[0]!.input('x');await vi.waitFor(()=>expect(bytes).toHaveBeenCalledOnce())
    await act(async()=>container.querySelector<HTMLButtonElement>('.composer-send')!.click())
    await vi.waitFor(()=>expect(prompt).toHaveBeenCalledOnce())
    expect(prompt.mock.calls[0]![0]).toMatchObject({agentSessionId:sid,expectedRun:original.run,prompt:'Original visible rich message'})
    expect(checkpoint).not.toHaveBeenCalled();expect(useAppStore.getState().sessions).toBe(sessions)
    expect(attach).not.toHaveBeenCalled();expect(write).not.toHaveBeenCalled()
    expect(container.textContent).not.toContain('Stop Agent');expect(container.textContent).not.toContain('Approve')
    const handle=await vi.mocked(api.spaceMounts.member).mock.results[0]!.value,confirmed=await handle.call('read',{})
    await act(async () => { main.renderer.emit('spaceMounts:memberEvent', {}, { token: memberToken, observation: { type: 'session', session: confirmed } }) })
    expect(container.textContent).toContain('Private session updates unavailable')
    expect(typeof memberToken).toBe('string')
    await act(async()=>{expect(()=>main.renderer.emit('spaceMounts:memberEvent',{}, {token:memberToken,observation:{type:'error',error:{code:'PRIVATE_READER_CLOSED',message:'Private member reader closed'}}})).not.toThrow()})
    await vi.waitFor(()=>expect(release).toHaveBeenCalledOnce())
    expect(container.textContent).toContain('Private member reader closed')
    const rich=container.querySelector<HTMLElement & {editor:import('@tiptap/core').Editor}>('[role="textbox"]')!
    expect(rich).not.toBeNull()
    await act(async()=>{rich.editor.commands.setContent({type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'Explicit message after observer closed'}]}]})})
    await vi.waitFor(()=>expect(useAppStore.getState().agentSteerInFlight[JSON.stringify([target.target.runtimeId,sid])]).toBeUndefined())
    await act(async()=>container.querySelector<HTMLButtonElement>('.composer-send')!.click())
    await vi.waitFor(()=>expect(prompt).toHaveBeenCalledTimes(2))
    expect(prompt.mock.calls[1]![0]).toMatchObject({agentSessionId:sid,expectedRun:original.run,prompt:'Explicit message after observer closed'})
    expect(useAppStore.getState().sessions).toBe(sessions);expect(bytes).toHaveBeenCalledOnce()
    await act(async()=>root.render(view(false)))
    expect(await f.d.core.readAgentSession(sid)).toMatchObject({run:original.run})
    await act(async()=>root.render(null))
  }finally{for(const close of cleanup.reverse())await close()}
})

it.each(['retained', 'expired', 'timed out', 'cancelled', 'hidden'] as const)('opens persisted member reading with newer output (%s)', async scenario => {
  const { createSpaceSessionsFixture } = await import('../../../packages/core/test/helpers/space-session-fixture')
  const { spaceMountTransport } = await import('./helpers/space-mount-fixture')
  const { WorkbenchUserStateStore } = await import('../src/main/workbench-user-state')
  const { TERMINAL_REVEAL_DEADLINE_MS } = await import('../src/renderer/src/lib/terminal-reveal')
  const { originalSourceInputOwnerKey } = await import('../src/renderer/src/lib/original-space-navigation')
  const { AgentMuxError } = await import('@agentmux/core')
  const { OrdinarySpaceMemberViewport } = await import('../src/renderer/src/components/OrdinarySpaceMemberViewport')
  const { DesktopClientUiProvider } = await import('../src/renderer/src/components/DesktopClientUiProvider')
  const { pruneTerminalRegionReading, hasTerminalRegionReading } = await import('../src/renderer/src/lib/terminal-region-reading')
  const cleanup: Array<() => unknown | Promise<unknown>> = []
  try {
    const f = await createSpaceSessionsFixture(cleanup), sid = 'reading-member'
    const original = await f.d.put(sid), admission = await f.admit('D-in-B', f.d.owner.runtimeId, sid, 'reading-creation')
    await f.b.spatial.settleAgentOpen(admission.requestId, original, { workspaceId: 'original-b-project', phase: 'attached',
      agentPresentation: { sessionId: sid, agentSessionId: sid, hostId: 'D-in-B', runtimeId: f.d.owner.runtimeId } })
    const { tabId, regionId } = admission.address
    const config: AppConfig = { ...configuration, hosts: [{ id: 'local', kind: 'local', label: 'Original B device' }],
      workspaces: [{ id: 'original-b-project', hostId: 'local', path: '/b/project', name: 'Existing B project', kind: 'folder' }] }
    const main = spaceMountTransport(cleanup, [{ id: 'local', carrier: {
      forwardRpc: f.b.rpc.call.bind(f.b.rpc), subscribeRpc: f.b.rpc.subscribe.bind(f.b.rpc) } }], config)
    const member = vi.spyOn(api.spaceMounts, 'member').mockImplementation(main.api.member)
    vi.spyOn(api.spaceMounts, 'sessions').mockImplementation(main.api.sessions)
    vi.spyOn(api.spaceMounts, 'watch').mockImplementation(main.api.watch)
    vi.spyOn(api.config, 'get').mockResolvedValue(config)
    vi.spyOn(api.spatial, 'read').mockImplementation(() => f.b.spatial.readForLayout())
    vi.spyOn(api.spatial, 'commit').mockImplementation(input => f.b.spatial.commit(input))
    cleanup.push(await useAppStore.getState().initialize())
    let store = new WorkbenchUserStateStore(join(f.b.root, 'workbench-user-state.json'))
    await store.write(JSON.stringify({ version: 1, state: {} }))
    const read = vi.spyOn(api.ui, 'readTerminalRegionReading').mockImplementation(id => store.readTerminalRegionReading(id))
    const save = vi.spyOn(api.ui, 'writeTerminalRegionReading').mockImplementation((id, record) => store.writeTerminalRegionReading(id, record))
    cleanup.push(async () => { await Promise.all(save.mock.results.map(result => result.value)) })

    const history = Array.from({ length: 100 }, (_, i) => 'ROW' + i).join('\r\n')
    const position = { seedId: '00000000-0000-4000-8000-000000000002', throughByte: fence, resizeRevision: 3 }
    const native = await memberTerminal(f.d.core, sid, history)
    const release = vi.spyOn(f.d.core, 'releaseRunAttachment').mockResolvedValue()
    const input = vi.spyOn(f.d.core, 'writeAgent').mockResolvedValue({ runId: original.run.runId, appliedByteRange: null, acceptedThroughByte: 1 })
    const { run } = await memberAttachment(f.d.core, sid, history)
    const view = (visible: boolean) => <DesktopClientUiProvider><OrdinarySpaceMemberViewport tabId={tabId!} regionId={regionId}
      sessionId={sid} visible={visible} active={visible}>{null}</OrdinarySpaceMemberViewport></DesktopClientUiProvider>
    const open = async (tail: string) => {
      // The Native leaf marks an earlier cut only when the original request supplied it.
      native.mockImplementation(async (_run, _after, request) => {
        if (scenario === 'expired' && typeof request === 'object' && request.position) {
          throw new AgentMuxError('The saved cut has expired', 'TERMINAL_READ_POSITION_UNAVAILABLE')
        }
        const result = continuation(history, tail)
        if (result.terminal.type !== 'basic-vt') throw Error('Missing checkpoint')
        result.terminal.checkpoint.runId = run.runId
        result.terminal.checkpoint.readPosition = typeof request === 'object' && request.position
          ? request.position : { ...position, throughByte: result.session.latestOutputBytes }
        return { run: { ...run, latestOutputBytes: result.session.latestOutputBytes }, gap: null, resizeRevision: 3,
          terminal: result.terminal, replay: result.replay.map(chunk => ({ ...chunk, runId: run.runId, data: tail })) }
      })
      await act(async () => root.render(view(true)))
      if (tail && scenario === 'timed out') {
        // The optional preference has not returned. A confirmed member can
        // already accept input while the original output cut is unknown.
        await vi.waitFor(async () => {
          await act(async () => {})
          expect(fixture.terminals).toHaveLength(1)
          expect(container.querySelector('.composer-send')).not.toBeNull()
        })
        const rich = container.querySelector<HTMLElement & { editor: import('@tiptap/core').Editor }>('[role="textbox"]')!
        await act(async () => { rich.editor.commands.setContent({ type: 'doc', content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'Member draft during recovery' }] }] }) })
        expect(useAppStore.getState().agentComposerDrafts[originalSourceInputOwnerKey(f.d.owner.runtimeId, sid)])
          .toBe('Member draft during recovery')
        await act(() => fixture.terminals[0]!.input('x'))
        await vi.waitFor(() => expect(input).toHaveBeenCalledOnce())
        expect(read).toHaveBeenCalledExactlyOnceWith(regionId)
        expect(native).not.toHaveBeenCalled()
      }
      await vi.waitFor(async () => {
        await act(async () => {})
        expect(fixture.terminals, container.textContent ?? '').toHaveLength(1)
        expect(rendererPerformance.snapshot().terminals.find(row => row.runId === run.runId)).toMatchObject({ liveReady: true })
        expect(contents(fixture.terminals[0]!)).toContain('ROW99' + tail.replace('\r\n', '\n'))
      }, { timeout: TERMINAL_REVEAL_DEADLINE_MS + 3000 })
      return fixture.terminals[0]!
    }
    const first = await open('')
    await act(() => first.scrollToLine(30))
    const { initial } = await member.mock.results[0]!.value
    expect(readTerminalViewObservation({ regionId, sessionId: initial.id, runId: run.runId })).toBeUndefined()
    await checkpointTerminalViewReadings()
    expect(save).toHaveBeenCalledExactlyOnceWith(regionId, expect.objectContaining({ ...position, line: 30 }))
    expect(await store.readTerminalRegionReading(regionId)).toMatchObject({
      source: { hostId: initial.hostId, sessionId: initial.id, runtimeId: f.d.owner.runtimeId, runId: run.runId } })
    await checkpointTerminalViewReadings()
    const readSelection = vi.spyOn(first, 'getSelectionSnapshot')
    await act(async () => root.render(null))
    await vi.waitFor(() => expect(release).toHaveBeenCalledOnce())
    readSelection.mockClear()
    await checkpointTerminalViewReadings()
    expect(readSelection).not.toHaveBeenCalled()
    expect(save).toHaveBeenCalledOnce()
    store = new WorkbenchUserStateStore(store.path)
    const saved = await store.readTerminalRegionReading(regionId)
    expect(saved).toMatchObject({ ...position, line: 30,
      source: { runtimeId: f.d.owner.runtimeId, runId: run.runId } })
    pruneTerminalRegionReading(new Set())
    expect(hasTerminalRegionReading(regionId)).toBe(false)
    fixture.terminals.length = 0
    native.mockClear()
    read.mockClear()
    const fixedRead = vi.fn(() => new Promise<never>((_resolve, reject) => {
      cleanup.push(() => reject(new Error('Fixed read closed')))
    }))
    if (scenario === 'retained') member.mockImplementationOnce(async (...args) => {
      const surface = await main.api.member(...args)
      return { ...surface, call: (method, input, signal) => method === 'read'
        ? fixedRead() : surface.call(method, input, signal) }
    })
    const invoke = vi.spyOn(main.ipc, 'invoke')
    const attachments = () => invoke.mock.calls.filter(([channel, , , method]) =>
      channel === 'spaceMounts:memberCall' && (method === 'attach' || method === 'refreshAttachment'))
    let retired: MockInstance<BrowserTerminal['dispose']> | undefined
    if (scenario === 'timed out' || scenario === 'cancelled' || scenario === 'hidden') {
      let finish!: () => void
      read.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve(saved) }))
      if (scenario === 'cancelled' || scenario === 'hidden') {
        await act(async () => root.render(view(true)))
        await vi.waitFor(async () => {
          await act(async () => {})
          expect(fixture.terminals).toHaveLength(1)
        })
        const workface = container.querySelector('.mounted-space-agent')
        expect(workface).not.toBeNull()
        retired = vi.spyOn(fixture.terminals[0]!, 'dispose')
        await act(async () => root.render(scenario === 'hidden' ? view(false) : null))
        await act(async () => finish())
        expect.soft(attachments()).toHaveLength(0)
        expect(read).toHaveBeenCalledExactlyOnceWith(regionId)
        expect(native).not.toHaveBeenCalled()
        expect(release).toHaveBeenCalledOnce()
        expect(hasTerminalRegionReading(regionId)).toBe(false)
        expect(save).toHaveBeenCalledOnce()
        if (scenario === 'cancelled') {
          expect(retired).toHaveBeenCalledOnce()
          return
        }
        expect(container.querySelector('.mounted-space-agent')).toBe(workface)
        fixture.terminals.length = 0
        read.mockClear()
      } else {
        member.mockRejectedValueOnce(new AgentMuxError('Opening interrupted', 'CONTROL_TIMEOUT'))
        cleanup.push(finish)
      }
    }
    const restored = await open('\r\nNEW')
    if (retired) expect(retired).toHaveBeenCalledOnce()
    expect(read).toHaveBeenCalledExactlyOnceWith(regionId)
    if (scenario === 'retained') expect(fixedRead).toHaveBeenCalledOnce()
    if (scenario === 'timed out' || scenario === 'hidden') expect(member).toHaveBeenCalledTimes(3)
    const retained = scenario === 'retained' || scenario === 'hidden'
    const atCut = { kind: 'terminal-read', position }, current = { kind: 'terminal-read' }
    expect(attachments()).toHaveLength(scenario === 'expired' ? 2 : 1)
    expect.soft(native.mock.calls.map(call => call[2])).toEqual(retained ? [atCut]
      : scenario === 'timed out' ? [current] : [atCut, current])
    expect.soft(restored.buffer.normal.viewportY).toBe(retained ? 30 : restored.buffer.normal.baseY)
    expect(restored.buffer.normal.getLine(30)?.translateToString(true)).toBe('ROW30')
    expect.soft(container.textContent?.includes('Original terminal reading position unavailable')).toBe(!retained)
    if (scenario !== 'timed out') {
      expect(input).not.toHaveBeenCalled()
      await act(() => restored.input('x'))
    }
    await vi.waitFor(() => expect(input).toHaveBeenCalledOnce())
    expect(input.mock.calls[0]![0]).toMatchObject({ agentSessionId: sid, expectedRun: original.run, data: 'x' })
    const released = release.mock.calls.length
    await act(async () => root.render(null))
    await vi.waitFor(() => expect(release).toHaveBeenCalledTimes(released + 1))
    expect(input).toHaveBeenCalledOnce()
    if (!retained) expect(save).toHaveBeenCalledOnce()
  } finally {
    await act(async () => root.render(null))
    pruneTerminalRegionReading(new Set())
    for (const dispose of cleanup.reverse()) await dispose()
  }
})

it('the ordinary Workbench consumes its original foreign Region through real Core and Main without mounted navigation or same-SID local IO', async () => {
  const { createSpaceSessionsFixture } = await import('../../../packages/core/test/helpers/space-session-fixture')
  const { spaceMountTransport } = await import('./helpers/space-mount-fixture')
  const { WorkspaceWorkbench } = await import('../src/renderer/src/components/WorkspaceWorkbench')
  const { DesktopClientUiProvider } = await import('../src/renderer/src/components/DesktopClientUiProvider')
  const { ordinaryAgentSpaceMember } = await import('../src/renderer/src/store')
  const store = await import('../src/renderer/src/store')
  const { originalSourceInputOwnerKey } = await import('../src/renderer/src/lib/original-space-navigation')
  const { spaceMountKey } = await import('../src/shared/space-mount')
  const cleanup: Array<() => unknown | Promise<unknown>> = []
  try {
    const moveBefore = Object.getOwnPropertyDescriptor(Element.prototype, 'moveBefore')
    Object.defineProperty(Element.prototype, 'moveBefore', { configurable: true, value(this: Element, node: Node, before: Node | null) { this.insertBefore(node, before) } })
    cleanup.push(() => { if (moveBefore) Object.defineProperty(Element.prototype, 'moveBefore', moveBefore); else Reflect.deleteProperty(Element.prototype, 'moveBefore') })
    const f = await createSpaceSessionsFixture(cleanup), sid = 'ordinary-shared-raw-SID'
    const original = await f.d.put(sid), admission = await f.admit('D-in-B', f.d.owner.runtimeId, sid, 'ordinary-original-CID')
    await f.b.spatial.settleAgentOpen(admission.requestId, original, { workspaceId: 'original-b-project', phase: 'attached',
      agentPresentation: { sessionId: sid, agentSessionId: sid, hostId: 'D-in-B', runtimeId: f.d.owner.runtimeId } })
    const nativeAttachment = await memberTerminal(f.d.core, sid, 'Ordinary B Region, original D terminal\r\n')
    const release = vi.spyOn(f.d.core, 'releaseRunAttachment').mockResolvedValue()
    const raw = vi.spyOn(f.d.core, 'writeAgent').mockResolvedValue({ runId: original.run.runId, appliedByteRange: null, acceptedThroughByte: 1 })
    const submit = vi.spyOn(f.d.core, 'submitAgentPrompt')
    const checkpoint = vi.spyOn(store, 'checkpointMountedSpaceInputs').mockResolvedValue()
    const config: AppConfig = { ...configuration, hosts: [{ id: 'local', kind: 'local', label: 'Original B device' }],
      workspaces: [{ id: 'original-b-project', hostId: 'local', path: '/b/project', name: 'Existing B project', kind: 'folder' }] }
    const main = spaceMountTransport(cleanup, [{ id: 'local', carrier: { forwardRpc: f.b.rpc.call.bind(f.b.rpc), subscribeRpc: f.b.rpc.subscribe.bind(f.b.rpc) } }], config)
    const runtime=Object.assign(Object.create(RuntimeController.prototype),{hosts:new Map([['local',{client:{forwardRpc:f.b.rpc.call.bind(f.b.rpc),subscribeRpc:f.b.rpc.subscribe.bind(f.b.rpc)}}]]),hostOperations:new Map(),hostReconfigurationReservations:new Set()}) as RuntimeController
    vi.spyOn(api.sessions,'submitPrompt').mockImplementation((route,text,operationId,condition,choice,human,note,channel,_continuation,_pmo,_dispatch,capture,images)=>runtime.submitPrompt(route,text,operationId,condition,undefined,choice,human,note,channel,capture,images))
    vi.spyOn(api.sessions,'inspectInput').mockImplementation((route,input)=>runtime.inspectInput(route,input))
    const member = vi.spyOn(api.spaceMounts, 'member').mockImplementation(main.api.member)
    const metadata = vi.spyOn(api.spaceMounts, 'sessions').mockImplementation(main.api.sessions)
    const business = vi.spyOn(api.spaceMounts, 'watch').mockImplementation(main.api.watch)
    // Original spatial and initial Desktop delivery are controlled leaves; the accepted graph,
    // member RPC, Main registration, preload, original Terminal and Composer are real consumers.
    const originalSnapshot = await api.sessions.snapshot()
    vi.spyOn(api.config, 'get').mockResolvedValue(config)
    const sameSidLocal = { ...session, id: sid, control: { ...session.control, agentSessionId: sid } }
    vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ ...originalSnapshot, sessions: [sameSidLocal] })
    vi.spyOn(api.spatial, 'read').mockImplementation(() => f.b.spatial.readForLayout())
    vi.spyOn(api.spatial, 'commit').mockImplementation(input => f.b.spatial.commit(input))
    const dispose = await useAppStore.getState().initialize(); cleanup.push(dispose)
    const inputBefore = useAppStore.getState().mountedSpaceInputs
    useAppStore.setState({ sessions: [sameSidLocal], agentComposerDrafts: { [sid]: 'Unrelated local same-SID draft' } })
    const tabId = admission.address.tabId!, regionId = admission.address.regionId
    const occurrence = ordinaryAgentSpaceMember({ tabId, regionId, sessionId: sid })
    expect(occurrence.kind).toBe('foreign')
    if (occurrence.kind !== 'foreign') throw Error('Original foreign occurrence was not delivered')
    expect(useAppStore.getState().tabs[tabId]!.regions[regionId]).toMatchObject({ phase: 'attached', sessionId: sid })
    const layout = useAppStore.getState().layouts['original-b-project']
    const view = (visible: boolean) => <DesktopClientUiProvider><WorkspaceWorkbench workspaceId="original-b-project" visible={visible} /></DesktopClientUiProvider>
    attach.mockClear(); write.mockClear()
    await act(async () => root.render(view(true)))
    await vi.waitFor(async () => { await act(async () => {}); expect(fixture.terminals, container.textContent ?? '').toHaveLength(1); expect(contents(fixture.terminals[0]!)).toContain('Ordinary B Region, original D terminal') })
    expect(member).toHaveBeenCalledOnce()
    expect(member.mock.calls[0]![0]).toEqual(occurrence.member)
    expect(container.querySelector('.ordinary-space-member__header .agent-execution-relation')).not.toBeNull()
    expect(container.querySelector('.ordinary-space-member__header [data-execution-role="project"]')?.getAttribute('data-local')).toBe('true')
    expect(container.querySelector('.ordinary-space-member__header [data-execution-role="agent"]')?.hasAttribute('data-local')).toBe(false)
    expect(metadata).toHaveBeenCalledOnce(); expect(business).toHaveBeenCalledOnce()
    expect(useAppStore.getState().mountedSpaceInputs).toBe(inputBefore)
    expect(Object.hasOwn(useAppStore.getState(),'selectedSpaceMount')).toBe(false)
    expect(useAppStore.getState().sessions).toContainEqual(sameSidLocal)
    expect(container.querySelector('.composer-send')).not.toBeNull()
    const rich = container.querySelector<HTMLElement & { editor: import('@tiptap/core').Editor }>('[role="textbox"]')!
    await act(async () => rich.editor.commands.setContent({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Only the original D member draft' }] }] }))
    expect(useAppStore.getState().agentComposerDrafts[originalSourceInputOwnerKey(f.d.owner.runtimeId, sid)]).toBe('Only the original D member draft')
    expect(useAppStore.getState().agentComposerDrafts[sid]).toBe('Unrelated local same-SID draft')
    expect(Object.hasOwn(useAppStore.getState(),'selectedSpaceMount')).toBe(false)
    fixture.terminals[0]!.input('x'); await vi.waitFor(() => expect(raw).toHaveBeenCalledOnce())
    expect(raw.mock.calls[0]![0]).toMatchObject({ agentSessionId: sid, expectedRun: original.run, data: 'x' })
    await act(async () => container.querySelector<HTMLButtonElement>('.composer-send')!.click())
    await vi.waitFor(() => expect(submit).toHaveBeenCalledOnce())
    expect(checkpoint).not.toHaveBeenCalled()
    expect(submit.mock.calls[0]![0]).toMatchObject({ agentSessionId: sid, expectedRun: original.run, prompt: 'Only the original D member draft' })
    const persisted = useAppStore.persist.getOptions().partialize!(useAppStore.getState())
    const restored = JSON.parse(JSON.stringify(persisted))
    expect(restored.mountedSpaceInputs).toEqual(useAppStore.getState().mountedSpaceInputs)
    expect(restored.agentSteerQueues[originalSourceInputOwnerKey(f.d.owner.runtimeId,sid)][0]).toMatchObject({text:'Only the original D member draft',originalMember:occurrence.member})
    expect(restored.mountedSpaceInputs).toEqual(inputBefore)
    expect(useAppStore.getState().agentComposerDrafts[sid]).toBe('Unrelated local same-SID draft')
    expect(attach).not.toHaveBeenCalled(); expect(write).not.toHaveBeenCalled()
    expect(useAppStore.getState().layouts['original-b-project']).toBe(layout)
    await act(async () => root.render(view(false)))
    await vi.waitFor(() => expect(release).toHaveBeenCalledOnce())
    expect(await f.d.core.readAgentSession(sid)).toMatchObject({ run: original.run })
    await act(async () => root.render(null))
    const { GlobalFocusSurface } = await import('../src/renderer/src/components/GlobalFocusSurface')
    const { focusSourceContextId } = await import('../src/renderer/src/lib/focus-source-model')
    const sourceContextId = focusSourceContextId(f.d.owner.runtimeId, sid)
    const sourceCard = () => [...container.querySelectorAll<HTMLButtonElement>('button.focus-context[data-session-id]')]
      .find(button => button.dataset.sessionId === sourceContextId)
    const terminalReadsBeforeFocus = nativeAttachment.mock.calls.length
    const selectOriginal = vi.fn()
    useAppStore.setState({ mainSurface: 'agents', focusView: 'list' })
    await act(async () => root.render(<DesktopClientUiProvider><GlobalFocusSurface onSelectLocation={selectOriginal} /></DesktopClientUiProvider>))
    await vi.waitFor(async () => {
      await act(async () => {})
      const source = sourceCard()
      expect(source).toBeDefined()
      expect(source!.closest('.focus-context-group')).not.toBeNull()
      expect(source!.querySelector('.focus-context__identity strong')?.textContent).toBeTruthy()
      expect(member).toHaveBeenCalledTimes(2)
    })
    expect(metadata).toHaveBeenCalledTimes(2); expect(business).toHaveBeenCalledTimes(2)
    expect(container.querySelector('[aria-label="Original project Agents"]')).toBeNull()
    expect(container.querySelector('.mounted-space-focus__member')).toBeNull()
    expect(nativeAttachment).toHaveBeenCalledTimes(terminalReadsBeforeFocus)
    const focusInput = useAppStore.getState().mountedSpaceInputs
    await act(async () => sourceCard()!.click())
    expect(selectOriginal).toHaveBeenCalledExactlyOnceWith({ displayWorkspaceId: 'original-b-project', groupId: layout!.activeGroupId, tabId, regionId })
    expect(Object.hasOwn(useAppStore.getState(),'selectedSpaceMount')).toBe(false)
    expect(useAppStore.getState().mountedSpaceInputs).toBe(focusInput)
    expect(useAppStore.getState().sessions).toContainEqual(sameSidLocal)
    const newRun = await f.d.put(sid, 2, 'original-D-continued-run')
    await vi.waitFor(() => expect(Object.values(useAppStore.getState().mountedSpaceSessions[spaceMountKey(f.reference)]!.members)
      .some(fact => fact.state.status === 'observed' && fact.state.session.agentSessionId === sid && fact.state.session.run?.runId === newRun.run.runId)).toBe(true))
    expect((await f.b.spatial.readForLayout())!.graph.regions.find(region => region.regionId === regionId)!.runId).toBe(original.run.runId)
    nativeAttachment.mockResolvedValue(await memberAttachment(f.d.core, sid, 'Same original D Session, current Run\r\n'))
    await act(async () => useAppStore.setState({ mainSurface: 'workbench' }))
    expect(metadata.mock.calls.at(-1)![2]!.aborted).toBe(true)
    await act(async () => root.render(null))
    await act(async () => root.render(view(true)))
    await vi.waitFor(() => expect(member.mock.calls.at(-1)![0].target).toMatchObject({ expectedRun: newRun.run }))
    await vi.waitFor(() => expect(contents(fixture.terminals.at(-1)!)).toContain('Same original D Session, current Run'))
    const handlesBeforeGap = member.mock.calls.length
    await act(async () => metadata.mock.calls.at(-1)![1]({ type: 'error', error: { code: 'CONTROL_UNAVAILABLE', message: 'Private metadata reader unavailable' } }))
    expect(member).toHaveBeenCalledTimes(handlesBeforeGap)
    expect(contents(fixture.terminals.at(-1)!)).toContain('Same original D Session, current Run')
    // A missing ephemeral observation is not a new Run decision or loss of the
    // already usable exact handle. A new witness still has its own address.
    await act(async () => useAppStore.setState({ mountedSpaceSessions: {} }))
    expect(member).toHaveBeenCalledTimes(handlesBeforeGap)
    expect(contents(fixture.terminals.at(-1)!)).toContain('Same original D Session, current Run')
    const retainedInputs = JSON.stringify(useAppStore.getState().agentSteerQueues[originalSourceInputOwnerKey(f.d.owner.runtimeId,sid)])
    expect(retainedInputs).toContain(original.run.runId)
    expect(retainedInputs).toContain('Only the original D member draft')
    expect(submit).toHaveBeenCalledOnce(); expect(raw).toHaveBeenCalledOnce()
    expect(useAppStore.getState().agentComposerDrafts[sid]).toBe('Unrelated local same-SID draft')
    await act(async () => root.render(null))
  } finally { for (const dispose of cleanup.reverse()) await dispose() }
}, 30_000)

it('the ordinary Region viewer does not inherit A grants and a denied foreign member leaves its healthy local neighbour usable', async () => {
  const { createSpaceSessionsFixture } = await import('../../../packages/core/test/helpers/space-session-fixture')
  const { createHostRouteInventoryFixture } = await import('../../../packages/core/test/helpers/host-route-inventory-fixture')
  const { AgentMuxControlServer } = await import('../../../packages/core/src/public-rpc-server')
  const { connectAgentMuxRpc } = await import('../../../packages/core/src/public-rpc-client')
  const { spaceMountTransport } = await import('./helpers/space-mount-fixture')
  const { OrdinarySpaceMemberViewport } = await import('../src/renderer/src/components/OrdinarySpaceMemberViewport')
  const { SessionPane } = await import('../src/renderer/src/components/SessionPane')
  const { DesktopClientUiProvider } = await import('../src/renderer/src/components/DesktopClientUiProvider')
  const cleanup: Array<() => unknown | Promise<unknown>> = []
  try {
    const routeCleanup: Array<() => Promise<void>> = []
    cleanup.push(async () => { for (const close of routeCleanup.reverse()) await close() })
    const route = await createHostRouteInventoryFixture(routeCleanup), f = await createSpaceSessionsFixture(cleanup)
    // Match the explicit metadata Runtime leaves to the real signed route authorities.
    // No current actor, route grant or receiver decision is stubbed.
    f.b.owner.runtimeId = route.b.identity.runtimeId; f.d.owner.runtimeId = route.d.identity.runtimeId
    const reference = { ...f.reference, runtimeId: f.b.owner.runtimeId }
    // These real grants name actor.source A, even though both local Unix user IDs are equal.
    expect(route.actor.source.runtimeId).toBe('runtime-A')
    await route.configure(route.b, [{ id: 'collision', route: route.route }], [route.grant('A-only-member', route.a.identity, route.b.identity, ['space.member.call', 'space.member.watch'])])
    const sid = 'B-viewer-ungranted-D', original = await f.d.put(sid)
    const admission = await f.admit('collision', f.d.owner.runtimeId, sid, 'A-original-route-CID', route.route)
    await f.b.spatial.settleAgentOpen(admission.requestId, original, { workspaceId: 'original-b-project', phase: 'attached',
      agentPresentation: { sessionId: sid, agentSessionId: sid, hostId: 'collision', runtimeId: f.d.owner.runtimeId } })
    const dWrite = vi.spyOn(f.d.core, 'writeAgent')
    const dRouteWrite = vi.spyOn(route.original.client, 'writeAgent')
    const authorizations = vi.spyOn(route.b.gateway, 'authorizeMemberControl')
    const server = new AgentMuxControlServer({ spatialState: f.b.spatial, hostRoutes: route.b.gateway,
      coreClients: () => [{ hostId: 'local', client: f.b.core }], hostedRuntime: () => f.b.hosted }, f.b.root + '/B-viewer.sock')
    await server.start(); cleanup.push(() => server.stop())
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } }); cleanup.push(() => rpc.dispose())
    const config: AppConfig = { ...configuration, hosts: [{ id: 'local', kind: 'local', label: 'B viewer' }],
      workspaces: [{ id: 'original-b-project', name: 'B project', hostId: 'local', path: '/b/project', kind: 'folder' }] }
    const main = spaceMountTransport(cleanup, [{ id: 'local', carrier: { forwardRpc: rpc.call.bind(rpc), subscribeRpc: rpc.subscribe.bind(rpc) } }], config)
    const target = { hostId: 'local', target: { reference, regionId: admission.address.regionId, runtimeId: f.d.owner.runtimeId, agentSessionId: sid, expectedRun: original.run } }
    const surface = await main.api.member(target, () => {}); cleanup.push(() => surface.dispose())
    await expect(surface.call('read', {})).rejects.toMatchObject({ code: 'HOST_ROUTE_NOT_DELEGATED' })
    await expect(surface.call('write', { data: 'must-not-reach-D', source: 'user' })).rejects.toMatchObject({ code: 'HOST_ROUTE_NOT_DELEGATED' })
    const currentViewer = await authorizations.mock.results[0]!.value
    expect(currentViewer.actor.source).toEqual(route.b.identity)
    expect(currentViewer.actor.source).not.toEqual(route.actor.source)
    expect(authorizations.mock.calls[0]![1].principal).toMatchObject({ kind: 'user', id: route.actor.id })
    expect(dWrite).not.toHaveBeenCalled(); expect(dRouteWrite).not.toHaveBeenCalled()
    vi.spyOn(api.spaceMounts, 'member').mockImplementation(main.api.member)
    const snapshot = await api.sessions.snapshot()
    vi.spyOn(api.config, 'get').mockResolvedValue(config)
    vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ ...snapshot, sessions: [session] })
    vi.spyOn(api.spatial, 'read').mockImplementation(() => f.b.spatial.readForLayout())
    vi.spyOn(api.spatial, 'commit').mockImplementation(input => f.b.spatial.commit(input))
    const dispose = await useAppStore.getState().initialize(); cleanup.push(dispose)
    useAppStore.setState({ sessions: [session], agentComposerDrafts: { [session.id]: 'Healthy local input' } })
    await act(async () => root.render(<DesktopClientUiProvider>
      <OrdinarySpaceMemberViewport tabId={admission.address.tabId!} regionId={admission.address.regionId} sessionId={sid} visible active><div>Must not borrow a local Session</div></OrdinarySpaceMemberViewport>
      <SessionPane sessionId={session.id} surfaceKind="agent" interactiveResize={false} linkOrigin={origin} visible />
    </DesktopClientUiProvider>))
    await vi.waitFor(async () => { await act(async () => {}); expect(container.textContent).toContain('has not delegated'); expect(fixture.terminals).toHaveLength(1) })
    fixture.terminals[0]!.input('healthy-local')
    await vi.waitFor(() => expect(write).toHaveBeenCalledOnce())
    expect(write.mock.calls[0]![0]).toEqual(session.control)
    expect(dWrite).not.toHaveBeenCalled(); expect(dRouteWrite).not.toHaveBeenCalled()
    expect(useAppStore.getState().sessions.map(current => current.id)).toEqual([session.id])
    expect(Object.hasOwn(useAppStore.getState(),'selectedSpaceMount')).toBe(false)
    expect(await f.d.core.readAgentSession(sid)).toMatchObject({ run: original.run })
    await act(async () => root.render(null))
  } finally { for (const close of cleanup.reverse()) await close() }
})

it.each(['missing-admission', 'old-optional-fields'] as const)('an already observed direct remote legacy Session keeps its original Host control without requiring a new Space admission (%s)', async legacyKind => {
  const { createSpaceSessionsFixture } = await import('../../../packages/core/test/helpers/space-session-fixture')
  const { OrdinarySpaceMemberViewport } = await import('../src/renderer/src/components/OrdinarySpaceMemberViewport')
  const { SessionPane } = await import('../src/renderer/src/components/SessionPane')
  const { DesktopClientUiProvider } = await import('../src/renderer/src/components/DesktopClientUiProvider')
  const cleanup: Array<() => unknown | Promise<unknown>> = []
  try {
    const f = await createSpaceSessionsFixture(cleanup), sid = 'legacy-direct-remote-original'
    const original = await f.d.put(sid), admission = await f.admit('D-in-B', f.d.owner.runtimeId, sid, 'fixture-only-original-admission')
    await f.b.spatial.settleAgentOpen(admission.requestId, original, { workspaceId: 'original-b-project', phase: 'attached',
      agentPresentation: { sessionId: sid, agentSessionId: sid, hostId: 'D-in-B', runtimeId: f.d.owner.runtimeId } })
    const legacy = await f.b.spatial.readForLayout()
    if (!legacy) throw Error('Expected the original legacy spatial document')
    // Original pre-admission Desktop delivery is the explicit leaf: it has the exact
    // remote Host/SID/control/descriptor, but no new source-qualified admission witness.
    const legacyRegion = legacy.graph.regions.find(region => region.regionId === admission.address.regionId)!
    if (legacyKind === 'missing-admission') delete legacyRegion.creationOperationId
    else {
      const { spatialAgentOpenRecord } = await import('@agentmux/core/spatial-graph')
      const oldRecord = spatialAgentOpenRecord(legacy.graph, admission.requestId)!
      delete oldRecord.placement; delete oldRecord.execution.runtimeId; delete oldRecord.execution.executorRevision
      if (legacyRegion.execution) delete legacyRegion.execution.runtimeId
      expect(spatialAgentOpenRecord(legacy.graph, admission.requestId)).toMatchObject({ requestId: admission.requestId, agentSessionId: sid })
    }
    const remote: Extract<SessionSnapshot, { kind: 'agent' }> = { ...session, id: sid, hostId: 'D-in-B', workspacePath: original.workspacePath,
      control: { kind: 'agent', hostId: 'D-in-B', agentSessionId: sid, run: original.run } }
    const config: AppConfig = { ...configuration, hosts: [{ id: 'local', kind: 'local', label: 'B' },
      { id: 'D-in-B', kind: 'ssh', label: 'Original D', hostname: 'private-unconnected-fixture.invalid' }],
      workspaces: [{ id: 'original-b-project', hostId: 'local', path: '/b/project', kind: 'folder', name: 'B project' }] }
    const snapshot = await api.sessions.snapshot()
    vi.spyOn(api.config, 'get').mockResolvedValue(config)
    vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ ...snapshot, sessions: [remote] })
    vi.spyOn(api.spatial, 'read').mockResolvedValue(legacy)
    const dispose = await useAppStore.getState().initialize(); cleanup.push(dispose)
    useAppStore.setState({ sessions: [remote], agentComposerDrafts: { [sid]: 'Original remote unsent draft' } })
    attach.mockResolvedValue(replay('The original direct D terminal\r\n', remote)); attach.mockClear(); write.mockClear()
    const member = vi.spyOn(api.spaceMounts, 'member')
    const linkOrigin = { workspaceId: 'original-b-project', tabId: admission.address.tabId!, regionId: admission.address.regionId }
    const view = <DesktopClientUiProvider><OrdinarySpaceMemberViewport {...linkOrigin} sessionId={sid} visible active>
      <SessionPane sessionId={sid} surfaceKind="agent" interactiveResize={false} linkOrigin={linkOrigin} visible />
    </OrdinarySpaceMemberViewport></DesktopClientUiProvider>
    await act(async () => root.render(view))
    await vi.waitFor(async () => { await act(async () => {}); expect(fixture.terminals).toHaveLength(1) })
    expect(contents(fixture.terminals[0]!)).toContain('The original direct D terminal')
    fixture.terminals[0]!.input('same-original-remote')
    await vi.waitFor(() => expect(write).toHaveBeenCalledOnce())
    expect(write.mock.calls[0]![0]).toEqual(remote.control)
    expect(write.mock.calls[0]![0].hostId).toBe('D-in-B')
    expect(member).not.toHaveBeenCalled()
    expect(useAppStore.getState().agentComposerDrafts[sid]).toBe('Original remote unsent draft')
    const originalAttachments = attach.mock.calls.length
    // Same raw SID from this observer's local Core is a different control owner.
    await act(async () => useAppStore.setState({ sessions: [{ ...remote, hostId: 'local', control: { ...remote.control, hostId: 'local' } }] }))
    expect(container.textContent).toContain('Original Agent reference unconfirmed')
    expect(container.querySelector('[data-private-wheel-surface]')).toBeNull()
    expect(attach).toHaveBeenCalledTimes(originalAttachments)
    expect(write).toHaveBeenCalledOnce(); expect(member).not.toHaveBeenCalled()
    expect(await f.d.core.readAgentSession(sid)).toMatchObject({ run: original.run })
    await act(async () => root.render(null))
  } finally { for (const close of cleanup.reverse()) await close() }
})


it('an association placeholder stays unconfirmed in the actual ordinary Workbench without borrowing the healthy same-SID local Pane', async () => {
  const { desktopSpatialGraph } = await import('../src/renderer/src/lib/desktop-spatial-state')
  const { parseAgentMuxSpatialGraph } = await import('@agentmux/core/spatial-graph')
  const { WorkspaceWorkbench } = await import('../src/renderer/src/components/WorkspaceWorkbench')
  const { SessionPane } = await import('../src/renderer/src/components/SessionPane')
  const { DesktopClientUiProvider } = await import('../src/renderer/src/components/DesktopClientUiProvider')
  const moveBefore = Object.getOwnPropertyDescriptor(Element.prototype, 'moveBefore')
  Object.defineProperty(Element.prototype, 'moveBefore', { configurable: true, value(this: Element, node: Node, before: Node | null) { this.insertBefore(node, before) } })
  try {
    // Controlled incoming Source protocol, not a local create/association method.
    // The shape matches T015's real owner output; no current-Main protocol support
    // or authority is inferred from this presentation fixture.
    const graph = desktopSpatialGraph(useAppStore.getState(), [])
    const region = graph.regions.find(region => region.regionId === origin.regionId)!
    Object.assign(region, { association: { operationId: 'original-B-association-L' }, agentSessionId: null, runId: null, execution: null })
    delete region.creationOperationId
    const data = graph.resources['region:' + region.regionId]
    if (data && typeof data === 'object' && !Array.isArray(data)) { Reflect.deleteProperty(data, 'agentPresentation'); Reflect.deleteProperty(data, 'sessionId') }
    const original = { schemaVersion: 1 as const, revision: 1, graph: parseAgentMuxSpatialGraph(graph) }
    vi.spyOn(api.config, 'get').mockResolvedValue(configuration)
    const snapshot = await api.sessions.snapshot()
    vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ ...snapshot, sessions: [session] })
    vi.spyOn(api.spatial, 'read').mockResolvedValue(original)
    vi.spyOn(api.spatial, 'commit').mockResolvedValue(original)
    // Name acknowledgements belong to the same graph as the incoming association.
    vi.spyOn(api.spatial, 'retainLabels').mockResolvedValue(original)
    const dispose = await useAppStore.getState().initialize(); releases.push(dispose)
    useAppStore.setState({ sessions: [session], agentComposerDrafts: { [session.id]: 'Keep the healthy B input' } })
    const local = useAppStore.getState().sessions, member = vi.spyOn(api.spaceMounts, 'member')
    attach.mockClear(); write.mockClear()
    await act(async () => root.render(<DesktopClientUiProvider><WorkspaceWorkbench workspaceId={origin.workspaceId} visible />
      <SessionPane sessionId={session.id} surfaceKind="agent" interactiveResize={false} linkOrigin={origin} visible />
    </DesktopClientUiProvider>))
    await vi.waitFor(async () => {
      await act(async () => {})
      const placeholder = container.querySelector('.workspace-workbench')
      expect(placeholder?.textContent).toContain('The original Space member reference is unconfirmed.')
      expect(placeholder?.querySelector('[data-private-wheel-surface]')).toBeNull()
      expect(placeholder?.textContent).not.toContain('Keep the healthy B input')
      expect(fixture.terminals).toHaveLength(1)
      expect(contents(fixture.terminals[0]!)).toContain('Private screen')
    })
    expect(member).not.toHaveBeenCalled(); expect(attach).toHaveBeenCalledOnce(); expect(attach.mock.calls[0]![0]).toEqual(session.control)
    fixture.terminals[0]!.input('still-healthy-local')
    await vi.waitFor(() => expect(write).toHaveBeenCalledOnce())
    expect(write.mock.calls[0]![0]).toEqual(session.control)
    expect(useAppStore.getState().sessions.map(value => value.id)).toEqual(local.map(value => value.id))
    expect(useAppStore.getState().sessions).toContainEqual(expect.objectContaining({ id: session.id, control: session.control }))
    expect(useAppStore.getState().agentComposerDrafts[session.id]).toBe('Keep the healthy B input')
    expect(useAppStore.getState().tabs[origin.tabId]!.regions[origin.regionId]).toMatchObject({ kind: 'agent', sessionId: null })
    await act(async () => root.render(null))
  } finally { if (moveBefore) Object.defineProperty(Element.prototype, 'moveBefore', moveBefore); else Reflect.deleteProperty(Element.prototype, 'moveBefore') }
})

it('a legacy local Region without execution metadata keeps its actual SDK Pane and input', async () => {
  const { desktopSpatialGraph } = await import('../src/renderer/src/lib/desktop-spatial-state')
  const { parseAgentMuxSpatialGraph } = await import('@agentmux/core/spatial-graph')
  const { OrdinarySpaceMemberViewport } = await import('../src/renderer/src/components/OrdinarySpaceMemberViewport')
  const { SessionPane } = await import('../src/renderer/src/components/SessionPane')
  const { DesktopClientUiProvider } = await import('../src/renderer/src/components/DesktopClientUiProvider')
  const graph = desktopSpatialGraph(useAppStore.getState(), [])
  const region = graph.regions.find(region => region.regionId === origin.regionId)!
  region.execution = null; delete region.creationOperationId
  const original = { schemaVersion: 1 as const, revision: 1, graph: parseAgentMuxSpatialGraph(graph) }
  vi.spyOn(api.spatial, 'read').mockResolvedValue(original)
  const snapshot = await api.sessions.snapshot()
  vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ ...snapshot, sessions: [session] })
  const dispose = await useAppStore.getState().initialize(); releases.push(dispose)
  useAppStore.setState({ sessions: [session], agentComposerDrafts: { [session.id]: 'Original legacy local input' } })
  const member = vi.spyOn(api.spaceMounts, 'member')
  attach.mockResolvedValue(replay('Original healthy local terminal\r\n')); attach.mockClear(); write.mockClear()
  await act(async () => root.render(<DesktopClientUiProvider><OrdinarySpaceMemberViewport {...origin} sessionId={session.id} visible active>
    <SessionPane sessionId={session.id} surfaceKind="agent" interactiveResize={false} linkOrigin={origin} visible />
  </OrdinarySpaceMemberViewport></DesktopClientUiProvider>))
  await vi.waitFor(async () => { await act(async () => {}); expect(fixture.terminals).toHaveLength(1) })
  expect(contents(fixture.terminals[0]!)).toContain('Original healthy local terminal')
  fixture.terminals[0]!.input('legacy-local-still-works')
  await vi.waitFor(() => expect(write).toHaveBeenCalledOnce())
  expect(write.mock.calls[0]![0]).toEqual(session.control); expect(member).not.toHaveBeenCalled()
  expect(container.textContent).not.toContain('Original Agent reference unconfirmed')
  expect(useAppStore.getState().agentComposerDrafts[session.id]).toBe('Original legacy local input')
})
