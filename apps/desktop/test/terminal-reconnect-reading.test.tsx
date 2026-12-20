// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Terminal as BrowserTerminal } from '@xterm/xterm'
import { GRAPHITE_THEME, mountThemeRuntime, previewTheme, readResolvedTheme } from '@agentmux/client-ui/theme'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createWorkspaceLayout } from '@agentmux/layout'
import type { AgentMuxTerminalResize } from '@agentmux/core'
import type { AppConfig, RuntimeEvent, SessionAttachResult, SessionSnapshot } from '../src/shared/contracts'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { TerminalView } from '../src/renderer/src/components/TerminalView'
import { checkpointTerminalViewReadings, readTerminalViewObservation, terminalViewReadingsPending } from '../src/renderer/src/lib/terminal-view-observation'
import { rendererPerformance } from '../src/renderer/src/lib/renderer-performance'
import { clientIncidentDispatcher } from '../src/renderer/src/lib/client-incident-recorder'
import { TERMINAL_REVEAL_DEADLINE_MS } from '../src/renderer/src/lib/terminal-reveal'
import { createRunServiceProjection } from '../src/renderer/src/lib/run-service-projection'
import { attachTerminalReading, loadTerminalRegionReading, pruneTerminalRegionReading, rememberTerminalRegionReading,
  takeTerminalRegionReading, type TerminalReadingPlacement } from '../src/renderer/src/lib/terminal-region-reading'
import { terminalRegionReadingRecord, type TerminalRegionReadingRecord } from '../src/shared/workbench-user-state'

// Actual xterm.open/parser/selection and viewport owner; only transport and font/paint are fixture seams.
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
vi.mock('../src/renderer/src/components/TerminalContextMenu', () => ({ TerminalContextMenu: ({ children }: { children: ReactNode }) => children }))

const initial = useAppStore.getState(), encoder = new TextEncoder(), fence = 10_000
const origin = { workspaceId: 'reading', tabGroupId: 'group', tabId: 'tab', regionId: 'region' }
const session: SessionSnapshot = { id: 'reading-run', kind: 'terminal', providerId: null,
  hostId: 'local', workspacePath: '/private/reading-fixture', label: 'Private reading', createdAt: 1, updatedAt: 1,
  processState: 'running', status: { state: 'running', source: 'run-process', observedAt: 1 }, latestOutputBytes: fence,
  control: { kind: 'terminal', hostId: 'local', runId: 'reading-run', run: { runId: 'reading-run' } } }
let root: Root, container: HTMLDivElement, configuration: AppConfig
let receive: (event: RuntimeEvent) => void
let refreshObservation: (() => Promise<void>) | null = null
function attachment(seed: string, tail = '', throughByte = fence, resizes: AgentMuxTerminalResize[] = []): SessionAttachResult {
  const bytes = encoder.encode(tail), latestOutputBytes = throughByte + bytes.length
  return { attachmentId: 'reading-attachment', session: { ...session, latestOutputBytes },
    currentSize: resizes.at(-1)?.size ?? { cols: 80, rows: 24 }, gap: null, resizeRevision: resizes.at(-1)?.resizeRevision ?? 3,
    terminal: { type: 'basic-vt', checkpoint: { runId: session.control.run.runId, throughByte, resizeRevision: 3,
      size: { cols: 80, rows: 24 }, restoreSize: { cols: 80, rows: 24 }, historyPolicy: { status: 'observed' as const, scrollbackRows: 10_000 }, restoreScrollbackRows: null, resizeAfterRestoreBytes: 0 },
      restoreBytes: encoder.encode(seed), resizes },
    replay: bytes.length ? [{ type: 'data', runId: session.control.run.runId, startByte: throughByte,
      endByte: latestOutputBytes, dataBytes: bytes }] : [] }
}
function snapshot(value: SessionAttachResult): RuntimeEvent {
  return { type: 'core', hostId: 'local', event: { type: 'terminal-snapshot', afterByte: fence,
    run: { runId: session.id, kind: 'terminal', agentSessionId: null, providerId: null, executorId: null,
      workspacePath: session.workspacePath, pid: 1, state: 'running', cols: value.currentSize?.cols ?? null,
      rows: value.currentSize?.rows ?? null, observedAt: 1, latestOutputBytes: value.session.latestOutputBytes,
      acceptedInputBytes: 0, nativeService: null },
    terminal: value.terminal, replay: value.replay, gap: value.gap, resizeRevision: value.resizeRevision } }
}
function output(startByte: number, data: string): RuntimeEvent {
  const dataBytes = encoder.encode(data)
  return { type: 'core', hostId: 'local', event: { type: 'terminal-output', run: session.control.run,
    dataBytes, evidence: { source: 'terminal-output', observedAt: 1,
      outputByteRange: { startByte, endByte: startByte + dataBytes.length } } } }
}
async function idle() {
  await act(async () => {
    await vi.waitFor(() => expect(readTerminalViewObservation({ regionId: origin.regionId,
      sessionId: session.id, runId: session.id })).toMatchObject({ liveReady: true }))
    await vi.waitFor(() => expect(rendererPerformance.snapshot().terminals.find(value => value.runId === session.id))
      .toMatchObject({ queuedItems: 0, inFlightWrites: 0, replaying: false }))
    await new Promise(resolve => setTimeout(resolve, 30))
  })
}
async function deliver(event: RuntimeEvent) { await act(async () => receive(event)); await idle() }
async function ready(value: SessionAttachResult, readingPlacement?: TerminalReadingPlacement, firstAttachError?: Error, visible = true) {
  const attach = vi.spyOn(api.sessions, 'attach').mockResolvedValue(value).mockClear()
  if (firstAttachError) attach.mockRejectedValueOnce(firstAttachError)
  const tab = createWorkbenchTab(origin.tabId, { regionId: origin.regionId, kind: 'terminal', phase: 'attached',
    workspaceId: origin.workspaceId, sessionId: readingPlacement?.workbenchSessionId ?? session.id })
  useAppStore.setState({ config: configuration, sessions: [value.session], tabs: { [tab.id]: tab },
    layouts: { reading: createWorkspaceLayout(origin.tabGroupId, [tab.id]) }, activeWorkspaceId: 'reading',
    runtimeEndpointWarnings: [], regionCaretFocus: null, closingWorkbenchViews: {}, timelines: {} })
  const sourceProps = readingPlacement ? { readingPlacement, sessionSource: {
    sessions: api.sessions, services: createRunServiceProjection(), refresh: async () => value.session
  } } : { linkOrigin: origin }
  await act(async () => root.render(createElement(TerminalView, { session: value.session,
    onObservationRefresh: refresh => { refreshObservation = refresh },
    interactiveResize: false, visible, autoFocus: false, themeId: configuration.appearance.terminalTheme, ...sourceProps })))
  if (readingPlacement) await act(async () => await vi.waitFor(() =>
    expect(rendererPerformance.snapshot().terminals.find(value => value.runId === session.id)).toMatchObject({ liveReady: true })))
  else await idle()
  expect(fixture.terminals).toHaveLength(1)
  return fixture.terminals[0]!
}
beforeEach(async () => {
  pruneTerminalRegionReading(new Set())
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.stubGlobal('OffscreenCanvas', undefined)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const measurement = { font: '', measureText: () => ({ width: 8, actualBoundingBoxDescent: 2, actualBoundingBoxAscent: 10 }) }
  const getContext = (kind: string) => kind === '2d' ? measurement as unknown as CanvasRenderingContext2D : null
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(getContext as HTMLCanvasElement['getContext'])
  fixture.terminals.length = 0
  vi.spyOn(api.sessions, 'onEvent').mockImplementation(listener => { receive = listener; return () => {} })
  vi.spyOn(api.sessions, 'detach').mockResolvedValue()
  vi.spyOn(api.sessions, 'resize').mockResolvedValue({ cols: 80, rows: 24 })
  vi.spyOn(api.sessions, 'write').mockResolvedValue()
  vi.spyOn(api.ui, 'requestStorageFlush').mockResolvedValue()
  configuration = await api.config.get()
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount()); useAppStore.setState(initial, true)
  document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals()
})
const history = '\x1bc' + Array.from({ length: 800 }, (_, index) => 'ROW' + String(index).padStart(3, '0')).join('\r\n')

it('skips icon edits and applies workspace colors while retaining the mounted terminal, reading and input', async () => {
  const releaseTheme = mountThemeRuntime(window, { appAppearance: 'dark' })
  try {
    configuration = { ...configuration, appearance: { ...configuration.appearance, terminalTheme: 'workspace' } }
    const terminal = await ready(attachment(history))
    await act(() => { terminal.scrollToLine(300); terminal.select(0, 300, 6) })
    const viewport = terminal.buffer.active.viewportY
    expect(viewport).toBe(300)
    expect(terminal.getSelection()).toBe('ROW300')

    const original = terminal.options
    const writeTheme = vi.fn()
    vi.spyOn(terminal, 'options', 'get').mockReturnValue(new Proxy(original, {
      set(options, key, value) {
        if (key === 'theme') writeTheme(value)
        return Reflect.set(options, key, value)
      }
    }))

    const draft = structuredClone(GRAPHITE_THEME)
    draft.icons = { 'action.close': { kind: 'glyph', glyph: 'list-x' } }
    expect(previewTheme(draft).applied).toBe(true)
    expect(readResolvedTheme().value.icons).toEqual(draft.icons)
    expect(writeTheme).not.toHaveBeenCalled()
    draft.iconStyle.linecap = 'square'
    expect(previewTheme(draft).applied).toBe(true)
    expect(readResolvedTheme().value.iconStyle.linecap).toBe('square')
    expect(writeTheme).not.toHaveBeenCalled()

    draft.variants.dark.colors.text = '#39abc7'
    expect(previewTheme(draft).applied).toBe(true)
    expect(writeTheme).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ foreground: '#39abc7' }))
    expect(terminal.options.theme?.foreground).toBe('#39abc7')
    expect(fixture.terminals).toEqual([terminal])
    expect(api.sessions.attach).toHaveBeenCalledTimes(1)
    expect(api.sessions.detach).not.toHaveBeenCalled()
    expect(terminal.buffer.active.viewportY).toBe(viewport)
    expect(terminal.getSelection()).toBe('ROW300')
    await act(() => terminal.input('original-input', true))
    expect(vi.mocked(api.sessions.write).mock.calls[0]?.slice(0, 3)).toEqual([session.control, 'original-input', 'user'])
  } finally { releaseTheme() }
})

function persistReading() {
  let saved: TerminalRegionReadingRecord | null = null
  vi.spyOn(api.ui, 'readTerminalRegionReading').mockImplementation(async () => saved)
  return vi.spyOn(api.ui, 'writeTerminalRegionReading').mockImplementation(async (_id, value) => {
    saved = value && terminalRegionReadingRecord(JSON.parse(JSON.stringify(value)))
  })
}

it.each(['retained row', 'active screen', 'evicted duplicate', 'reflow'] as const)(
  'cold rebuild restores the exact old cut before applying its tail (%s)', async scenario => {
  const seedId = 'a3ed668c-8f03-46e4-9e9d-55dcbe095ba2'
  const prefix = '\r\nSHOWN-BEFORE-CLOSING'
  const fenceAfterPrefix = fence + encoder.encode(prefix).length
  const active = scenario === 'active screen'
  const evicted = scenario === 'evicted duplicate'
  const resized = scenario === 'reflow'
  const terminalRead = (replay: string, throughByte: number, resizes: AgentMuxTerminalResize[] = []) => {
    const result = attachment(history, replay, fence, resizes)
    if (result.terminal.type !== 'basic-vt') throw new Error('Expected the original terminal seed')
    result.terminal.checkpoint.readPosition = { seedId, throughByte, resizeRevision: 3 }
    result.terminal.checkpoint.historyPolicy = { status: 'observed', scrollbackRows: 1000 }
    return result
  }
  persistReading()
  const original = await ready(terminalRead('', fence))
  await deliver(output(fence, prefix))
  const activeRow = original.buffer.normal.baseY + original.buffer.normal.cursorY
  const selectedRow = active ? activeRow : 300
  await act(async () => { if (!active) original.scrollToLine(selectedRow); original.select(0, selectedRow, active ? 20 : 6) })
  expect(original.getSelection()).toBe(active ? 'SHOWN-BEFORE-CLOSING' : 'ROW300')

  await checkpointTerminalViewReadings()
  await act(async () => root.unmount())
  pruneTerminalRegionReading(new Set())
  root = createRoot(container)
  fixture.terminals.length = 0
  const tail = evicted ? '\r\nROW300'.repeat(1200) : '\r\x1b[2KCHANGED-AFTER-CLOSING\r\n\x1b[6n'
  const after = await ready(terminalRead(prefix + tail, fenceAfterPrefix, resized
    ? [{ throughByte: fenceAfterPrefix, resizeRevision: 4, size: { cols: 72, rows: 24 } }]
    : []))
  expect(api.sessions.attach).toHaveBeenLastCalledWith(session.control, 0, {
    kind: 'terminal-read', position: { seedId, throughByte: fenceAfterPrefix, resizeRevision: 3 }
  })
  if (evicted) expect(after.buffer.normal.getLine(300)?.translateToString(true)).toBe('ROW300')
  else expect(after.buffer.normal.getLine(activeRow)?.translateToString(true)).toBe('CHANGED-AFTER-CLOSING')
  if (scenario === 'retained row' || resized) expect(after.buffer.normal.viewportY).toBe(300)
  if (active) expect(after.buffer.normal.viewportY).toBe(after.buffer.normal.baseY)
  expect(after.getSelection()).toBe(active || evicted ? '' : 'ROW300')
  expect(api.sessions.write).not.toHaveBeenCalled()
})

it.each(['unknown', 'cancelled', 'cancelled after expiry'] as const)('cold rebuild stops attaching when %s', async reason => {
  const request = { kind: 'terminal-read' as const, position: { seedId: 'old', throughByte: fence, resizeRevision: 3 } }
  const failure = Object.assign(new Error('Failed read'), {
    code: reason === 'unknown' ? 'UNKNOWN' : 'TERMINAL_READ_POSITION_UNAVAILABLE'
  })
  const attach = vi.fn().mockRejectedValue(failure)
  const count = reason === 'cancelled after expiry' ? 2 : 1
  await expect(attachTerminalReading(request, attach, () => reason !== 'unknown' && attach.mock.calls.length === count))
    .rejects.toBe(failure)
  expect(attach.mock.calls).toEqual(count === 1 ? [[request]] : [[request], [{ kind: 'terminal-read' }]])
})

it('keeps the original read error when the expiry code cannot be observed', async () => {
  const request = { kind: 'terminal-read' as const }
  const get = vi.fn(() => 'TERMINAL_READ_POSITION_UNAVAILABLE')
  for (const failure of [
    Object.defineProperty(new Error(), 'code', { get }),
    Object.create({ code: 'TERMINAL_READ_POSITION_UNAVAILABLE' }),
    new Proxy(new Error(), { getOwnPropertyDescriptor() { throw Error('Inspection failed') } })
  ]) {
    const attach = vi.fn().mockRejectedValue(failure)
    await expect(attachTerminalReading(request, attach)).rejects.toBe(failure)
    expect(attach).toHaveBeenCalledExactlyOnceWith(request)
  }
  expect(get).not.toHaveBeenCalled()
})

it.each(['expired', 'unsupported'] as const)('cold rebuild rejects an %s read position and reconnects the original input', async reason => {
  const seedId = '8ff30d99-6cad-4711-83b4-4df115e878e2'
  const original = attachment(history)
  if (original.terminal.type !== 'basic-vt') throw new Error('Expected the original terminal seed')
  original.terminal.checkpoint.readPosition = { seedId, throughByte: fence, resizeRevision: 3 }
  const reader = await ready(original)
  await act(async () => { reader.scrollToLine(300); reader.select(0, 300, 6) })
  await act(async () => root.unmount())
  root = createRoot(container)
  fixture.terminals.length = 0

  const expired = Object.assign(new Error('Original terminal read expired'), {
    code: 'TERMINAL_READ_POSITION_UNAVAILABLE'
  })
  if (reason === 'unsupported') vi.mocked(api.sessions.attach).mockRejectedValueOnce(expired)
  const current = await ready(attachment(history, '\r\nCURRENT-ORIGINAL-RUN'), undefined, expired)
  expect(vi.mocked(api.sessions.attach).mock.calls).toEqual([
    [session.control, 0, { kind: 'terminal-read', position: original.terminal.checkpoint.readPosition }],
    [session.control, 0, { kind: 'terminal-read' }],
    ...(reason === 'unsupported' ? [[session.control, 0]] : [])
  ])
  expect(current.buffer.normal.getLine(current.buffer.normal.length - 1)?.translateToString(true)).toBe('CURRENT-ORIGINAL-RUN')
  expect(current.buffer.normal.viewportY).toBe(current.buffer.normal.baseY)
  expect(current.getSelection()).toBe('')
  await act(async () => { current.input('approved-input', true) })
  expect(vi.mocked(api.sessions.write).mock.calls[0]?.slice(0, 3)).toEqual([session.control, 'approved-input', 'user'])
})

it('cold rebuild restores the original reading through an explicit source in a local Region', async () => {
  const placement = { tabId: origin.tabId, regionId: origin.regionId,
    workbenchSessionId: 'mounted-session-projection', runtimeId: 'original-runtime' }
  const original = await ready(attachment(history), placement)
  await act(async () => { original.scrollToLine(300); original.select(0, 300, 6) })
  expect(original.getSelection()).toBe('ROW300')

  const disposed = vi.spyOn(original, 'dispose')
  await act(async () => root.unmount())
  expect(disposed).toHaveBeenCalledOnce()
  root = createRoot(container)
  fixture.terminals.length = 0
  const replacement = await ready(attachment(history), placement)
  expect(replacement.buffer.normal.viewportY).toBe(300)
  expect(replacement.getSelection()).toBe('ROW300')
  expect(api.sessions.write).not.toHaveBeenCalled()
})

it('cold rebuild keeps the later Region position across an older reply and a second release', async () => {
  const tail = 'CONFIRMED'
  const position = { seedId: '00000000-0000-4000-8000-000000000002', throughByte: fence + tail.length, resizeRevision: 3 }
  const at = (bytes: string) => {
    const value = attachment(history, bytes)
    if (value.terminal.type !== 'basic-vt') throw new Error('Expected a checkpoint')
    value.terminal.checkpoint.readPosition = { ...position, throughByte: fence + bytes.length }
    return value
  }
  const rebuild = async (bytes: string) => {
    await act(async () => root.unmount())
    root = createRoot(container)
    fixture.terminals.length = 0
    const next = await ready(at(bytes))
    expect(api.sessions.attach).toHaveBeenLastCalledWith(session.control, 0, { kind: 'terminal-read', position })
    return next
  }
  const original = await ready(at(tail))
  await act(async () => { original.scrollToLine(300); original.select(0, 300, 6) })
  const older = await rebuild('')
  expect(older.getSelection()).toBe('')
  expect(container.textContent).toContain('Original terminal reading position unavailable')
  await checkpointTerminalViewReadings()
  const restored = await rebuild(tail)
  expect(restored.buffer.normal.viewportY).toBe(300)
  expect(restored.getSelection()).toBe('ROW300')
  expect(container.textContent).not.toContain('Original terminal reading position unavailable')
})

it('cold rebuild rejects identical rows from a newer checkpoint', async () => {
  const row = 'repeat\r\n'
  const repeated = (lines: number, throughByte: number) => {
    const restored = attachment('\x1bc' + row.repeat(lines), '', throughByte)
    if (restored.terminal.type === 'basic-vt') restored.terminal.checkpoint.historyPolicy = { status: 'observed', scrollbackRows: 3 }
    return restored
  }
  const original = await ready(repeated(40, fence))
  expect(original.buffer.normal.baseY).toBe(3)
  await act(async () => { original.scrollToLine(0); original.select(0, 0, 6) })
  expect(original.getSelection()).toBe('repeat')

  const dispose = vi.spyOn(original, 'dispose')
  await act(async () => root.unmount())
  expect(dispose).toHaveBeenCalledOnce()
  root = createRoot(container)
  fixture.terminals.length = 0
  const next = await ready(repeated(41, fence + row.length))
  expect(next.buffer.normal.baseY).toBe(3)
  expect(next.buffer.normal.getLine(0)?.translateToString(true)).toBe('repeat')
  expect(next.buffer.normal.viewportY).toBe(3)
  expect(next.getSelection()).toBe('')
})

it('cold rebuild rejects reading saved after a byte gap', async () => {
  const terminal = await ready(attachment(history))
  vi.spyOn(api.sessions, 'replay').mockResolvedValue({ replay: [], gap: null })
  const lastWrite = '!'
  const startByte = fence + 10
  await deliver(output(startByte, lastWrite))
  await act(async () => { terminal.scrollToLine(300); terminal.select(0, 300, 6) })
  expect(terminal.getSelection()).toBe('ROW300')

  await act(async () => root.unmount())
  root = createRoot(container)
  fixture.terminals.length = 0
  const repaired = await ready(attachment(history.replace('ROW300', 'NEW300') + lastWrite, '', startByte + lastWrite.length))
  expect(repaired.buffer.normal.getLine(300)?.translateToString(true)).toBe('NEW300')
  expect(repaired.buffer.normal.viewportY).toBe(repaired.buffer.normal.baseY)
  expect(repaired.getSelection()).toBe('')
})

it.each([false, true])('cold rebuild after an early reveal respects new reading intent %s', async interacted => {
  const value = attachment(history)
  const original = await ready(value)
  await act(async () => { original.scrollToLine(300); original.select(0, 300, 6) })
  expect(original.getSelection()).toBe('ROW300')
  await act(async () => root.unmount())
  root = createRoot(container)
  fixture.terminals.length = 0

  vi.mocked(api.sessions.attach).mockRejectedValue(new Error('Original observation unavailable'))
  let release!: (result: SessionAttachResult) => void
  const delayed = new Promise<SessionAttachResult>(resolve => { release = resolve })
  vi.spyOn(api.sessions, 'refreshAttachment').mockReturnValue(delayed)
  let refresh: (() => Promise<void>) | null = null
  await act(async () => root.render(createElement(TerminalView, { session: value.session,
    interactiveResize: false, visible: true, autoFocus: false, themeId: configuration.appearance.terminalTheme,
    linkOrigin: origin, onObservationRefresh: current => { refresh = current }, onRefreshSession: async () => value.session })))
  await act(async () => await vi.waitFor(() => expect(rendererPerformance.snapshot().terminals.find(terminal => terminal.runId === session.id))
    .toMatchObject({ revealed: true, liveReady: false })))
  const replacement = fixture.terminals[0]!
  if (interacted) {
    await act(async () => { replacement.element!.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -80 })) })
  }
  await act(async () => {
    const ongoing = refresh!()
    release(value)
    await ongoing
  })
  await idle()
  expect(replacement.buffer.normal.viewportY).toBe(interacted ? replacement.buffer.normal.baseY : 300)
  expect(replacement.getSelection()).toBe(interacted ? '' : 'ROW300')
})

async function beginRefresh(initial: SessionAttachResult) {
  vi.spyOn(api.sessions, 'refresh').mockResolvedValue(initial.session)
  let release!: (value: SessionAttachResult) => void
  const reply = new Promise<SessionAttachResult>(resolve => { release = resolve })
  const refresh = vi.spyOn(api.sessions, 'refreshAttachment').mockReturnValue(reply)
  let pending!: Promise<void>
  await act(async () => {
    pending = refreshObservation!()
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledExactlyOnceWith(session.control, initial.attachmentId, fence))
  })
  return async (result: SessionAttachResult) => { release(result); await pending }
}

it.each(['history', 'latest'] as const)('observation refresh respects a newer choice of %s while the reply is pending', async intent => {
  const initial = attachment(history)
  const terminal = await ready(initial)
  await act(() => terminal.scrollToLine(300))
  const finish = await beginRefresh(initial)
  await act(async () => {
    terminal.element!.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: intent === 'history' ? -80 : 80 }))
    terminal.scrollToLine(intent === 'history' ? 150 : terminal.buffer.normal.baseY)
    terminal.select(0, 150, 6)
    await finish(attachment(history, '\r\nLIVE'))
  })
  const buffer = terminal.buffer.normal
  expect(buffer.getLine(buffer.length - 1)?.translateToString(true)).toBe('LIVE')
  expect(buffer.viewportY).toBe(intent === 'history' ? 150 : buffer.baseY)
  expect(terminal.getSelection()).toBe('ROW150')
  expect(api.sessions.write).not.toHaveBeenCalled()
})

it('paints live output while refresh waits and applies only its new suffix and resize', async () => {
  const initial = attachment(history)
  const terminal = await ready(initial)
  const finish = await beginRefresh(initial)
  await deliver(output(fence, 'LIVE'))
  const tail = () => terminal.buffer.normal.getLine(799)?.translateToString(true)
  expect(tail()).toBe('ROW799LIVE')
  await act(async () => { await finish(attachment(history, 'LIVE-NEXT', fence, [
    { throughByte: fence + 4, resizeRevision: 4, size: { cols: 94, rows: 24 } }
  ])) })
  expect(terminal.cols).toBe(94)
  await deliver(output(fence + 4, '-NEXT-FINAL'))
  expect(tail()).toBe('ROW799LIVE-NEXT-FINAL')
  expect(container.textContent).not.toContain('cannot prove continuous terminal state')
  expect(api.sessions.write).not.toHaveBeenCalled()
})

it('can recover missing history at the same byte and size cut reached by live output', async () => {
  const initial = attachment(history)
  if (initial.terminal.type !== 'basic-vt') throw new Error('Expected the original terminal seed')
  initial.terminal.checkpoint.historyPolicy = { status: 'unavailable', message: 'History observation failed' }
  const terminal = await ready(initial)
  const finish = await beginRefresh(initial)
  await deliver(output(fence, 'LIVE'))
  expect(terminal.buffer.normal.getLine(0)?.translateToString(true)).toBe('LIVE')
  await act(async () => { await finish(attachment(history, 'LIVE')) })
  expect(terminal.buffer.normal.getLine(0)?.translateToString(true)).toBe('ROW000')
  expect(terminal.buffer.normal.getLine(799)?.translateToString(true)).toBe('ROW799LIVE')
  expect(container.textContent).not.toContain('Confirming the original terminal history policy')
})

it('closes the original refresh incident and its wait notice when live output has passed the reply', async () => {
  const initial = attachment(history)
  await ready(initial)
  const reports = vi.spyOn(clientIncidentDispatcher(), 'send').mockImplementation(() => {})
  const timer = vi.spyOn(globalThis, 'setTimeout')
  const finish = await beginRefresh(initial)
  const deadline = timer.mock.calls.find(([, delay]) => delay === TERMINAL_REVEAL_DEADLINE_MS)?.[0]
  expect(deadline).toBeTypeOf('function')
  await act(() => { (deadline as () => void)() })
  expect(container.textContent).toContain('observation reply is still pending')
  await deliver(output(fence, 'LIVE'))
  await act(async () => { await finish(initial) })
  expect(container.textContent).not.toContain('observation reply is still pending')
  const events = reports.mock.calls.map(([report]) => report).filter(report => report.kind === 'terminal-refresh')
  expect(events.map(event => event.stage)).toEqual(['refresh-requested', 'refresh-completed'])
  expect(events[1]!.relatedOccurrenceId).toBe(events[0]!.occurrenceId)
  expect(events[1]!.metadata.cursorBytes).toBe(fence + 4)
})

it('waits for an in-flight parser callback before merging overlapping refresh bytes', async () => {
  const initial = attachment(history)
  const terminal = await ready(initial)
  const finish = await beginRefresh(initial)
  const write = terminal.write.bind(terminal)
  let parsed!: () => void
  const writes = vi.spyOn(terminal, 'write').mockImplementationOnce((bytes, callback) => {
    write(bytes, () => { parsed = () => callback?.() })
  })
  await act(async () => {
    receive(output(fence, 'LIVE'))
    await vi.waitFor(() => expect(parsed).toBeTypeOf('function'))
    const merging = finish(attachment(history, 'LIVE-NEXT'))
    await new Promise(resolve => setTimeout(resolve, 0))
    parsed()
    await merging
  })
  await idle()
  expect(writes.mock.calls.map(([data]) => new TextDecoder().decode(data as Uint8Array))).toEqual(['LIVE', '-NEXT'])
  expect(terminal.buffer.normal.getLine(799)?.translateToString(true)).toBe('ROW799LIVE-NEXT')
})

it.each(['old byte', 'old size', 'inconsistent size', 'inconsistent bytes', 'covered gap', 'new gap'] as const)(
  'uses the applied byte and resize cut for a delayed refresh (%s)', async scenario => {
  const initial = attachment(history)
  const terminal = await ready(initial)
  const finish = await beginRefresh(initial)
  await deliver(output(fence, 'LIVE'))
  await deliver({ type: 'core', hostId: 'local', event: { type: 'terminal-resized', run: session.control.run,
    throughByte: fence + 4, resizeRevision: 4, cols: 94, rows: 24 } })
  const late = scenario === 'inconsistent bytes'
    ? attachment(history, 'LI', fence, [
      { throughByte: fence + 1, resizeRevision: 4, size: { cols: 94, rows: 24 } },
      { throughByte: fence + 2, resizeRevision: 5, size: { cols: 96, rows: 24 } }
    ])
    : attachment(history, scenario === 'old byte' ? 'LI' : scenario === 'inconsistent size' ? 'LIVE-STALE' : 'LIVE')
  if (scenario === 'covered gap' || scenario === 'new gap') {
    const first = fence + (scenario === 'covered gap' ? 2 : 6)
    late.terminal = { type: 'unavailable', reason: 'source_gap' }
    late.gap = { requestedAfterByte: fence, firstAvailableByte: first }
    late.session = { ...late.session, latestOutputBytes: Math.max(first, fence + 4) }
    late.replay = attachment(history, scenario === 'covered gap' ? 'VE' : '', first).replay
    late.resizeRevision = 4
  }
  await act(async () => { await finish(late) })
  const beyond = scenario === 'new gap'
  expect(container.textContent?.includes('cannot be ordered against the current terminal size')).toBe(scenario === 'inconsistent size' || scenario === 'inconsistent bytes')
  expect(container.textContent?.includes('Earlier scrollback is unavailable')).toBe(beyond)
  expect(terminal.cols).toBe(94)
  const after = beyond ? fence + 6 : fence + 4
  await deliver({ type: 'core', hostId: 'local', event: { type: 'terminal-resized', run: session.control.run,
    throughByte: after, resizeRevision: 5, cols: 100, rows: 24 } })
  await deliver(output(after, '-END'))
  expect(terminal.cols).toBe(100)
  expect(terminal.buffer.normal.getLine(799)?.translateToString(true)).toBe('ROW799LIVE-END')
  expect(container.textContent?.includes('cannot prove continuous terminal state')).toBe(beyond)
  expect(readTerminalViewObservation({ regionId: origin.regionId, sessionId: session.id, runId: session.id })?.acceptsInput).toBe(true)
})

it('observation refresh follows the original cells across a width change', async () => {
  const rows = Array.from({ length: 600 }, (_, index) => ('ROW' + index).padEnd(60, '-')).join('\r\n')
  const initial = attachment(rows)
  const terminal = await ready(initial)
  await act(() => { terminal.scrollToLine(150); terminal.select(0, 150, 6) })
  vi.spyOn(api.sessions, 'refresh').mockResolvedValue(initial.session)
  vi.spyOn(api.sessions, 'refreshAttachment').mockResolvedValue(attachment(rows, '', fence, [
    { throughByte: fence, resizeRevision: 4, size: { cols: 40, rows: 24 } }
  ]))
  await act(async () => { await refreshObservation!() })
  expect(terminal.cols).toBe(40)
  const buffer = terminal.buffer.normal
  expect(buffer.getLine(buffer.viewportY)?.translateToString(true)).toMatch(/^ROW150-/)
  expect(terminal.getSelection()).toBe('ROW150')
  expect(api.sessions.write).not.toHaveBeenCalled()
})

it.each(['reading', 'latest'] as const)('live reconnect keeps the original %s intent and real selection without reimporting its seed', async intent => {
  const terminal = await ready(attachment(history))
  await act(async () => {
    if (intent === 'reading') terminal.scrollToLine(300)
    terminal.restoreSelection({ anchor: { x: 6, y: 300 }, active: { x: 0, y: 300 }, mode: 'normal', selectAll: false })
  })
  const selected = terminal.getSelectionSnapshot(), text = terminal.getSelection()
  expect(text).toBe('ROW300')
  const writes = vi.spyOn(terminal, 'write')
  await deliver(snapshot(attachment(history, '\r\nNEW-LIVE')))
  expect(writes.mock.calls.length).toBeGreaterThan(0)
  expect(writes.mock.calls.every(([data]) => !new TextDecoder().decode(data as Uint8Array).includes('ROW000'))).toBe(true)
  expect(terminal.getSelection()).toBe(text); expect(terminal.getSelectionSnapshot()).toEqual(selected)
  if (intent === 'reading') {
    expect(terminal.buffer.active.viewportY).toBe(300)
    expect(terminal.buffer.active.getLine(300)?.translateToString(true)).toBe('ROW300')
  } else expect(terminal.buffer.active.viewportY).toBe(terminal.buffer.active.baseY)
  expect(fixture.terminals).toEqual([terminal]); expect(api.sessions.attach).toHaveBeenCalledTimes(1)
  expect(api.sessions.write).not.toHaveBeenCalled()
})

it('live reconnect keeps the original reading row and selection through ordered grid changes', async () => {
  const terminal = await ready(attachment(history))
  await act(async () => { terminal.scrollToLine(300); terminal.select(0, 300, 6) })
  await deliver(snapshot(attachment(history, '', fence, [
    { throughByte: fence, resizeRevision: 4, size: { cols: 80, rows: 9 } },
    { throughByte: fence, resizeRevision: 5, size: { cols: 40, rows: 24 } }
  ])))
  expect([terminal.cols, terminal.rows]).toEqual([40, 24])
  expect(terminal.buffer.active.getLine(terminal.buffer.active.viewportY)?.translateToString(true)).toBe('ROW300')
  expect(terminal.getSelection()).toBe('ROW300')
  expect(api.sessions.write).not.toHaveBeenCalled()
})

it.each(['ahead', 'unknown', 'late-resize'] as const)('live reconnect retains its honest %s continuation gap instead of signing a retained canvas recovered', async cause => {
  const first = attachment(history, 'old-tail')
  if (cause === 'unknown') {
    const raw = encoder.encode(history + 'old-tail')
    first.terminal = { type: 'unknown', reason: 'origin_unknown' }
    first.replay = [{ type: 'data', runId: session.id, startByte: 0, endByte: raw.length, dataBytes: raw }]
    first.session = { ...first.session, latestOutputBytes: raw.length }
  }
  const terminal = await ready(first)
  await act(async () => { terminal.scrollToLine(300); terminal.select(0, 300, 6) })
  const newer = attachment('\x1bcREPLACEMENT', cause === 'late-resize' ? 'old-tail' : '',
    cause === 'ahead' ? fence + 100 : cause === 'unknown' ? first.session.latestOutputBytes : fence, cause === 'late-resize' ? [
      { throughByte: fence, resizeRevision: 4, size: { cols: 80, rows: 9 } }
    ] : [])
  await deliver(snapshot(newer))
  expect(terminal.buffer.active.getLine(terminal.buffer.active.viewportY)?.translateToString(true)).toBe('ROW300')
  expect(terminal.getSelection()).toBe('ROW300')
  expect(container.textContent).toContain('existing display may be incomplete')
  expect(readTerminalViewObservation({ regionId: origin.regionId, sessionId: session.id, runId: session.id })?.acceptsInput).toBe(true)
  expect(api.sessions.write).not.toHaveBeenCalled()
})

it('live reconnect does not clear an older unfilled Runtime history gap after applying a continuous new suffix', async () => {
  const terminal = await ready(attachment(history))
  vi.spyOn(api.sessions, 'replay').mockResolvedValue({ replay: [], gap: { requestedAfterByte: fence,
    firstAvailableByte: fence + 4 } })
  await deliver(output(fence + 4, 'LIVE'))
  expect(container.textContent).toContain('Earlier scrollback is unavailable')
  await deliver(snapshot(attachment('\x1bcCURRENT-SCREEN', 'NEXT', fence + 8)))
  expect(container.textContent).toContain('Earlier scrollback is unavailable')
  expect(terminal.buffer.normal.getLine(0)?.translateToString(true)).toBe('ROW000')
  expect(api.sessions.write).not.toHaveBeenCalled()
})

it('live reconnect does not paint an alternate-screen suffix on the normal screen after a short read across resize', async () => {
  const seed = '\x1bcNORMAL'
  const terminal = await ready(attachment(seed))
  const prefix = '-PAGE\x1b[?1049'
  const first = attachment(seed, prefix)
  const beforeResize = prefix + 'h'
  const resize = { throughByte: fence + beforeResize.length, resizeRevision: 4, size: { cols: 94, rows: 24 } }
  const read = vi.spyOn(api.sessions, 'replay').mockResolvedValue({ replay: [], gap: null })
    .mockResolvedValueOnce({ replay: first.replay, gap: null })
  await deliver({ type: 'core', hostId: 'local', event: { type: 'terminal-resized', run: session.control.run,
    throughByte: resize.throughByte, resizeRevision: resize.resizeRevision, ...resize.size } })
  expect(read.mock.calls.map(call => call[1])).toEqual([fence, first.session.latestOutputBytes])
  expect(terminal.cols).toBe(resize.size.cols)
  const normal = () => terminal.buffer.normal.getLine(0)?.translateToString(true)
  expect(normal()).toBe('NORMAL-PAGE')

  // The snapshot contains the missing h, but the retained parser never entered the alternate screen.
  const reconnect = attachment(seed, beforeResize + '\x1b[HALT-ONLY', fence, [resize])
  await deliver(snapshot(reconnect))
  expect(normal()).toBe('NORMAL-PAGE')
  expect(container.textContent).toContain('existing display may be incomplete')
  await act(() => terminal.input('k', true))
  expect(vi.mocked(api.sessions.write).mock.calls.map(call => call.slice(0, 3))).toEqual([[session.control, 'k', 'user']])
  await deliver(output(reconnect.session.latestOutputBytes, '\x1b[?1049l\x1b[2;1HLIVE'))
  expect(terminal.buffer.active.type).toBe('normal')
  expect(terminal.buffer.active.getLine(1)?.translateToString(true)).toBe('LIVE')
  expect(fixture.terminals).toEqual([terminal])
})

it('live reconnect retains a malformed checkpoint failure without changing the canvas or input qualification', async () => {
  const terminal = await ready(attachment(history))
  await act(async () => { terminal.scrollToLine(300); terminal.select(0, 300, 6) })
  const invalid = attachment('\x1bcUNPROVEN')
  invalid.session = { ...invalid.session, latestOutputBytes: fence + 100 }
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  await deliver(snapshot(invalid))
  expect(warning).toHaveBeenCalledTimes(1)
  expect(terminal.buffer.active.getLine(terminal.buffer.active.viewportY)?.translateToString(true)).toBe('ROW300')
  expect(terminal.getSelection()).toBe('ROW300')
  expect(container.textContent).toContain('could not validate the terminal checkpoint')
  expect(readTerminalViewObservation({ regionId: origin.regionId, sessionId: session.id, runId: session.id })?.acceptsInput).toBe(true)
  expect(api.sessions.write).not.toHaveBeenCalled()
})

it('live reconnect does not erase an earlier missing resize after a later complete metadata suffix', async () => {
  const terminal = await ready(attachment(history))
  await act(async () => { terminal.scrollToLine(300); terminal.select(0, 300, 6) })
  await deliver({ type: 'core', hostId: 'local', event: { type: 'terminal-resized', run: session.control.run,
    throughByte: fence, resizeRevision: 5, cols: 80, rows: 9 } })
  expect(container.textContent).toContain('cannot prove continuous terminal state')
  await deliver(snapshot(attachment(history, '', fence, [
    { throughByte: fence, resizeRevision: 4, size: { cols: 80, rows: 9 } },
    { throughByte: fence, resizeRevision: 5, size: { cols: 80, rows: 9 } }
  ])))
  expect(container.textContent).toContain('cannot prove continuous terminal state')
  expect(terminal.buffer.active.getLine(terminal.buffer.active.viewportY)?.translateToString(true)).toBe('ROW300')
  expect(terminal.getSelection()).toBe('ROW300')
  expect(api.sessions.write).not.toHaveBeenCalled()
})


it('keeps an untouched suffix on wrap and accepts a selection clear during parser dispatch', async () => {
  const term = await ready(attachment('\x1bc\x1b[2;1HABCDEFGH\x1b[1;80HZ'))
  const selected = { anchor: { x: 4, y: 1 }, minimumEnd: { x: 6, y: 1 }, mode: 'normal' as const, selectAll: false }
  await act(() => term.restoreSelection(selected, true))
  await deliver(output(fence, 'X'))
  expect(term.buffer.normal.getLine(1)?.isWrapped).toBe(true)
  expect(term.getSelection()).toBe('EF')
  const earlier = term.onWriteParsed(() => term.clearSelection())
  try {
    await act(() => term.restoreSelection(selected, true))
    await deliver(output(fence + 1, 'Y'))
    expect(term.hasSelection()).toBe(false)
  } finally { earlier.dispose() }
})

it.each(['word', 'all', 'overwrite', 'same glyphs', 'append', 'new choice', 'moved rows', 'scrollback', 'column', 'resize'] as const)(
  'keeps only original selected cells across live output after a cold restore (%s)', async kind => {
    const narrow = kind === 'word'
    const initial = attachment(history + (narrow ? 'a'.repeat(65) : kind === 'all' ? '界  ' : ''))
    if (initial.terminal.type !== 'basic-vt') throw new Error('Expected the original terminal seed')
    const { checkpoint, restoreBytes } = initial.terminal
    checkpoint.readPosition = { seedId: '63d53437-6c5b-47a8-9f5f-d59c90577a32', throughByte: fence, resizeRevision: 3 }
    const write = persistReading()
    const before = await ready(initial)
    await act(() => {
      if (narrow) {
        before.restoreSelection({ anchor: { x: 1, y: 799 }, active: { x: 2, y: 798 },
          minimumEnd: { x: 65, y: 799 }, mode: 'word', selectAll: false })
        before.resize(40, 24)
        expect(before.getSelectionSnapshot()?.minimumEnd?.y).toBe(before.buffer.normal.length)
      } else if (kind === 'all') before.selectAll()
      else if (kind === 'column') before.restoreSelection({ anchor: { x: 4, y: 798 }, active: { x: 1, y: 799 },
        mode: 'column', selectAll: false })
      else before.select(0, 799, 6)
    })
    const expected = narrow ? 'W798\nROW799' + 'a'.repeat(34) : before.getSelection()
    expect(expected).not.toBe('')
    await checkpointTerminalViewReadings()
    if (narrow) {
      expect(write.mock.calls[0]?.[1]?.selection).toEqual({
        anchor: { x: 1, y: 799 }, active: { x: 2, y: 798 },
        minimumEnd: { x: 40, y: 799 }, mode: 'word', selectAll: false
      })
    }
    await act(async () => root.unmount())
    pruneTerminalRegionReading(new Set())
    fixture.terminals.length = 0
    root = createRoot(container)
    if (narrow) {
      initial.currentSize = checkpoint.size = { cols: 40, rows: 24 }
      checkpoint.resizeAfterRestoreBytes = restoreBytes.length
    }
    const restored = await ready(initial)
    expect(restored.getSelection()).toBe(expected)
    expect(restored.getSelectionPosition()?.end.y).toBe(799)
    if (narrow) {
      expect(restored.getSelectionSnapshot()).toEqual(write.mock.calls[0]?.[1]?.selection)
      expect(restored.isSelectionProtected).toBe(true)
    }
    if (kind === 'new choice') {
      await act(() => restored.select(0, 300, 6))
      await deliver(output(fence, '\rNEW-OUTPUT'))
      expect(restored.getSelection()).toBe('ROW300')
      expect(restored.isSelectionProtected).toBe(false)
    } else if (kind === 'scrollback') {
      const tail = '\r\nLATER'.repeat(30)
      await deliver(output(fence, tail))
      expect(restored.buffer.normal.baseY).toBeGreaterThan(799)
      await deliver(output(fence + tail.length, '\rNEW-OUTPUT'))
      expect(restored.getSelection()).toBe(expected)
    } else if (narrow || kind === 'all' || kind === 'append') {
      await deliver(output(fence, narrow ? '\r\nNEW-OUTPUT' : 'NEW-OUTPUT'))
      expect(restored.getSelection()).toBe(expected)
    } else {
      if (kind === 'resize') await deliver(snapshot(attachment(history, '', fence, [
        { throughByte: fence, resizeRevision: 4, size: { cols: 72, rows: 24 } }
      ])))
      expect(restored.getSelection()).toBe(expected)
      const data = kind === 'same glyphs' ? '\rROW799' : kind === 'moved rows' ? '\x1b[M' : '\rNEW-OUTPUT'
      await deliver(output(fence, data))
      expect(restored.hasSelection()).toBe(false)
      expect(restored.getSelection()).toBe('')
    }
    expect(api.sessions.write).not.toHaveBeenCalled()
  })

it('keeps a newer selection when the original read arrives late and rejects other sources and cuts', async () => {
  const term = await ready(attachment(history))
  const source = { hostId: session.hostId, sessionId: session.id, runId: session.id, runtimeId: 'original' }
  const cursor = { seedId: '63d53437-6c5b-47a8-9f5f-d59c90577a32', throughByte: fence, resizeRevision: 3 }
  const { regionId } = origin
  await act(() => term.select(0, 290, 6))
  const old = rememberTerminalRegionReading(regionId, source, cursor, term)!
  pruneTerminalRegionReading(new Set())
  let reply!: (record: TerminalRegionReadingRecord) => void
  vi.spyOn(api.ui, 'readTerminalRegionReading').mockReturnValue(new Promise(resolve => { reply = resolve }))
  const loading = loadTerminalRegionReading(regionId, source, () => true)
  await act(() => term.select(0, 300, 6))
  rememberTerminalRegionReading(regionId, source, cursor, term)
  reply(old)
  await loading
  for (const key of Object.keys(source)) {
    expect(takeTerminalRegionReading(regionId, { ...source, [key]: 'other' }, cursor, term)).toBeUndefined()
  }
  for (const changed of [{ seedId: 'other' }, { throughByte: fence + 1 }, { resizeRevision: 4 }]) {
    expect(takeTerminalRegionReading(regionId, source, { ...cursor, ...changed }, term)).toBeUndefined()
  }
  expect(takeTerminalRegionReading(regionId, source, cursor, term)?.selection).toEqual(term.getSelectionSnapshot())
})

it.each(['normal', 'reverse', 'line', 'word', 'column', 'all', 'latest'] as const)(
  'restores the persisted terminal selection after losing all canvas state (%s)', async kind => {
    const write = persistReading()
    const initial = attachment(history)
    if (initial.terminal.type !== 'basic-vt') throw new Error('Expected the original terminal seed')
    const position = { seedId: '63d53437-6c5b-47a8-9f5f-d59c90577a32', throughByte: fence, resizeRevision: 3 }
    initial.terminal.checkpoint.readPosition = position
    const before = await ready(initial)
    await act(() => {
      if (kind !== 'latest') before.scrollToLine(290)
      if (kind === 'all') before.selectAll()
      else if (kind === 'reverse') before.restoreSelection({
        anchor: { x: 0, y: 291 }, active: { x: 0, y: 290 }, mode: 'normal', selectAll: false })
      else if (kind === 'line') before.selectLines(290, 291)
      else if (kind === 'word') before.restoreSelection({
        anchor: { x: 1, y: 290 }, minimumEnd: { x: 5, y: 290 }, mode: 'word', selectAll: false })
      else if (kind === 'column') before.restoreSelection({
        anchor: { x: 1, y: 290 }, active: { x: 4, y: 291 }, mode: 'column', selectAll: false })
      else before.select(0, kind === 'latest' ? 783 : 290, 6)
    })
    const expected = before.getSelection(), snapshot = before.getSelectionSnapshot()!
    expect(expected).not.toBe('')
    const text = vi.spyOn(before, 'getSelection')
    await checkpointTerminalViewReadings()
    expect(text).not.toHaveBeenCalled()
    expect(write).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(write.mock.calls[0]![1]).length).toBeLessThan(400)
    await act(async () => root.unmount())
    pruneTerminalRegionReading(new Set())
    root = createRoot(container)
    fixture.terminals.length = 0
    const after = await ready(initial)
    expect(after.getSelection()).toBe(expected)
    expect(after.buffer.normal.viewportY).toBe(kind === 'latest' ? after.buffer.normal.baseY : 290)
    if (kind === 'all') {
      expect(after.getSelectionSnapshot()?.selectAll).toBe(false)
      await deliver(output(fence, '\r\nNEW-OUTPUT'))
      expect(after.getSelection()).toBe(expected)
    } else expect(after.getSelectionSnapshot()).toEqual(snapshot)
    if (kind !== 'all') {
      await checkpointTerminalViewReadings()
      expect(write).toHaveBeenCalledTimes(1)
    }
    await act(() => { after.clearSelection(); after.scrollToLine(after.buffer.normal.baseY) })
    expect(after.buffer.normal.viewportY).toBe(after.buffer.normal.baseY)
    await checkpointTerminalViewReadings()
    expect(write).toHaveBeenLastCalledWith(origin.regionId, null)
  })

it('rejects a controlled checkpoint when the mounted terminal cannot persist its reading, then retries that Region', async () => {
  const failure = new Error('Original reading owner is unavailable')
  const write = persistReading().mockRejectedValueOnce(failure)
  const initial = attachment(history)
  if (initial.terminal.type !== 'basic-vt') throw new Error('Expected the original terminal seed')
  initial.terminal.checkpoint.readPosition = { seedId: crypto.randomUUID(), throughByte: fence, resizeRevision: 3 }
  const terminal = await ready(initial)
  await act(() => terminal.scrollToLine(290))
  const first = checkpointTerminalViewReadings()
  expect(write).toHaveBeenCalledWith(origin.regionId, expect.objectContaining({ line: 290 }))
  await expect(first).rejects.toBe(failure)
  expect(terminal.buffer.normal.viewportY).toBe(290)
  expect(api.sessions.detach).not.toHaveBeenCalled()
  expect(terminalViewReadingsPending()).toBe(true)
  await checkpointTerminalViewReadings()
  expect(terminalViewReadingsPending()).toBe(false)
  await act(() => terminal.scrollToLine(314))
  expect(terminalViewReadingsPending()).toBe(true)
  await checkpointTerminalViewReadings()
  await checkpointTerminalViewReadings()
  expect(terminalViewReadingsPending()).toBe(false)
  expect(write).toHaveBeenCalledTimes(3)
  expect(write).toHaveBeenLastCalledWith(origin.regionId, expect.objectContaining({ line: 314 }))
  expect(api.sessions.write).not.toHaveBeenCalled()
})

it.each(['row', 'row and selection', 'selection at latest'] as const)(
  'distinguishes scrollback trimming from a new reading during save (%s)', async scenario => {
    const write = persistReading()
    const initial = attachment(history + '\r\nROW800'.repeat(24))
    if (initial.terminal.type !== 'basic-vt') throw new Error('Expected the original terminal seed')
    initial.terminal.checkpoint.historyPolicy = { status: 'observed', scrollbackRows: 800 }
    initial.terminal.checkpoint.readPosition = { seedId: crypto.randomUUID(), throughByte: fence, resizeRevision: 3 }
    const terminal = await ready(initial)
    const buffer = terminal.buffer.normal
    const following = scenario === 'selection at latest'
    await act(() => {
      if (!following) terminal.scrollToLine(290)
      if (scenario !== 'row') terminal.restoreSelection({
        anchor: { x: 0, y: 290 }, active: { x: 6, y: 290 }, minimumEnd: { x: 3, y: 290 }, mode: 'word', selectAll: false })
    })
    const suffix = '\r\nNEXT'
    for (let pass = 0; pass < 2; pass++) {
      let acknowledge!: () => void
      const receipt = new Promise<void>(resolve => { acknowledge = resolve })
      write.mockImplementationOnce(() => receipt)
      const saving = checkpointTerminalViewReadings()
      const throughByte = fence + pass * suffix.length
      expect(write).toHaveBeenLastCalledWith(origin.regionId, expect.objectContaining({ throughByte, line: following ? null : 290 - pass }))
      await deliver(output(throughByte, suffix))
      expect(buffer.baseY).toBe(800)
      expect(buffer.viewportY).toBe(following ? buffer.baseY : 289 - pass)
      expect(buffer.getLine(289 - pass)?.translateToString(true)).toBe('ROW290')
      if (scenario !== 'row') expect(terminal.getSelection()).toBe('ROW290')
      expect(terminalViewReadingsPending()).toBe(true)
      acknowledge()
      await saving
      expect.soft(terminalViewReadingsPending()).toBe(false)
    }
    // Moving back to the same numeric row now chooses a different original row.
    await act(() => {
      if (scenario === 'row') terminal.scrollToLine(289)
      else terminal.select(1, 288, 4)
    })
    expect(terminalViewReadingsPending()).toBe(true)
    await checkpointTerminalViewReadings()
    expect(terminalViewReadingsPending()).toBe(false)
    await act(() => { terminal.clearSelection(); terminal.scrollToLine(buffer.baseY) })
    expect(terminalViewReadingsPending()).toBe(true)
    await checkpointTerminalViewReadings()
    expect(write).toHaveBeenLastCalledWith(origin.regionId, null)
    expect(terminalViewReadingsPending()).toBe(false)
  })

it.each(['new line', 'return to latest', 'following output', 'unknown position'] as const)(
  'checkpoints reading during a live parser write (%s)', async scenario => {
    const write = persistReading()
    if (scenario === 'unknown position') vi.mocked(api.ui.readTerminalRegionReading).mockRejectedValueOnce(new Error('Reading unavailable'))
    const initial = attachment(history)
    if (initial.terminal.type !== 'basic-vt') throw new Error('Expected the original terminal seed')
    initial.terminal.checkpoint.readPosition = { seedId: crypto.randomUUID(), throughByte: fence, resizeRevision: 3 }
    const terminal = await ready(initial)
    const changed = scenario === 'new line' || scenario === 'return to latest'
    if (changed) {
      await act(() => terminal.scrollToLine(290))
      await checkpointTerminalViewReadings()
      expect(write).toHaveBeenCalledExactlyOnceWith(origin.regionId, expect.objectContaining({ line: 290 }))
      write.mockClear()
    }
    const parse = terminal.write.bind(terminal)
    let finish!: () => void
    vi.spyOn(terminal, 'write').mockImplementationOnce((bytes, callback) => {
      parse(bytes, () => { finish = () => callback?.() })
    })
    await act(async () => {
      receive(output(fence, 'LIVE'))
      await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    })
    if (scenario === 'new line') await act(() => { terminal.scrollToLine(314); terminal.select(0, 314, 6) })
    if (scenario === 'return to latest') {
      await act(() => terminal.scrollToLine(terminal.buffer.normal.baseY))
      expect(terminal.buffer.normal.viewportY).toBe(terminal.buffer.normal.baseY)
    }
    const pending = terminalViewReadingsPending()
    let settled = false
    const save = checkpointTerminalViewReadings().then(() => { settled = true })
    try {
      if (!changed) await vi.waitFor(() => expect(settled).toBe(true))
      expect(write).not.toHaveBeenCalled()
      await act(() => receive(output(fence + 4, 'NEXT')))
    } finally { finish() }
    await save
    expect.soft(pending).toBe(changed)
    if (scenario === 'new line') expect(write).toHaveBeenCalledExactlyOnceWith(origin.regionId,
      expect.objectContaining({ throughByte: fence + 4, line: 314, selection: terminal.getSelectionSnapshot() }))
    else if (scenario === 'return to latest') expect(write).toHaveBeenCalledExactlyOnceWith(origin.regionId, null)
    else expect(write).not.toHaveBeenCalled()
    await idle()
    expect(terminalViewReadingsPending()).toBe(false)
    expect(terminal.buffer.normal.getLine(799)?.translateToString(true)).toBe('ROW799LIVENEXT')
  })

it('clears a reading whose write landed without a receipt when the user returns to latest', async () => {
  let disk: TerminalRegionReadingRecord | null = null
  vi.spyOn(api.ui, 'readTerminalRegionReading').mockResolvedValue(null)
  const write = vi.spyOn(api.ui, 'writeTerminalRegionReading').mockImplementation(async (_id, reading) => {
    disk = reading
    if (reading) throw new Error('Lost reading receipt')
  })
  const initial = attachment(history)
  if (initial.terminal.type !== 'basic-vt') throw new Error('Expected the original terminal seed')
  initial.terminal.checkpoint.readPosition = { seedId: crypto.randomUUID(), throughByte: fence, resizeRevision: 3 }
  const terminal = await ready(initial)
  await act(() => terminal.scrollToLine(290))
  await expect(checkpointTerminalViewReadings()).rejects.toThrow('Lost reading receipt')
  expect(disk).toMatchObject({ line: 290 })
  await act(() => terminal.scrollToLine(terminal.buffer.normal.baseY))
  await checkpointTerminalViewReadings()
  expect(disk).toBeNull()
  expect(write).toHaveBeenCalledTimes(2)
  expect(terminalViewReadingsPending()).toBe(false)
})

it('re-saves the original line when an overlapping reading write loses its receipt', async () => {
  let disk: TerminalRegionReadingRecord | null = null
  let acknowledge!: () => void
  const firstReceipt = new Promise<void>(resolve => { acknowledge = resolve })
  const lost = new Error('Lost second reading receipt')
  vi.spyOn(api.ui, 'readTerminalRegionReading').mockResolvedValue(null)
  const write = vi.spyOn(api.ui, 'writeTerminalRegionReading')
    .mockImplementation(async (_id, reading) => { disk = reading })
    .mockImplementationOnce(async (_id, reading) => { disk = reading; await firstReceipt })
    .mockImplementationOnce(async (_id, reading) => { await firstReceipt; disk = reading; throw lost })
  const initial = attachment(history)
  if (initial.terminal.type !== 'basic-vt') throw new Error('Expected the original terminal seed')
  initial.terminal.checkpoint.readPosition = { seedId: crypto.randomUUID(), throughByte: fence, resizeRevision: 3 }
  const terminal = await ready(initial)
  await act(() => terminal.scrollToLine(290))
  const first = checkpointTerminalViewReadings()
  await act(() => terminal.scrollToLine(314))
  const second = checkpointTerminalViewReadings()
  acknowledge()
  await expect(first).resolves.toBeUndefined()
  await expect(second).rejects.toBe(lost)
  expect(disk).toMatchObject({ line: 314 })
  await act(() => terminal.scrollToLine(290))
  const pending = terminalViewReadingsPending()
  await checkpointTerminalViewReadings()
  expect(disk).toMatchObject({ line: 290 })
  expect(pending).toBe(true)
  expect(write).toHaveBeenCalledTimes(3)
  expect(write).toHaveBeenLastCalledWith(origin.regionId, expect.objectContaining({ line: 290 }))
  expect(terminalViewReadingsPending()).toBe(false)
})

it('restores the persisted original viewport after the Renderer forgets its Region cache', async () => {
  let saved: TerminalRegionReadingRecord | null = null
  const read = vi.spyOn(api.ui, 'readTerminalRegionReading').mockImplementation(async () => saved)
  const write = vi.spyOn(api.ui, 'writeTerminalRegionReading').mockImplementation(async (_id, value) => { saved = value })
  const initial = attachment(history)
  if (initial.terminal.type !== 'basic-vt') throw new Error('Expected the original terminal seed')
  const position = { seedId: '63d53437-6c5b-47a8-9f5f-d59c90577a32', throughByte: fence, resizeRevision: 3 }
  initial.terminal.checkpoint.readPosition = position
  const before = await ready(initial)
  await act(() => before.scrollToLine(290))
  await checkpointTerminalViewReadings()
  expect(write).toHaveBeenCalledWith(origin.regionId, expect.objectContaining({
    source: { hostId: session.hostId, sessionId: session.id, runId: session.id }, line: 290, ...position
  }))
  await act(async () => root.unmount())
  pruneTerminalRegionReading(new Set())
  root = createRoot(container)
  fixture.terminals.length = 0
  const after = await ready(initial)
  expect(after.buffer.normal.viewportY).toBe(290)
  expect(after.buffer.normal.getLine(290)?.translateToString(true)).toBe('ROW290')
  expect(read).toHaveBeenLastCalledWith(origin.regionId)
  expect(api.sessions.attach).toHaveBeenLastCalledWith(session.control, 0, { kind: 'terminal-read', position })
  await act(() => after.scrollToLine(after.buffer.normal.baseY))
  expect(after.buffer.normal.viewportY).toBe(after.buffer.normal.baseY)
  await checkpointTerminalViewReadings()
  expect(write).toHaveBeenLastCalledWith(origin.regionId, null)
})


it('keeps an unreadable saved position until the user chooses to follow the latest output', async () => {
  pruneTerminalRegionReading(new Set())
  vi.spyOn(api.ui, 'readTerminalRegionReading').mockRejectedValue(new Error('Reading storage unavailable'))
  const write = vi.spyOn(api.ui, 'writeTerminalRegionReading').mockResolvedValue()
  const terminal = await ready(attachment(history))
  expect(container.textContent).toContain('Original terminal reading position unavailable')
  await checkpointTerminalViewReadings()
  expect(write).not.toHaveBeenCalled()
  await act(() => {
    terminal.element!.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 80 }))
    terminal.scrollToBottom()
  })
  expect(container.textContent).not.toContain('Original terminal reading position unavailable')
  await checkpointTerminalViewReadings()
  await checkpointTerminalViewReadings()
  expect(write).toHaveBeenCalledExactlyOnceWith(origin.regionId, null)
  await act(() => terminal.input('approved-input', true))
  expect(vi.mocked(api.sessions.write).mock.calls[0]?.slice(0, 3)).toEqual([session.control, 'approved-input', 'user'])
})

it.each(['pointerup', 'pointercancel', 'keyup', 'wheel'] as const)(
  'cold rebuild accepts a new position only during its own gesture (%s)', async end => {
  const position = { seedId: '63d53437-6c5b-47a8-9f5f-d59c90577a32', throughByte: fence, resizeRevision: 3 }
  vi.spyOn(api.ui, 'readTerminalRegionReading').mockResolvedValue({
    source: { hostId: session.hostId, sessionId: session.id, runId: session.id }, line: 290,
    ...position, cols: 80, rows: 24, historyRows: 776
  })
  const write = vi.spyOn(api.ui, 'writeTerminalRegionReading').mockResolvedValue()
  const current = attachment(history)
  if (current.terminal.type !== 'basic-vt') throw new Error('Missing test checkpoint')
  const seedId = '9cd12b1f-e1a9-436c-8a4d-58d8d109414d'
  current.terminal.checkpoint.readPosition = { ...position, seedId }
  const view = await ready(current, undefined, Object.assign(new Error('expired'), { code: 'TERMINAL_READ_POSITION_UNAVAILABLE' }))
  const gesture = (move: boolean) => {
    const host = view.element!
    const keyboard = { bubbles: true, key: 'PageUp', shiftKey: true }
    if (end === 'wheel') host.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -80 }))
    else if (end === 'keyup') host.dispatchEvent(new KeyboardEvent('keydown', keyboard))
    else host.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    if (move) view.scrollToLine(42)
    else if (end === 'pointerup') view.select(0, 300, 6)
    if (end === 'keyup') host.dispatchEvent(new KeyboardEvent('keyup', keyboard))
    else if (end !== 'wheel') host.dispatchEvent(new Event(end, { bubbles: true }))
  }
  await act(async () => gesture(false))
  await act(() => view.scrollToLine(133))
  await checkpointTerminalViewReadings()
  expect(write).not.toHaveBeenCalled()
  expect(container.textContent).toContain('Original terminal reading position unavailable')
  if (end === 'pointerup') {
    expect(view.getSelection()).toBe('ROW300')
    await act(() => {
      view.element!.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      view.select(0, 301, 6)
      view.element!.dispatchEvent(new Event('pointerup', { bubbles: true }))
    })
    await deliver(snapshot(attachment(history, '', fence, [
      { throughByte: fence, resizeRevision: 4, size: { cols: 72, rows: 24 } }
    ])))
    expect(view.cols).toBe(72)
    expect(view.getSelection()).toBe('ROW301')
    await checkpointTerminalViewReadings()
    expect(write).not.toHaveBeenCalled()
  }
  await act(() => gesture(true))
  await checkpointTerminalViewReadings()
  expect(write).toHaveBeenCalledExactlyOnceWith(origin.regionId, expect.objectContaining({ line: 42, seedId }))
  expect(container.textContent).not.toContain('Original terminal reading position unavailable')
})

it('cold rebuild follows the current window after the same terminal host is adopted', async () => {
  // happy-dom shares event constructors between documents. Give the original
  // window distinct constructors so using it after adoption is observable.
  vi.stubGlobal('WheelEvent', class extends WheelEvent {})
  vi.stubGlobal('KeyboardEvent', class extends KeyboardEvent {})
  vi.spyOn(api.ui, 'readTerminalRegionReading').mockRejectedValue(new Error('Reading unavailable'))
  const write = vi.spyOn(api.ui, 'writeTerminalRegionReading').mockResolvedValue()
  const current = attachment(history)
  if (current.terminal.type !== 'basic-vt') throw new Error('Missing test checkpoint')
  current.terminal.checkpoint.readPosition = { seedId: '9cd12b1f-e1a9-436c-8a4d-58d8d109414d', throughByte: fence, resizeRevision: 3 }
  const view = await ready(current)
  const host = view.element!.parentElement!
  const frame = document.createElement('iframe')
  document.body.append(frame)
  const child = frame.contentDocument!, owner = child.defaultView!
  child.body.append(child.adoptNode(host))
  view.open(host)
  expect(view.element!.ownerDocument).toBe(child)
  const wheel = new owner.WheelEvent('wheel', { bubbles: true, deltaX: 80 })
  const shift = new owner.KeyboardEvent('keydown', { bubbles: true, key: 'Shift' })
  expect(wheel).not.toBeInstanceOf(WheelEvent)
  expect(shift).not.toBeInstanceOf(KeyboardEvent)
  for (const [event, line] of [[wheel, 72], [shift, 133]] as const) {
    await act(async () => { host.dispatchEvent(event) })
    await act(() => view.scrollToLine(line))
    expect(view.buffer.normal.viewportY).toBe(line)
    await checkpointTerminalViewReadings()
    expect(write).not.toHaveBeenCalled()
  }
  await act(() => view.scrollToLine(view.buffer.normal.baseY))
  await act(() => { host.dispatchEvent(new owner.WheelEvent('wheel', { bubbles: true, deltaY: 80 })) })
  await checkpointTerminalViewReadings()
  expect(write).toHaveBeenCalledExactlyOnceWith(origin.regionId, null)
})

it('keeps the old reading preference and live input when its durable checkpoint is unavailable', async () => {
  const position = { seedId: '63d53437-6c5b-47a8-9f5f-d59c90577a32', throughByte: fence, resizeRevision: 3 }
  vi.spyOn(api.ui, 'readTerminalRegionReading').mockResolvedValue({
    source: { hostId: session.hostId, sessionId: session.id, runId: session.id }, line: 290,
    ...position, cols: 80, rows: 24, historyRows: 776
  })
  const write = vi.spyOn(api.ui, 'writeTerminalRegionReading').mockResolvedValue()
  const expired = Object.assign(new Error('Original terminal read expired'), { code: 'TERMINAL_READ_POSITION_UNAVAILABLE' })
  const view = await ready(attachment(history), undefined, expired)
  expect(view.buffer.normal.viewportY).toBe(view.buffer.normal.baseY)
  expect(readTerminalViewObservation({ regionId: origin.regionId, sessionId: session.id, runId: session.id }))
    .toMatchObject({ acceptsInput: true, liveReady: true })
  expect(container.textContent).toContain('Original terminal reading position unavailable')
  await act(() => {
    view.element!.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    view.element!.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaX: 80 }))
  })
  expect(container.textContent).toContain('Original terminal reading position unavailable')
  await checkpointTerminalViewReadings()
  expect(write).not.toHaveBeenCalled()
})

it.each([1, 800])('reads selection text only on copy after hidden restoration of %i rows', async rows => {
  const write = persistReading()
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const initial = attachment(history)
  if (initial.terminal.type !== 'basic-vt') throw new Error('Expected the original terminal seed')
  initial.terminal.checkpoint.readPosition = {
    seedId: '63d53437-6c5b-47a8-9f5f-d59c90577a32', throughByte: fence, resizeRevision: 3 }
  const before = await ready(initial)
  const reads = vi.spyOn(BrowserTerminal.prototype, 'getSelection')
  await act(() => {
    before.select(0, 0, 1)
    if (rows === 1) before.select(0, 0, 6)
    else before.selectAll()
  })
  await checkpointTerminalViewReadings()
  expect(write).toHaveBeenCalledTimes(1)
  expect(JSON.stringify(write.mock.calls[0]![1]).length).toBeLessThan(400)
  expect(reads).not.toHaveBeenCalled()
  await act(async () => root.unmount())
  pruneTerminalRegionReading(new Set())
  fixture.terminals.length = 0
  root = createRoot(container)
  const restored = await ready(initial, undefined, undefined, false)
  expect(restored.getSelectionPosition()?.end.y).toBe(rows - 1)
  await deliver(output(fence, '\r\nNEW-OUTPUT'))
  expect(await ready(initial)).toBe(restored)
  expect(reads).not.toHaveBeenCalled()
  expect(copy).not.toHaveBeenCalled()
  const input = container.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')!
  await act(() => {
    for (const type of ['keydown', 'keyup']) input.dispatchEvent(new KeyboardEvent(type, {
      key: 'c', code: 'KeyC', keyCode: 67, ctrlKey: true, bubbles: true, cancelable: true }))
  })
  expect(copy).toHaveBeenCalledExactlyOnceWith(history.slice(2).split('\r\n').slice(0, rows).join('\n'))
  expect(reads).toHaveBeenCalledOnce()
  expect(api.sessions.write).not.toHaveBeenCalled()
  await act(() => restored.input('approved-input', true))
  expect(vi.mocked(api.sessions.write).mock.calls[0]?.slice(0, 3)).toEqual([session.control, 'approved-input', 'user'])
})
