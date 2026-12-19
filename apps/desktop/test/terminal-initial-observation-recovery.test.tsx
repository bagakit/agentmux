const { fixtureEpoch: _reshape_fixtureEpoch } = await vi.hoisted(async () => await import("../../../test/fixture-values.mjs"))
// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Terminal as BrowserTerminal } from '@xterm/xterm'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { inspect } from 'node:util'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentMuxFileAgentSessionStore, AgentMuxError } from '@agentmux/core'
import { createWorkspaceLayout } from '@agentmux/layout'
import { yieldTerminalWork } from '@agentmux/client-ui/terminal/replay'
import { headlessFixture, until } from '../../../packages/core/test/helpers/headless-runtime-fixture'
import { connectAgentMuxRpc } from '../../../packages/core/src/public-rpc-client'
import { bridge, owningBridge } from './fixtures/terminal-observation-bridge'
import { restoredTerminalConnection } from './fixtures/terminal-connection-event'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { TerminalView } from '../src/renderer/src/components/TerminalView'
import { TuiToolkitResult } from '../src/renderer/src/components/toolkit/TuiToolkitResult'
import type { ToolkitScriptSnapshot } from '@agentmux/core/control'
import { addWorkbenchRegion, createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { checkpointTerminalViewReadings, readTerminalViewObservation } from '../src/renderer/src/lib/terminal-view-observation'
import { DEFAULT_CONFIG } from '../src/main/config-store'
import { SESSION_EVENT_CHANNEL, type AppConfig, type RuntimeEvent, type SessionControl, type SessionSnapshot, type TerminalReadingRequest } from '../src/shared/contracts'

vi.hoisted(() => vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', false))
const fixture = vi.hoisted(() => ({ terminals: [] as BrowserTerminal[], reports: [] as import('@agentmux/core').AgentMuxClientIncidentReport[] }))
vi.mock('../src/renderer/src/lib/client-incident-recorder', async load => {
  const actual = await load<typeof import('../src/renderer/src/lib/client-incident-recorder')>()
  return { ...actual, createClientIncidentRecorder(input: Parameters<typeof actual.createClientIncidentRecorder>[0]) {
    return actual.createClientIncidentRecorder({ ...input, send: report => { fixture.reports.push(report); input.send(report) } })
  } }
})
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
  return { TerminalContextMenu: ({ children }: { children: ReactNode }) => createElement('div', null, children) }
})

const original = useAppStore.getState()
const origin = { workspaceId: 'private', tabGroupId: 'original-group', tabId: 'original-tab', regionId: 'original-region' }
let scope: Awaited<ReturnType<typeof headlessFixture>>
let owner: Awaited<ReturnType<typeof owningBridge>>
let config: AppConfig, root: Root, container: HTMLDivElement
let run: { runId: string; pid: number | null }, received: string
let release: (() => void) | undefined
let refreshObservation: (() => Promise<void>) | null = null
let disposeUi: (() => void) | undefined
const persistenceOptions = useAppStore.persist.getOptions()
const records: unknown[] = []
let observationRpc: Awaited<ReturnType<typeof connectAgentMuxRpc>> | undefined
const carrier = { remaining: 0, corrupted: 0, foreignOwners: 0, opened: 0, held: false, buffered: [] as Array<() => void> }

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('OffscreenCanvas', undefined)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ({ font: '',
    measureText: () => ({ width: 8, actualBoundingBoxDescent: 2, actualBoundingBoxAscent: 10 })
  }) as unknown as CanvasRenderingContext2D)
  fixture.terminals.length = 0; fixture.reports.length = 0; refreshObservation = null; run = undefined as never
  carrier.remaining = 0; carrier.corrupted = 0; carrier.foreignOwners = 0; carrier.opened = 0; carrier.held = false; carrier.buffered = []
  scope = await headlessFixture()
  resource({ event: 'allocated', root: scope.root, nativePid: scope.nativeProcessId, ownerPid: scope.ownerProcess.pid })
  vi.stubEnv('HOME', scope.env.HOME!)
  vi.stubEnv('AGENTMUX_STATE_DIRECTORY', scope.env.AGENTMUX_STATE_DIRECTORY!)
  vi.stubEnv('AGENTMUX_RUNTIME_DIRECTORY', scope.env.AGENTMUX_RUNTIME_DIRECTORY!)
  vi.stubEnv('AGENTMUX_SPATIAL_STATE_STORE', join(scope.root, 'spatial.json'))
  observationRpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: scope.socketPath } })
  const subscribe = observationRpc.subscribe.bind(observationRpc)
  vi.spyOn(observationRpc, 'subscribe').mockImplementation(async (method, params, handlers) => {
    if (method !== 'runtime.attachment-watch') return await subscribe(method, params, handlers)
    carrier.opened++
    let first = true
    return await subscribe(method, params, { ...handlers, onInitial(value) {
      if (carrier.foreignOwners > 0) {
        carrier.foreignOwners--; carrier.corrupted++
        const initial = value as { owner: { ownerInstanceId: string } }
        handlers.onInitial({ ...value, owner: { ...initial.owner, ownerInstanceId: 'foreign-observation-owner' } } as never)
      } else handlers.onInitial(value)
    }, onEvent(event) {
      const deliver = () => {
        if (event.type === 'snapshot' && first) {
          first = false
          if (carrier.remaining > 0) {
            carrier.remaining--; carrier.corrupted++
            // This is a real initial transfer received over Unix. Its actual Hosted
            // codec, not a fabricated Main exception, must reject the missing first part.
            handlers.onEvent({ ...event, data: { ...event.data, index: event.data.index + 1 } })
            return
          }
        }
        handlers.onEvent(event)
      }
      if (carrier.held) carrier.buffered.push(deliver)
      else deliver()
    } })
  })
  const client = await scope.client(observationRpc)
  config = { ...structuredClone(DEFAULT_CONFIG), hosts: [{ id: 'local', kind: 'local', label: 'Private proof' }],
    workspaces: [{ id: 'private', kind: 'folder', hostId: 'local', name: 'Private proof', path: scope.root }] }
  owner = await owningBridge({ client: client as never,
    store: new AgentMuxFileAgentSessionStore(scope.env.AGENTMUX_AGENT_SESSION_STORE!), config })
  resource({ event: 'bridge', root: bridge.directory })
  // Electron strips custom Error fields on rejected invoke. Fulfilled IPC data is copied.
  const invoke = bridge.invoke.getMockImplementation()!
  bridge.invoke.mockImplementation(async (...args) => {
    try { return structuredClone(await invoke(...args)) }
    catch (error) { throw new Error(error instanceof Error ? error.message : String(error)) }
  })
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
})
afterEach(async () => {
  const errors: unknown[] = []
  for (const close of [
    async () => { if (disposeUi) await act(async () => disposeUi?.()); disposeUi = undefined },
    async () => useAppStore.persist.setOptions(persistenceOptions),
    async () => { await act(async () => root?.unmount()) },
    async () => { release?.(); release = undefined },
    async () => owner?.dispose(),
    async () => { await observationRpc?.dispose(); observationRpc = undefined },
    async () => scope?.cleanup()
  ]) {
    try { await close() }
    catch (error) { errors.push(error); resource({ event: 'cleanup-error', detail: inspect(error, { depth: 8 }) }) }
  }
  resource({ event: 'released', root: scope?.root, nativePid: scope?.nativeProcessId, ownerPid: scope?.ownerProcess.pid })
  if (run?.pid) expect(() => process.kill(run.pid!, 0)).toThrow()
  useAppStore.setState(original, true)
  document.body.replaceChildren(); bridge.listeners.clear(); vi.restoreAllMocks(); vi.unstubAllEnvs()
  if (errors.length) throw new AggregateError(errors, 'Private terminal observation cleanup failed')
})

async function create(kind: 'terminal' | 'agent', output?: string, echo = false, operationId = 'original-terminal') {
  received = join(scope.root, operationId + '.bytes')
  const client = owner.client as Awaited<ReturnType<typeof scope.client>>
  const script = resolve('apps/desktop/test/fixtures/input-authority-pty.mjs')
  let control: SessionControl
  if (kind === 'terminal') {
    run = await client.createTerminal({ createOperationId: operationId, workspacePath: scope.root,
      command: process.execPath, args: [script, received, ...(output ? [output] : []), ...(echo ? ['--echo'] : [])], cols: 80, rows: 24 })
    control = { kind, hostId: 'local', runId: run.runId, run: { runId: run.runId } }
  } else {
    const session = await client.createAgent({ createOperationId: 'original-agent', providerId: 'codex', executorId: 'codex',
      workspacePath: scope.root, commandOverride: process.execPath, args: [script, received, ...(output ? [output] : [])], injectAgentMuxGuide: false, cols: 80, rows: 24 })
    run = (await client.listRuns()).find(run => run.runId === session.run.runId)!
    expect(run).toBeDefined()
    control = { kind, hostId: 'local', agentSessionId: session.agentSessionId, run: session.run }
  }
  const session = await owner.runtime.refresh(control, config)
  expect(session).toBeDefined()
  await until(() => readFile(received).catch(() => null), value => value !== null, 'private raw PTY ready')
  resource({ event: 'run', runId: run.runId, pid: run.pid })
  return session!
}
async function mount(session: SessionSnapshot, readOnly = false, visible = true) {
  const tab = createWorkbenchTab(origin.tabId, { regionId: origin.regionId, kind: session.kind,
    phase: 'attached', workspaceId: origin.workspaceId, sessionId: session.id })
  useAppStore.setState({ sessions: [session], config, tabs: { [tab.id]: tab },
    layouts: { private: createWorkspaceLayout(origin.tabGroupId, [tab.id]) }, activeWorkspaceId: 'private',
    closingWorkbenchViews: {}, regionCaretFocus: null, timelines: {}, pendingAgentLaunches: {}, recoveryCandidates: [], viewModes: {} })
  return await renderTerminal(session, origin, readOnly, visible)
}

async function renderTerminal(session: SessionSnapshot, placement: typeof origin, readOnly = false, visible = true) {
  await act(async () => root.render(createElement(TerminalView, { session, readOnly, interactiveResize: false,
    visible, autoFocus: false, themeId: config.appearance.terminalTheme, linkOrigin: placement,
    onObservationRefresh: value => { refreshObservation = value } })))
  await until(() => fixture.terminals[0]?.textarea, Boolean, 'real mounted xterm textarea')
  return fixture.terminals[0]!
}
async function bytes(expected: Buffer) {
  const observed = await until(() => readFile(received), value => value.length >= expected.length, 'original PTY received input', 5_000)
    .catch(() => readFile(received))
  expect(observed).toEqual(expected)
}

function resource(entry: Record<string, unknown>) { if (process.env.TERMINAL_RECOVERY_RESOURCES) appendFileSync(process.env.TERMINAL_RECOVERY_RESOURCES, JSON.stringify({ ...entry, workerPid: process.pid }) + '\n') }
function wait(ms: number) { return new Promise<void>(resolve => setTimeout(resolve, ms)) }
const failure = (code = 'CONTROL_CONNECTION_FAILED') => new AgentMuxError('Original output connection observation failed.', code)
function observation(session: SessionSnapshot) {
  return readTerminalViewObservation({ regionId: origin.regionId, sessionId: session.id, runId: session.control.run.runId })
}
function releaseTransfer(): void {
  carrier.held = false
  for (const deliver of carrier.buffered.splice(0)) deliver()
}
function text(terminal: BrowserTerminal): string {
  return Array.from({ length: terminal.buffer.active.length }, (_, index) => terminal.buffer.active.getLine(index)?.translateToString(true)).join('\n')
}
function visibleRows(terminal: BrowserTerminal) {
  const buffer = terminal.buffer.active
  return Array.from({ length: terminal.rows }, (_, index) => buffer.getLine(buffer.viewportY + index)?.translateToString(true))
}
async function originalRunRemains(session: SessionSnapshot, placement = origin) {
  const original = await (owner.client as Awaited<ReturnType<typeof scope.client>>).readRunReplay(session.control.run)
  expect(original.run).toMatchObject({ runId: session.control.run.runId, pid: run.pid, state: 'running', acceptedInputBytes: 0 })
  expect(useAppStore.getState().tabs[placement.tabId]!.regions[placement.regionId]).toMatchObject({ sessionId: session.id })
  expect(bridge.invoke.mock.calls.filter(call => ['sessions:write', 'sessions:paste', 'sessions:submitPrompt', 'sessions:restart', 'sessions:recover', 'sessions:snapshot'].includes(call[0]))).toEqual([])
  resource({ event: 'original-preserved', runId: run.runId, pid: run.pid, acceptedInputBytes: original.run.acceptedInputBytes,
    transferReads: carrier.opened, corruptedTransfers: carrier.corrupted })
}

it.each(['agent', 'terminal'] as const)('visible observation restores the original %s on first visible mount after a real invalid Hosted transfer', async kind => {
  const session = await create(kind)
  carrier.remaining = 1
  const attach = vi.spyOn(owner.runtime, 'attachSession'), refresh = vi.spyOn(owner.runtime, 'refreshSessionAttachment')
  const metadata = vi.spyOn(useAppStore.getState(), 'refreshSession'), recover = vi.spyOn(useAppStore.getState(), 'recoverSession')
  const terminal = await mount(session)
  await act(async () => await vi.waitFor(() => expect(observation(session)?.liveReady).toBe(true), { timeout: 5000 }))
  expect(carrier.corrupted).toBe(1); expect(carrier.opened).toBe(2)
  expect(attach).toHaveBeenCalledTimes(2); expect(refresh).toHaveBeenCalledOnce()
  expect(refresh.mock.calls[0]?.slice(0, 4)).toEqual([owner.sender.id, session.control, null, 0])
  expect(metadata).not.toHaveBeenCalled(); expect(recover).not.toHaveBeenCalled()
  expect(text(terminal)).toContain('private-input-owner-ready')
  const failed = fixture.reports.filter(report => report.kind === 'terminal-attach-failed')
  expect(failed).toHaveLength(1); expect(failed[0]?.code).toBe('CONTROL_PROTOCOL_ERROR')
  expect(fixture.reports.find(report => report.kind === 'terminal-recovered')?.relatedOccurrenceId).toBe(failed[0]!.occurrenceId)
  expect(container.querySelector('.terminal-service-window')?.textContent ?? '').not.toContain('Runtime transfer sequence')
  await mount(session, false, false); await mount(session)
  await act(async () => await wait(150))
  expect(carrier.opened).toBe(2); expect(fixture.terminals).toEqual([terminal])
  await originalRunRemains(session)
}, 30000)

it.each(['agent', 'terminal'] as const)('visible observation resumes the original hidden %s on a real hide/show demand without repeating a healthy read', async kind => {
  const session = await create(kind); carrier.remaining = 1
  const terminal = await mount(session, false, false)
  await act(async () => await vi.waitFor(() => expect(carrier.corrupted).toBe(1)))
  await act(async () => await wait(150))
  expect(observation(session)?.liveReady).toBe(false); expect(carrier.opened).toBe(1)
  await mount(session)
  await act(async () => await vi.waitFor(() => expect(observation(session)?.liveReady).toBe(true), { timeout: 5000 }))
  expect(carrier.opened).toBe(2); expect(text(terminal)).toContain('private-input-owner-ready')
  await mount(session); await act(async () => await wait(150))
  expect(carrier.opened).toBe(2); expect(fixture.terminals).toEqual([terminal])
  await originalRunRemains(session)
}, 30000)

it('visible observation gives persistent bad transfer one independent read per visible window', async () => {
  const session = await create('terminal'); carrier.remaining = Infinity
  await mount(session)
  await act(async () => await vi.waitFor(() => expect(carrier.opened).toBeGreaterThanOrEqual(2), { timeout: 5000 }))
  await act(async () => await wait(750))
  if (carrier.opened > 2) await mount(session, false, false)
  expect(carrier.opened).toBe(2); expect(carrier.corrupted).toBe(2); expect(observation(session)?.liveReady).toBe(false)
  expect(container.querySelector('.terminal-service-window')?.textContent).toContain('Runtime transfer sequence')
  await mount(session); await act(async () => await wait(150)); expect(carrier.opened).toBe(2)
  await mount(session, false, false); await mount(session)
  await act(async () => await vi.waitFor(() => expect(carrier.opened).toBe(3), { timeout: 5000 }))
  await act(async () => await wait(750)); expect(carrier.opened).toBe(3)
  expect(observation(session)?.liveReady).toBe(false)
  await originalRunRemains(session)
}, 20000)

it('visible observation refuses a foreign semantic owner on both strict opening attempts', async () => {
  const session = await create('terminal'); carrier.foreignOwners = Infinity
  const terminal = await mount(session)
  await act(async () => await vi.waitFor(() => expect(carrier.opened).toBe(2), { timeout: 5000 }))
  await act(async () => await wait(150))
  expect(carrier.corrupted).toBe(2); expect(carrier.opened).toBe(2)
  expect(observation(session)?.liveReady).toBe(false); expect(text(terminal)).not.toContain('private-input-owner-ready')
  expect(container.querySelector('.terminal-service-window')?.textContent).toContain('another owner')
  await originalRunRemains(session)
}, 20000)

it('visible observation shares a pending first read through hide/show and manual refresh before one strict reread', async () => {
  const session = await create('terminal'); carrier.remaining = 1; carrier.held = true
  const terminal = await mount(session)
  await act(async () => await vi.waitFor(() => expect(carrier.buffered.length).toBeGreaterThan(0)))
  const pending = refreshObservation!()
  expect(refreshObservation!()).toBe(pending)
  await mount(session, false, false); await mount(session); await mount(session)
  expect(carrier.opened).toBe(1)
  await act(async () => { releaseTransfer(); await pending })
  await act(async () => await vi.waitFor(() => expect(observation(session)?.liveReady).toBe(true), { timeout: 5000 }))
  expect(carrier.opened).toBe(2); expect(carrier.corrupted).toBe(1); expect(fixture.terminals).toEqual([terminal])
  await originalRunRemains(session)
}, 20000)

it('visible observation retires a hidden pending failure and releases the original late lease on unmount', async () => {
  const session = await create('terminal'); carrier.held = true
  await mount(session)
  await act(async () => await vi.waitFor(() => expect(carrier.buffered.length).toBeGreaterThan(0)))
  await mount(session, false, false)
  await act(async () => root.unmount()); root = createRoot(container)
  await act(async () => releaseTransfer())
  await vi.waitFor(() => expect(owner.runtime.resourceOwnerCounts()).toEqual({ sessionAttachmentOwners: 0, sessionAttachmentLeases: 0 }), { timeout: 5000 })
  await act(async () => await wait(150)); expect(carrier.opened).toBe(1)
  await originalRunRemains(session)
}, 20000)

async function mountToolkit(session: SessionSnapshot) {
  useAppStore.setState({ config })
  const definition = { id: 'private-tui', revision: 'original-definition', name: 'Private terminal', icon: 'terminal' as const,
    mode: 'tui' as const, enabled: true, statusBar: 'icon' as const, workspacePath: scope.root, script: 'private captured command', args: [] }
  const snapshot: ToolkitScriptSnapshot = { schema: 'agentmux.toolkit.v1', kind: 'script', toolId: definition.id,
    definition, state: 'running', reason: null, sequence: 1, consumerCount: 1, latestConfirmed: null,
    admission: { executionId: 'private-execution', invocationId: 'private-invocation', definition, expectedLatestExecutionId: null,
      target: { workspacePath: scope.root }, run: { hostId: session.hostId, runId: session.control.run.runId },
      startedAt: session.createdAt, text: '', state: 'running', reason: null } }
  const check = vi.fn(async () => {})
  await act(async () => root.render(createElement(TuiToolkitResult, { definition, active: true,
    reading: { snapshot, pending: false, error: '', sourceReason: '', check } })))
  await until(() => fixture.terminals[0]?.textarea, Boolean, 'TUI mounted the shared original terminal')
  return { terminal: fixture.terminals[0]!, check }
}

it('Toolkit Check status reconnects a failed original output in place without restarting or replacing xterm', async () => {
  const session = await create('terminal'), client = owner.client as Awaited<ReturnType<typeof scope.client>>
  const attach = vi.spyOn(owner.runtime, 'attachSession').mockRejectedValueOnce(failure('CONTROL_PROTOCOL_ERROR')).mockRejectedValueOnce(failure('CONTROL_PROTOCOL_ERROR'))
  const refresh = vi.spyOn(owner.runtime, 'refreshSessionAttachment')
  const { terminal, check } = await mountToolkit(session)
  await act(async () => await vi.waitFor(() => expect(container.querySelector('.terminal-service-window')?.textContent).toContain('Refresh observation')))
  await act(async () => await wait(650))
  expect(refresh).toHaveBeenCalledTimes(1)
  const input = terminal.textarea
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Check status"]')!.click())
  await act(async () => await vi.waitFor(() => {
    expect(Array.from({ length: terminal.buffer.active.length }, (_, index) => terminal.buffer.active.getLine(index)?.translateToString(true)).join('\n')).toContain('private-input-owner-ready')
  }))
  expect(check).toHaveBeenCalledOnce(); expect(refresh).toHaveBeenCalledTimes(2); expect(attach).toHaveBeenCalledTimes(3)
  expect(refresh.mock.calls[0]?.slice(0, 4)).toEqual([owner.sender.id, session.control, null, 0])
  expect(fixture.terminals).toEqual([terminal]); expect(terminal.textarea).toBe(input)
  expect(container.querySelector('.terminal-service-window')?.textContent ?? '').not.toContain('Attaching this Region')
  await act(async () => { terminal.input('private-after-check', true) })
  await bytes(Buffer.from('private-after-check'))
  const original = await client.readRunReplay(session.control.run)
  expect(original.run.pid).toBe(run.pid); expect(original.run.state).toBe('running')
  expect(bridge.invoke.mock.calls.filter(call => ['toolkit:run', 'toolkit:stop', 'sessions:restart', 'sessions:recover'].includes(call[0]))).toEqual([])
}, 15000)

it('Toolkit Check status shares the original pending first attachment request', async () => {
  const session = await create('terminal'), held = new Promise<void>(resolve => { release = resolve })
  const originalAttach = owner.runtime.attachSession.bind(owner.runtime)
  const attach = vi.spyOn(owner.runtime, 'attachSession').mockImplementation(async (...args) => { await held; return await originalAttach(...args) })
  const refresh = vi.spyOn(owner.runtime, 'refreshSessionAttachment')
  const { terminal } = await mountToolkit(session)
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Check status"]')!.click())
  expect(attach).toHaveBeenCalledOnce(); expect(refresh).not.toHaveBeenCalled()
  await act(async () => { release!(); release = undefined })
  await act(async () => await vi.waitFor(() => {
    expect(Array.from({ length: terminal.buffer.active.length }, (_, index) => terminal.buffer.active.getLine(index)?.translateToString(true)).join('\n')).toContain('private-input-owner-ready')
  }))
  expect(fixture.terminals).toEqual([terminal]); expect(attach).toHaveBeenCalledOnce(); expect(refresh).not.toHaveBeenCalled()
}, 15000)

it('promotes the selected terminal while background first reads are saturated and drops closed readers', async () => {
  const sessions: SessionSnapshot[] = []
  for (let i = 0; i < 5; i++) sessions.push(await create('terminal', undefined, false, `opening-${i}`))
  const selected = sessions[4]!, closed = sessions[3]!
  useAppStore.setState({ sessions, config })
  const { promise, resolve } = Promise.withResolvers<void>()
  const original = owner.runtime.attachSession.bind(owner.runtime)
  const started: string[] = []
  const attach = vi.spyOn(owner.runtime, 'attachSession').mockImplementation(async (...args) => {
    started.push(args[1].run.runId)
    if (args[1].run.runId !== selected.control.run.runId) await promise
    return await original(...args)
  })
  const show = (front?: SessionSnapshot) => act(async () => root.render(sessions
    .filter(session => !front || session !== closed)
    .map(session => createElement(TerminalView, { key: session.id, session, interactiveResize: false,
      visible: session === front, autoFocus: false, themeId: config.appearance.terminalTheme }))))
  try {
    await show()
    await vi.waitFor(() => expect(started.length).toBeGreaterThan(0))
    expect(started).toEqual(sessions.slice(0, 2).map(session => session.control.run.runId))
    await show(selected)
    await act(async () => await vi.waitFor(() => expect(text(fixture.terminals[4]!)).toContain('private-input-owner-ready')))
    expect(started).toEqual([sessions[0]!, sessions[1]!, selected].map(session => session.control.run.runId))
  } finally { resolve() }
  await act(async () => await vi.waitFor(() => expect(owner.runtime.resourceOwnerCounts().sessionAttachmentLeases).toBe(4)))
  expect(attach).toHaveBeenCalledTimes(4)
  expect(new Set(started)).toEqual(new Set(sessions.filter(session => session !== closed).map(session => session.control.run.runId)))
  await act(async () => root.render(null))
  await vi.waitFor(() => expect(owner.runtime.resourceOwnerCounts().sessionAttachmentLeases).toBe(0))
})

it.each(['CONTROL_CONNECTION_FAILED', 'CONTROL_TIMEOUT'])('automatically restores the original private PTY output after repeated %s through the mounted Main consumer without metadata scans, input or restart', async code => {
  const session = await create('agent'), client = owner.client as Awaited<ReturnType<typeof scope.client>>
  const attach = vi.spyOn(owner.runtime, 'attachSession').mockRejectedValueOnce(failure(code)).mockRejectedValueOnce(failure(code))
  const refresh = vi.spyOn(owner.runtime, 'refreshSessionAttachment')
  const metadata = vi.spyOn(useAppStore.getState(), 'refreshSession')
  const recover = vi.spyOn(useAppStore.getState(), 'recoverSession')
  const terminal = await mount(session)
  await act(async () => await vi.waitFor(() => expect(observation(session)?.liveReady).toBe(true), { timeout: 5000 }))
  expect(refresh).toHaveBeenCalledTimes(2)
  expect(refresh.mock.calls.every(call => call[0] === owner.sender.id && JSON.stringify(call[1]) === JSON.stringify(session.control) && call[2] === null && call[3] === 0)).toBe(true)
  expect(attach).toHaveBeenCalledTimes(3)
  expect(metadata).not.toHaveBeenCalled(); expect(recover).not.toHaveBeenCalled()
  expect(fixture.terminals).toEqual([terminal])
  expect(Array.from({ length: terminal.buffer.active.length }, (_, index) => terminal.buffer.active.getLine(index)?.translateToString(true)).join('\n')).toContain('private-input-owner-ready')
  const original = await client.readRunReplay(session.control.run)
  expect(original.run.pid).toBe(run.pid); expect(original.run.state).toBe('running')
  expect(original.run.acceptedInputBytes).toBe(0)
  expect(useAppStore.getState().tabs[origin.tabId]!.regions[origin.regionId]).toMatchObject({ sessionId: session.id })
  expect(bridge.invoke.mock.calls.filter(call => ['sessions:write', 'sessions:paste', 'sessions:restart', 'sessions:recover'].includes(call[0]))).toEqual([])
  const failed = fixture.reports.filter(report => report.kind === 'terminal-attach-failed')
  const recovered = fixture.reports.find(report => report.kind === 'terminal-recovered')!
  expect(failed).toHaveLength(2)
  expect(recovered.relatedOccurrenceId).toBe(failed[1]!.occurrenceId)
  await act(async () => { await refreshObservation!() })
  const independent = fixture.reports.filter(report => report.kind === 'terminal-refresh' && report.stage === 'refresh-requested').at(-1)!
  expect(independent.relatedOccurrenceId).toBeNull()
  owner.sender.send(SESSION_EVENT_CHANNEL, { type: 'core', hostId: session.hostId, event: { type: 'attachment-state',
    state: 'unavailable', run: session.control.run, afterByte: original.run.latestOutputBytes,
    diagnostic: { code: 'CONTROL_CONNECTION_FAILED', message: 'Established Core observation owns recovery.' } } })
  await act(async () => await wait(600))
  expect(refresh).toHaveBeenCalledTimes(3)
  expect(fixture.reports.filter(report => report.kind === 'terminal-attach-failed').at(-1)!.relatedOccurrenceId).toBeNull()
}, 30000)

it('holds the actual first request slot across manual refresh and a pending reply, then releases a late lease on unmount', async () => {
  const session = await create('terminal'), held = new Promise<void>(resolve => { release = resolve })
  const attach = owner.runtime.attachSession.bind(owner.runtime)
  const attaching = vi.spyOn(owner.runtime, 'attachSession').mockImplementation(async (...args) => { await held; return await attach(...args) })
  const refresh = vi.spyOn(owner.runtime, 'refreshSessionAttachment')
  await mount(session)
  expect(refreshObservation).toBeTypeOf('function')
  const pending = refreshObservation!()
  await act(async () => await wait(650))
  expect(attaching).toHaveBeenCalledTimes(1); expect(refresh).not.toHaveBeenCalled()
  await act(async () => root.unmount()); root = createRoot(container)
  release!(); release = undefined
  await pending
  await vi.waitFor(() => expect(owner.runtime.resourceOwnerCounts()).toEqual({ sessionAttachmentOwners: 0, sessionAttachmentLeases: 0 }))
}, 15000)

it('completes a Main attachment refresh between continuing writes from the same private PTY', async () => {
  const output = join(scope.root, 'output-during-refresh.txt')
  const session = await create('terminal', output)
  const terminal = await mount(session)
  await act(async () => await until(() => observation(session)?.liveReady, Boolean, 'initial live observation'))
  const first = 'BEFORE-REFRESH', second = 'WHILE-REFRESHING', third = 'AFTER-REFRESH-RECEIPT'
  const callbacks = new Map<string, () => void>()
  const write = terminal.write.bind(terminal)
  const gatedWrite = vi.spyOn(terminal, 'write').mockImplementation((data, callback) => {
    const decoded = typeof data === 'string' ? data : new TextDecoder().decode(data)
    const marker = [first, second, third].find(value => decoded.includes(value))
    write(data, callback && marker ? () => {
      callbacks.set(marker, () => { callbacks.delete(marker); callback() })
    } : callback)
  })
  const attach = owner.runtime.refreshSessionAttachment.bind(owner.runtime)
  let receipt: Awaited<ReturnType<typeof attach>> | undefined
  const heldReply = new Promise<void>(resolve => { release = resolve })
  const refresh = vi.spyOn(owner.runtime, 'refreshSessionAttachment').mockImplementation(async (...args) => {
    receipt = await attach(...args)
    await heldReply
    return receipt
  })
  const replay = vi.spyOn(owner.runtime, 'readSessionReplay')
  const waitedForWrite = (marker: string) => until(() => callbacks.get(marker), Boolean, `xterm parsed ${marker}`)
  const reachedMain = (marker: string) => until(() => {
    for (const [channel, value] of owner.sender.send.mock.calls) {
      if (channel !== SESSION_EVENT_CHANNEL) continue
      const event = (value as RuntimeEvent).event
      if (event.type === 'terminal-output' && event.run.runId === session.control.run.runId &&
        new TextDecoder().decode(event.dataBytes).includes(marker)) return event.evidence?.outputByteRange?.endByte
    }
    return undefined
  }, Boolean, `Main delivered ${marker}`)
  let completed = false
  try {
    await act(async () => {
      await writeFile(output, first + '\r\n')
      const confirmFirst = await waitedForWrite(first)
      const firstThroughByte = await reachedMain(first)
      void refreshObservation!().then(() => { completed = true })
      await writeFile(output, second + '\r\n')
      await reachedMain(second)
      expect(refresh).not.toHaveBeenCalled()
      confirmFirst!()
      await waitedForWrite(second)
      await until(() => receipt, Boolean, 'Main acquired the original refresh receipt')
      expect(refresh.mock.calls.map(call => call.slice(0, 4))).toEqual([
        [owner.sender.id, session.control, receipt!.attachmentId, firstThroughByte]
      ])
      await writeFile(output, third + '\r\n')
      await reachedMain(third)
      release!()
      await yieldTerminalWork()
      callbacks.get(second)!()
      await until(() => completed, Boolean, 'original refresh completes with another accepted write queued')
      await waitedForWrite(third)
    })
    expect(text(terminal)).toContain([first, second, third].join('\n'))
    expect(fixture.terminals).toEqual([terminal])
    expect(observation(session)).toMatchObject({ liveReady: true, acceptsInput: true })
    expect(replay).not.toHaveBeenCalled()
    await originalRunRemains(session)
  } finally {
    gatedWrite.mockRestore()
    await act(async () => {
      release?.()
      for (const callback of callbacks.values()) callback()
      await yieldTerminalWork()
    })
  }
}, 15000)

it.each([1, 1024])('refreshes the exact original after a settled live parser write fails beside %i unrelated rows', async rows => {
  const output = join(scope.root, 'refresh-after-parser-failure.txt')
  const session = await create('terminal', output, true)
  const terminal = await mount(session)
  await act(async () => await until(() => observation(session)?.liveReady, Boolean, 'initial live observation'))
  const client = owner.client as Awaited<ReturnType<typeof scope.client>>
  const other = await client.createTerminal({ createOperationId: 'neighbor', workspacePath: scope.root, command: process.execPath,
    args: ['-e', "process.stdout.write('unrelated\\n'.repeat(Number(process.argv[1])) + 'NEIGHBOR'); process.stdin.resume()", String(rows)], cols: 80, rows: 24 })
  const neighbor = await owner.runtime.refresh({ kind: 'terminal', hostId: 'local', runId: other.runId, run: { runId: other.runId } }, config)
  const adjacent = createRoot(document.body.appendChild(document.createElement('div')))
  disposeUi = () => adjacent.unmount()
  await act(async () => adjacent.render(createElement(TerminalView, { session: neighbor!, interactiveResize: false,
    visible: true, autoFocus: false, themeId: config.appearance.terminalTheme, linkOrigin: { ...origin, regionId: 'neighbor' } })))
  await act(async () => await until(() => fixture.terminals[1] && text(fixture.terminals[1]), value => value?.includes('NEIGHBOR') === true,
    'visible unrelated PTY history'))
  const second = fixture.terminals[1]!
  expect(second.buffer.active.length).toBeGreaterThanOrEqual(rows)
  const neighborWrite = vi.spyOn(second, 'write')
  const extraReplay = vi.spyOn(owner.runtime, 'readSessionReplay')
  const ready = 'private-input-owner-ready'
  expect(text(terminal)).toContain(ready)
  await act(async () => terminal.select(0, 0, ready.length))
  const cursor = (await client.readRunReplay(session.control.run)).run.latestOutputBytes
  const nativeRefresh = owner.runtime.refreshSessionAttachment.bind(owner.runtime)
  const refresh = vi.spyOn(owner.runtime, 'refreshSessionAttachment')
  const write = terminal.write.bind(terminal)
  const partial = 'PARTIAL-ORIGINAL-PARSER-OUTPUT'
  const broken = 'ORIGINAL-LIVE-PARSER-FAULT'
  const faultyWrite = vi.spyOn(terminal, 'write').mockImplementation((data, callback) => {
    const decoded = typeof data === 'string' ? data : new TextDecoder().decode(data)
    const failedAt = decoded.indexOf(broken)
    if (failedAt >= 0) {
      write(decoded.slice(0, failedAt))
      throw Object.assign(new Error('Original live parser write failed'), { code: 'EIO' })
    }
    return write(data, callback)
  })
  const query = '\x1b[5n'
  const reply = '\x1b[0n'
  await writeFile(output, partial + broken + query + '\r\n')
  await act(async () => await until(() => fixture.reports.find(report => report.stage === 'observation-unavailable' && report.code === 'EIO'),
    Boolean, 'original parser failure is reported'))
  await act(async () => await until(() => text(terminal), value => value.includes(partial), 'the failed write applied only its prefix'))
  expect(fixture.reports.find(report => report.stage === 'observation-unavailable' && report.code === 'EIO')).toMatchObject({
    kind: 'terminal-continuation-unavailable', runId: session.control.run.runId, regionId: origin.regionId,
    metadata: { cursorBytes: cursor, parserAppliedBytes: cursor }
  })
  expect(text(terminal)).not.toContain(broken)
  expect(container.querySelector('.terminal-service-window')?.textContent).toContain('Original live parser write failed')
  expect(observation(session)).toMatchObject({ liveReady: true, acceptsInput: true })
  faultyWrite.mockRestore()

  carrier.remaining = 1
  await act(async () => { await refreshObservation!() })
  expect(refresh, 'A settled parser error must not prevent the exact original refresh').toHaveBeenCalledOnce()
  const attachmentId = refresh.mock.calls[0]?.[2]
  expect(refresh.mock.calls[0]?.slice(0, 4)).toEqual([owner.sender.id, session.control, expect.any(String), cursor])
  expect(carrier.corrupted).toBe(1)
  expect(fixture.reports.find(report => report.stage === 'refresh-failed')).toMatchObject({
    code: 'CONTROL_PROTOCOL_ERROR', metadata: { cursorBytes: cursor, parserAppliedBytes: cursor }
  })
  expect(observation(session)).toMatchObject({ liveReady: true, acceptsInput: true })
  expect(terminal.getSelection()).toBe(ready)

  for (const reason of ['unknown', 'policy', 'truncated']) {
    refresh.mockImplementationOnce(async (...args) => {
      const snapshot = await nativeRefresh(...args)
      if (snapshot.terminal.type !== 'basic-vt') throw new Error('Private PTY did not supply the original seed')
      if (reason === 'unknown') snapshot.terminal = { type: 'unknown', reason: 'origin_unknown' }
      else if (reason === 'policy') delete snapshot.terminal.checkpoint.historyPolicy
      else snapshot.replay = []
      return snapshot
    })
    await act(async () => { await refreshObservation!() })
    expect(refresh.mock.calls.at(-1)?.slice(0, 4)).toEqual([owner.sender.id, session.control, attachmentId, cursor])
    expect(fixture.reports.some(report => report.stage === 'refresh-completed')).toBe(false)
    expect(terminal.getSelection()).toBe(ready)
    expect(observation(session)).toMatchObject({ liveReady: true, acceptsInput: true })
  }
  const queued = 'QUEUED-ORIGINAL-WHILE-PARSER-CUT-UNCONFIRMED'
  const resumedWrite = vi.spyOn(terminal, 'write')
  await writeFile(output, queued + query + '\r\n')
  await act(async () => await until(() => owner.sender.send.mock.calls.some(([channel, value]) => {
    const event = (value as RuntimeEvent).event
    return channel === SESSION_EVENT_CHANNEL && event.type === 'terminal-output' &&
      event.run.runId === session.control.run.runId && new TextDecoder().decode(event.dataBytes).includes(queued)
  }), Boolean, 'Main delivers the later live output while the parser cut is unconfirmed'))
  await act(async () => await wait(50))
  expect(resumedWrite, 'Queued output must not replay a partially applied write before a fresh Run observation').not.toHaveBeenCalled()

  await act(async () => { await Promise.all([refreshObservation!(), refreshObservation!()]) })
  expect(refresh).toHaveBeenCalledTimes(5)
  expect(refresh.mock.calls.at(-1)?.slice(0, 4)).toEqual([owner.sender.id, session.control, attachmentId, cursor])
  expect(fixture.terminals).toEqual([terminal, second])
  expect(terminal.getSelection()).toBe(ready)
  const refreshed = await refresh.mock.results.at(-1)!.value
  const replay = await client.readRunReplay(session.control.run)
  const raw = replay.replay.map(chunk => chunk.data).join('')
  expect(raw).toContain(partial + broken + query)
  expect(raw).toContain(queued + query)
  expect(refreshed.gap).toBeFalsy()
  expect(refreshed.terminal).toMatchObject({ type: 'basic-vt', checkpoint: { throughByte: cursor, runId: run.runId } })
  const visible = () => visibleRows(terminal)
  expect(visible().slice(0, 3)).toEqual([ready, partial + broken, queued])
  expect(fixture.reports.filter(report => report.stage === 'refresh-completed')).toHaveLength(1)
  expect(text(terminal).split(partial)).toHaveLength(2)
  expect(text(terminal).split(queued)).toHaveLength(2)
  expect(fixture.reports.find(report => report.stage === 'refresh-completed')?.metadata).toMatchObject({
    cursorBytes: refreshed.session.latestOutputBytes, parserAppliedBytes: refreshed.session.latestOutputBytes
  })
  await bytes(Buffer.from(reply))
  await act(async () => await until(() => text(terminal), value => value.includes('echo:1b5b306e'), 'one live reply'))
  const after = 'LIVE-FROM-ORIGINAL-AFTER-REFRESH'
  await writeFile(output, after + '\r\n')
  await act(async () => await until(() => text(terminal), value => value.includes(after), 'later original live output'))
  await act(async () => { await refreshObservation!() })
  expect(visible().slice(0, 5)).toEqual([ready, partial + broken, queued, 'echo:1b5b306e', after])
  expect(terminal.getSelection()).toBe(ready)
  const selection = terminal.getSelection()
  expect(extraReplay).not.toHaveBeenCalled()
  expect(neighborWrite).not.toHaveBeenCalled()
  expect(text(second)).toContain('NEIGHBOR')
  expect(refresh).toHaveBeenCalledTimes(6)
  const written = resumedWrite.mock.calls.reduce((n, [data]) => n + (typeof data === 'string' ? Buffer.byteLength(data) : data.byteLength), 0)
  expect(refreshed.terminal.type).toBe('basic-vt')
  if (refreshed.terminal.type === 'basic-vt') {
    expect(written).toBe(refreshed.terminal.restoreBytes.byteLength + (await client.readRunReplay(session.control.run)).run.latestOutputBytes - cursor)
  }
  await act(async () => terminal.input('k', true))
  await act(async () => await until(visible, rows => rows.includes('echo:6b'), 'original PTY echoes the key'))
  await bytes(Buffer.from(reply + 'k'))
  const accepted = await client.readRunReplay(session.control.run)
  expect(accepted.run).toMatchObject({ runId: run.runId, pid: run.pid, state: 'running', acceptedInputBytes: 5 })
  expect(useAppStore.getState().tabs[origin.tabId]!.regions[origin.regionId]).toMatchObject({ sessionId: session.id })
  resource({ event: 'parser-repaired', runId: run.runId, pid: run.pid, cursor, through: refreshed.session.latestOutputBytes,
    acceptedInputBytes: accepted.run.acceptedInputBytes, visible: visible().filter(Boolean), selection,
    unrelatedRows: rows, written, refreshes: refresh.mock.calls.length, unrelatedWrites: neighborWrite.mock.calls.length })
}, 30000)

async function interruptCheckpoint(terminal: BrowserTerminal) {
  const write = terminal.write.bind(terminal)
  const attempt = vi.spyOn(terminal, 'write').mockImplementationOnce(data => {
    write(data.slice(0, 8))
    throw Object.assign(new Error('Interrupted checkpoint'), { code: 'EIO' })
  })
  await act(async () => { await refreshObservation!() })
  expect(fixture.reports.at(-1)?.stage).toBe('refresh-failed')
  attempt.mockRestore()
}

it.each(['original', 'reselected', 'trimmed', 'evicted', 'during replay'])(
  'preserves reading when a settled live parser write fails after scrolling (%s)', async scenario => {
    const output = join(scope.root, 'scroll-before-failure.txt')
    const session = await create('terminal', output)
    const terminal = await mount(session)
    await act(async () => await until(() => observation(session)?.liveReady, Boolean, 'initial live observation'))
    const full = scenario === 'trimmed' || scenario === 'evicted'
    if (full) {
      const limit = terminal.options.scrollback!
      await writeFile(output, 'row\n'.repeat(limit + terminal.rows) + 'FULL\n')
      await act(async () => await until(() => terminal.buffer.active.baseY, y => y === limit, 'real xterm history trim'))
    }
    const ready = 'private-input-owner-ready'
    if (!full) await act(async () => terminal.select(0, 0, ready.length))
    const write = terminal.write.bind(terminal)
    const broken = 'TAIL-OF-PARTIAL-WRITE'
    const fail = vi.spyOn(terminal, 'write').mockImplementation((data, callback) => {
      const str = typeof data === 'string' ? data : new TextDecoder().decode(data)
      const at = str.indexOf(broken)
      if (at < 0) return write(data, callback)
      write(str.slice(0, at))
      throw Object.assign(new Error('Scrolled before failing'), { code: 'EIO' })
    })
    await writeFile(output, 'row\n'.repeat(30) + 'PREFIX' + broken + '\n')
    await act(async () => await until(() => terminal.buffer.active, buffer =>
      buffer.getLine(buffer.baseY + buffer.cursorY)?.translateToString(true) === 'PREFIX', 'scrolling partial write'))
    fail.mockRestore()
    if (scenario === 'reselected' || full) await act(async () => {
      terminal.scrollToLine(2)
      terminal.select(0, scenario === 'evicted' ? 0 : 4, 3)
    })
    const before = terminal.buffer.active.baseY
    const selected = terminal.getSelection()
    const top = terminal.buffer.active.viewportY
    expect(before).toBeGreaterThan(4)
    if (scenario === 'reselected' || full) {
      expect(selected).toBe('row')
      expect(top).toBe(2)
    } else expect(selected).toBe(ready)
    if (full) await interruptCheckpoint(terminal)
    if (scenario === 'during replay') {
      vi.spyOn(terminal, 'write').mockImplementationOnce((data, callback) => write(data, () => {
        terminal.element!.dispatchEvent(new Event('pointerdown', { bubbles: true }))
        terminal.select(0, 0, 7)
        callback?.()
      }))
    }
    await act(async () => { await refreshObservation!() })
    expect(text(terminal)).toContain('PREFIX' + broken)
    if (scenario === 'evicted') {
      expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe('row')
      expect(terminal.getSelection()).toBe('')
    } else {
      expect(terminal.getSelection()).toBe(scenario === 'during replay' ? 'private' : selected)
      expect(terminal.getSelectionPosition()?.start.y).toBe(full ? 3 : scenario === 'reselected' ? 4 : 0)
    }
    expect(terminal.buffer.active.viewportY).toBe(full ? 1 : scenario === 'reselected' ? top : before + 1)
    await originalRunRemains(session)
    resource({ event: 'parser-reading', scenario, before, top, after: terminal.buffer.active.baseY,
      viewport: terminal.buffer.active.viewportY, selected: terminal.getSelectionPosition()?.start.y })
  }, 30000
)

it.each(['automatic', 'interrupted again', 'split query'])(
  'keeps queued protocol ownership when a settled live parser write fails before reconnect (%s)', async scenario => {
    const output = join(scope.root, 'automatic-repair.txt')
    const session = await create('terminal', output, true)
    const terminal = await mount(session)
    const client = owner.client as Awaited<ReturnType<typeof scope.client>>
    await act(async () => await until(() => observation(session)?.liveReady, Boolean, 'original PTY attached'))
    const { run: original } = await client.readRunReplay(session.control.run)
    expect(original.terminalReplyProfile).toBeUndefined()
    const before = original.latestOutputBytes
    const write = terminal.write.bind(terminal)
    const queued = 'QUEUED-TEST'
    let failures = 0
    vi.spyOn(terminal, 'write').mockImplementation((data, callback) => {
      const str = typeof data === 'string' ? data : new TextDecoder().decode(data)
      const fault = !failures ? str.indexOf('FAULT') : failures === 1 && scenario === 'interrupted again' ? str.indexOf(queued) : -1
      if (fault < 0) return write(data, callback)
      write(str.slice(0, fault + (failures ? 3 : 0)))
      failures++
      throw Object.assign(new Error('Partial write #' + failures), { code: 'EIO' })
    })
    const split = scenario === 'split query'
    await writeFile(output, 'PREFIX-FAULT' + (split ? '\x1b[' : '\x1b[5n\n'))
    await act(async () => await until(() => text(terminal), value => value.includes('PREFIX-'), 'initial failed write'))
    await writeFile(output, (split ? '5n\n' : '\x1b[5n') + queued + '\n')
    await act(async () => await until(() => owner.sender.send.mock.calls.some(([channel, value]) => {
      const event = (value as RuntimeEvent).event
      return channel === SESSION_EVENT_CHANNEL && event.type === 'terminal-output' &&
        event.run.runId === run.runId && new TextDecoder().decode(event.dataBytes).includes(queued)
    }), Boolean, 'queued live query reached Main'))
    const nativePid = scope.nativeProcessId
    await act(async () => { await scope.restart(); await client.connectRuntime() })
    if (scenario === 'interrupted again') {
      await act(async () => await until(() => fixture.reports.find(report => report.stage === 'replay-failed'),
        Boolean, 'second parser interruption'))
      expect(await readFile(received)).toHaveLength(0)
      expect(fixture.reports.find(report => report.stage === 'replay-failed')?.metadata).toMatchObject({
        cursorBytes: before, parserAppliedBytes: before
      })
      await writeFile(output, 'LATE-LIVE\n')
      await act(async () => await until(() => client.readRunReplay(session.control.run),
        receipt => receipt.replay.some(chunk => chunk.data.includes('LATE-LIVE')), 'late original output'))
      await act(async () => { await refreshObservation!() })
      expect(text(terminal)).toContain('LATE-LIVE')
    }
    const userKey = async () => {
      await act(async () => terminal.input('k', true))
      await act(async () => await until(() => text(terminal), value => value.includes('echo:6b'), 'original user key'))
    }
    if (split) {
      // The failed write's CSI prefix is history. Fence its live tail with a real PTY round trip
      // before issuing a complete live query with the same expected response.
      await act(async () => await until(() => text(terminal), value => value.includes(queued), 'repaired query tail'))
      await userKey()
      await bytes(Buffer.from('k'))
      await writeFile(output, '\x1b[5n')
    }
    await act(async () => await until(() => text(terminal), value => value.includes('echo:1b5b306e'), 'one original DSR echo'))
    await act(async () => { await refreshObservation!() })
    const screen = text(terminal)
    expect(screen).toContain('PREFIX-FAULT\n' + queued + '\n')
    expect(screen.split('PREFIX-')).toHaveLength(2)
    expect(screen.split('QUE')).toHaveLength(2)
    expect(failures).toBe(scenario === 'interrupted again' ? 2 : 1)
    expect(scope.nativeProcessId).toBe(nativePid)
    if (!split) await userKey()
    await bytes(Buffer.from(split ? 'k\x1b[0n' : '\x1b[0nk'))
    const accepted = await client.readRunReplay(session.control.run)
    expect(accepted.run).toMatchObject({ runId: run.runId, pid: run.pid, state: 'running', acceptedInputBytes: 5 })
    resource({ event: 'repair-reconnected', scenario, failures, nativePid, runId: run.runId, pid: run.pid,
      acceptedInputBytes: accepted.run.acceptedInputBytes, screen: screen.trim() })
  }, 40000
)

it.each(['retained', 'newer intent'])(
  'retains the original reading across a second checkpoint failure (%s)', async scenario => {
    const output = join(scope.root, 'checkpoint-interruption.txt')
    const session = await create('terminal', output)
    const terminal = await mount(session)
    await act(async () => await until(() => observation(session)?.liveReady, Boolean, 'original live observation'))
    await writeFile(output, Array.from({ length: 46 }, (_, i) => 'LOG' + i.toString().padStart(2, '0') + '\n').join(''))
    await act(async () => await until(() => text(terminal), value => value.includes('LOG45'), 'confirmed original history'))
    const top = () => terminal.buffer.active.getLine(terminal.buffer.active.viewportY)?.translateToString(true)
    await act(async () => { terminal.scrollToLine(2); terminal.select(0, 4, 5) })
    expect([top(), terminal.getSelection()]).toEqual(['LOG01', 'LOG03'])
    const write = terminal.write.bind(terminal)
    const fail = vi.spyOn(terminal, 'write').mockImplementationOnce(data => {
      write(data.slice(0, 6))
      throw Object.assign(new Error('Partial live write'), { code: 'EIO' })
    })
    await writeFile(output, 'PREFIX-TAIL\n')
    await act(async () => await until(() => text(terminal), value => value.includes('PREFIX'), 'partial live write'))
    fail.mockRestore()
    await interruptCheckpoint(terminal)
    await act(async () => await until(() => text(terminal), value => !value.includes('LOG01'), 'temporary canvas'))
    expect(observation(session)?.acceptsInput).toBe(true)
    if (scenario === 'newer intent') await act(async () => {
      terminal.element!.dispatchEvent(new Event('wheel', { bubbles: true }))
    })
    await act(async () => { await refreshObservation!() })
    expect(text(terminal)).toContain('PREFIX-TAIL')
    if (scenario === 'retained') expect([top(), terminal.getSelection()]).toEqual(['LOG01', 'LOG03'])
    else {
      expect(terminal.buffer.active.viewportY).toBe(terminal.buffer.active.baseY)
      expect(terminal.getSelection()).toBe('')
    }
    await originalRunRemains(session)
  }, 30000
)

it('bounds one failure window and re-arms only after the failed consumer is shown again', async () => {
  const session = await create('terminal')
  vi.spyOn(owner.runtime, 'attachSession').mockRejectedValue(failure())
  const refresh = vi.spyOn(owner.runtime, 'refreshSessionAttachment')
  await mount(session)
  await act(async () => await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(3), { timeout: 5000 }))
  await act(async () => await wait(800))
  expect(refresh).toHaveBeenCalledTimes(3)
  await mount(session, false, false)
  await act(async () => await wait(650))
  expect(refresh).toHaveBeenCalledTimes(3)
  await mount(session)
  await act(async () => await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(4), { timeout: 1600 }))
}, 15000)

it('connection restoration re-arms an exhausted original terminal through the actual Host event bridge exactly once', async () => {
  const output = join(scope.root, 'reconnected-output.txt')
  const session = await create('terminal', output)
  const originalAttach = owner.runtime.attachSession.bind(owner.runtime)
  const attaching = vi.spyOn(owner.runtime, 'attachSession').mockRejectedValue(failure())
  const refresh = vi.spyOn(owner.runtime, 'refreshSessionAttachment')
  const terminal = await mount(session)
  await act(async () => await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(3), { timeout: 5000 }))
  await act(async () => await wait(650))
  expect(attaching).toHaveBeenCalledTimes(4); expect(observation(session)?.liveReady).toBe(false)
  attaching.mockImplementation(originalAttach)
  const restored = (hostId: string) => owner.sender.send(SESSION_EVENT_CHANNEL, restoredTerminalConnection(hostId))
  await act(async () => { restored('foreign-host'); await wait(650) })
  expect(refresh).toHaveBeenCalledTimes(3)
  await act(async () => { restored(session.control.hostId); restored(session.control.hostId) })
  await act(async () => await vi.waitFor(() => expect(observation(session)?.liveReady).toBe(true), { timeout: 2500 }))
  expect(refresh).toHaveBeenCalledTimes(4); expect(attaching).toHaveBeenCalledTimes(5)
  expect(text(terminal)).toContain('private-input-owner-ready')
  await writeFile(output, 'live-after-original-owner-restored\n')
  await act(async () => await until(() => text(terminal), value => value.includes('live-after-original-owner-restored'), 'reconnected original live output'))
  await act(async () => { restored(session.control.hostId); await wait(650) })
  expect(refresh).toHaveBeenCalledTimes(4); expect(fixture.terminals).toEqual([terminal])
  await originalRunRemains(session)
  resource({ event: 'connection-restored', runId: run.runId, pid: run.pid, reads: refresh.mock.calls.length,
    foreignHostReads: 0, healthyReads: 0, liveOutput: true, acceptedInputBytes: 0 })
}, 20000)

it('live reconnect preserves the original Native Agent history and selection after its semantic owner restarts', async () => {
  const output = join(scope.root, 'reconnect-reading-output.txt')
  const session = await create('agent', output)
  const client = owner.client as Awaited<ReturnType<typeof scope.client>>
  const snapshots: import('@agentmux/core').AgentMuxClientEvent[] = []
  const releaseEvents = client.onEvent(event => {
    if (event.type === 'terminal-snapshot' && event.run.runId === session.control.run.runId) snapshots.push(event)
  })
  const nativePid = scope.nativeProcessId
  try {
    const terminal = await mount(session)
    await act(async () => await vi.waitFor(() => expect(observation(session)?.liveReady).toBe(true)))
    await writeFile(output, Array.from({ length: 800 }, (_, index) => 'ORIGINAL' + String(index).padStart(3, '0')).join('\r\n'))
    await act(async () => await until(() => text(terminal), value => value.includes('ORIGINAL799'), 'original live history'))
    await act(async () => { terminal.scrollToLine(300); terminal.select(0, 300, 11) })
    const reading = terminal.buffer.active.viewportY, line = terminal.buffer.active.getLine(reading)?.translateToString(true)
    const selected = terminal.getSelection()
    expect(reading).toBeLessThan(terminal.buffer.active.baseY); expect(selected.length).toBeGreaterThan(0)
    await act(async () => { await scope.restart(); await client.connectRuntime() })
    await act(async () => await until(() => snapshots.length, value => value > 0, 'actual Hosted reconnect snapshot'))
    await act(async () => await until(() => observation(session)?.liveReady, Boolean, 'original mounted output ready'))
    expect(terminal.buffer.active.getLine(terminal.buffer.active.viewportY)?.translateToString(true)).toBe(line)
    expect(terminal.getSelection()).toBe(selected)
    await writeFile(output, '\r\nLIVE-AFTER-SEMANTIC-RECONNECT')
    await act(async () => await until(() => text(terminal), value => value.includes('LIVE-AFTER-SEMANTIC-RECONNECT'), 'original post-reconnect output'))
    expect(terminal.buffer.active.getLine(terminal.buffer.active.viewportY)?.translateToString(true)).toBe(line)
    expect(terminal.getSelection()).toBe(selected); expect(fixture.terminals).toEqual([terminal])
    expect(scope.nativeProcessId).toBe(nativePid)
    await originalRunRemains(session)
    resource({ event: 'reading-reconnected', runId: run.runId, pid: run.pid, nativePid,
      snapshots: snapshots.length, selected: true, originalReading: true, liveOutput: true, acceptedInputBytes: 0 })
  } finally { releaseEvents() }
}, 30000)

async function prepareColdReading() {
  const { tabs, layouts } = useAppStore.getState()
  const receipt = await owner.workbenchUserState.write(JSON.stringify({ version: 1, state: { tabs, layouts } }))
  expect(receipt.diskDurability).toBe('confirmed')
}

async function visibleNeighbor(rows: number) {
  const client = owner.client as Awaited<ReturnType<typeof scope.client>>
  const output = join(scope.root, 'neighbor-output.txt')
  const log = join(scope.root, 'neighbor.bytes')
  const other = await client.createTerminal({ createOperationId: 'cold-neighbor', workspacePath: scope.root, command: process.execPath,
    args: [resolve('apps/desktop/test/fixtures/input-authority-pty.mjs'), log, output, '--echo'], cols: 80, rows: 24 })
  resource({ event: 'neighbor', pid: other.pid, runId: other.runId })
  const neighbor = await owner.runtime.refresh({ kind: 'terminal', hostId: 'local', runId: other.runId, run: { runId: other.runId } }, config)
  const adjacent = createRoot(document.body.appendChild(document.createElement('div')))
  disposeUi = () => adjacent.unmount()
  await act(async () => adjacent.render(createElement(TerminalView, { session: neighbor!, interactiveResize: false,
    visible: true, autoFocus: false, themeId: config.appearance.terminalTheme, linkOrigin: { ...origin, regionId: 'neighbor' } })))
  await act(async () => await until(() => fixture.terminals[1] && text(fixture.terminals[1]),
    value => value?.includes('private-input-owner-ready') === true, 'neighbor attached'))
  const view = fixture.terminals[1]!
  await writeFile(output, 'other\n'.repeat(rows) + 'NEIGHBOR')
  await act(async () => await until(() => text(view), value => value.includes('NEIGHBOR'), 'visible neighbor history'))
  expect(view.buffer.active.length).toBeGreaterThanOrEqual(rows)
  return { view, output, log }
}

it.each([
  { mode: 'resized', rows: 1 }, { mode: 'resized', rows: 1024 }, { mode: 'alternate', rows: 1 },
  { mode: 'open before mount', rows: 1 }, { mode: 'open without seed', rows: 1 },
  { mode: 'wrapped', rows: 1 }, { mode: 'evicted after width', rows: 1 }, { mode: 'evicted after height', rows: 1 },
  { mode: 'evicted', rows: 1 }, { mode: 'expired', rows: 1 }, { mode: 'memory only', rows: 1 }, { mode: 'no seed', rows: 1 }
])('cold rebuild of the original PTY ($mode, $rows neighbor rows)', async ({ mode, rows }) => {
  const output = join(scope.root, 'original.txt')
  const session = await create('terminal', output, true)
  const ref = session.control.run
  const client = owner.client as Awaited<ReturnType<typeof scope.client>>
  const nativePid = scope.nativeProcessId
  const original = await mount(session)
  await act(async () => await until(() => observation(session)?.liveReady, Boolean, 'reader ready'))
  await prepareColdReading()
  const neighbor = await visibleNeighbor(rows)
  const alternate = mode === 'alternate', noSeed = mode === 'no seed' || mode === 'open without seed'
  const openBeforeMount = mode === 'open before mount'
  const openTerminal = () => useAppStore.getState().openSessionTerminal(session.id, origin.regionId)
  const expired = mode === 'expired' || mode === 'memory only' || noSeed
  const evicted = mode.startsWith('evicted')
  const resize = mode === 'resized' || openBeforeMount || mode === 'wrapped' || mode.startsWith('evicted after')
  const cols = mode === 'evicted after height' ? 80 : 72
  const prefix = mode === 'wrapped' ? 'x'.repeat(70) : ''
  const limit = original.options.scrollback!
  const history = Array.from({ length: 2600 }, (_, i) => i === 299 ? prefix + 'ORIGINAL' : 'ROW' + i).join('\n')
  await writeFile(output, history + (alternate ? '\x1b[?1049h\x1b[HALT' : ''))
  await act(async () => await until(() => text(original), value => value.includes(alternate ? 'ALT' : 'ROW2599'), 'long original history'))
  if (!alternate) await act(async () => { original.scrollToLine(300); original.select(prefix.length, 300, 8) })
  const reading = (view: BrowserTerminal) => ({ type: view.buffer.active.type, top: view.buffer.active.viewportY,
    line: view.buffer.active.getLine(view.buffer.active.viewportY)?.translateToString(true), selection: view.getSelection() })
  const before = reading(original)
  expect(before).toEqual(alternate ? { type: 'alternate', top: 0, line: 'ALT', selection: '' }
    : { type: 'normal', top: 300, line: prefix + 'ORIGINAL', selection: 'ORIGINAL' })
  let previous = (await client.readRunReplay(ref)).run.latestOutputBytes
  if (mode === 'resized') {
    const subscriptions = carrier.opened
    const marker = 'WHILE-HIDDEN'
    await renderTerminal(session, origin, false, false)
    expect(original.options.renderRowsEnabled).toBe(false)
    await writeFile(output, '\n' + marker)
    const hidden = await until(() => client.readRunReplay(ref, previous),
      value => value.replay.map(chunk => chunk.data).join('').includes(marker), 'original PTY advances while hidden')
    expect(hidden.run).toMatchObject({ runId: run.runId, pid: run.pid, state: 'running', acceptedInputBytes: 0 })
    previous = hidden.run.latestOutputBytes
    await renderTerminal(session, origin)
    await act(async () => {
      await new Promise<void>(resolve => window.requestAnimationFrame(() => resolve()))
      await until(() => text(original), value => value.includes(marker), 'original xterm receives hidden output')
    })
    expect(original.options.renderRowsEnabled).toBe(true)
    expect(fixture.terminals[0]).toBe(original)
    expect(carrier.opened).toBe(subscriptions)
    expect(reading(original)).toEqual(before)
    expect(text(original).split(marker)).toHaveLength(2)
  }
  const disposed = vi.spyOn(original, 'dispose'), detached = vi.spyOn(owner.runtime, 'detachSession')
  await act(async () => root.unmount())
  expect(disposed).toHaveBeenCalledOnce()
  expect(detached).toHaveBeenCalledOnce()
  await detached.mock.results[0]!.value
  expect(original.element?.isConnected ?? false).toBe(false)
  expect(observation(session)).toBeFalsy()
  if (!alternate) {
    await until(() => api.ui.readTerminalRegionReading(origin.regionId), saved => saved?.line === 300, 'durable reading')
    if (mode === 'memory only') await api.ui.writeTerminalRegionReading(origin.regionId, null)
  }
  const retiredWrites = vi.spyOn(original, 'write')
  if (resize) expect(await client.resizeTerminal(ref, cols, 31)).toMatchObject({ cols, rows: 31 })
  await writeFile(output, (evicted ? 'ORIGINAL\n'.repeat(limit + 40) : '') + (alternate ? '\x1b[2;1H' : '\n') + 'ABSENT')
  await writeFile(neighbor.output, '\nWHILE-ABSENT')
  await act(async () => await until(() => text(neighbor.view), value => value.includes('WHILE-ABSENT'), 'visible neighbor advances'))
  const cold = await until(() => client.readRunReplay(ref),
    value => value.replay.some(chunk => chunk.data.includes('ABSENT')), 'original PTY advances with no view')
  expect(cold.run.latestOutputBytes).toBeGreaterThan(previous)
  expect(cold.run).toMatchObject({ pid: run.pid, runId: run.runId, state: 'running', acceptedInputBytes: 0 })
  if (resize) expect(await client.resizeTerminal(ref, 80, 24)).toMatchObject({ cols: 80, rows: 24 })
  expect(fixture.terminals).toEqual([original, neighbor.view])
  expect(retiredWrites).not.toHaveBeenCalled()

  const attach = owner.runtime.attachSession.bind(owner.runtime)
  const watch = vi.spyOn(owner.runtime, 'attachSession')
  if (expired) watch.mockImplementationOnce((...args) => {
    const request = args[5] as TerminalReadingRequest
    expect(request.position?.throughByte).toBe(previous)
    // Submit an unavailable seed through the original Hosted protocol; the real owner must refuse it.
    args[5] = { ...request, position: { ...request.position, seedId: randomUUID() } }
    return attach(...args)
  })
  if (noSeed) watch.mockImplementationOnce(async (...args) => {
    expect(args[5]).toEqual({ kind: 'terminal-read' })
    throw failure('TERMINAL_READ_POSITION_UNAVAILABLE')
  })
  const writes = vi.spyOn(Object.getPrototypeOf(original) as BrowserTerminal, 'write')
  root = createRoot(container)
  if (openBeforeMount) await act(async () => openTerminal())
  const started = performance.now()
  await renderTerminal(session, origin)
  await act(async () => await until(() => observation(session)?.liveReady, Boolean, 'rebuilt reader ready'))
  const rebuildMs = performance.now() - started
  let replacement = fixture.terminals[2]!
  expect(replacement).not.toBe(original)
  expect(replacement.element?.isConnected).toBe(true)
  expect(watch).toHaveBeenCalledTimes(noSeed ? 3 : expired ? 2 : 1)
  const result: Awaited<ReturnType<typeof attach>> = await watch.mock.results.at(-1)!.value
  if (result.terminal.type !== 'basic-vt') throw new Error('Missing private Native checkpoint')
  const { checkpoint, resizes, restoreBytes } = result.terminal
  expect(checkpoint.runId).toBe(run.runId)
  expect(result.gap).toBeFalsy()
  const raw = result.session.latestOutputBytes - checkpoint.throughByte
  const sizes = writes.mock.calls.map(([data]) => data.length)
  expect(sizes.reduce((sum, n) => sum + n, 0)).toBe(raw + restoreBytes.length)
  expect(writes.mock.contexts.every(view => view === replacement)).toBe(true)
  expect(retiredWrites).not.toHaveBeenCalled()
  writes.mockRestore()
  expect(text(replacement)).toContain('ABSENT')
  const restored = reading(replacement)
  if (resize) {
    expect(resizes.slice(-2).map(item => [item.throughByte, item.size.cols, item.size.rows]))
      .toEqual([[previous, cols, 31], [cold.run.latestOutputBytes, 80, 24]])
    expect(checkpoint.readPosition?.throughByte).toBe(previous)
  }
  if (expired || evicted) {
    expect(restored.selection).toBe('')
    if (evicted) expect(restored).toMatchObject({ top: 0, line: 'ORIGINAL' })
    else expect(restored.top).toBe(replacement.buffer.active.baseY)
    expect(container.textContent).toContain('Original terminal reading position unavailable')
    expect(container.textContent).toContain('Scroll to continue reading')
    await act(async () => {
      replacement.textarea!.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Shift', shiftKey: true }))
      replacement.textarea!.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Shift' }))
    })
    expect(reading(replacement)).toEqual(restored)
    if (!noSeed) await act(() => replacement.scrollToLine(133))
    expect(container.textContent).toContain('Original terminal reading position unavailable')
    await checkpointTerminalViewReadings()
    expect((await api.ui.readTerminalRegionReading(origin.regionId))?.line).toBe(mode === 'memory only' ? undefined : 300)
    await act(async () => {
      replacement.element!.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -80 }))
      replacement.scrollToLine(42)
    })
    expect(replacement.buffer.active.viewportY).toBe(42)
    await checkpointTerminalViewReadings()
    const saved = await api.ui.readTerminalRegionReading(origin.regionId)
    if (noSeed) {
      expect(checkpoint.readPosition).toBeUndefined()
      expect(saved).toMatchObject({ line: 300, throughByte: previous })
      expect(container.textContent).toContain('Original terminal reading position unavailable')
      if (mode === 'open without seed') await act(async () => openTerminal())
      else await act(() => {
        replacement.element!.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 80 }))
        replacement.scrollToLine(replacement.buffer.normal.baseY)
      })
      expect(replacement.buffer.normal.viewportY).toBe(replacement.buffer.normal.baseY)
      await checkpointTerminalViewReadings()
      expect(await api.ui.readTerminalRegionReading(origin.regionId)).toBeNull()
      expect(watch).toHaveBeenCalledTimes(3)
      resource({ event: 'unavailable-reading', attempts: watch.mock.calls.length, retained: saved!.line,
        followed: replacement.buffer.normal.viewportY, runId: run.runId, pid: run.pid })
    } else {
      expect(saved).toMatchObject({ line: 42, throughByte: cold.run.latestOutputBytes, seedId: checkpoint.readPosition?.seedId })
    }
    expect(container.textContent).not.toContain('Original terminal reading position unavailable')
    if (expired && !noSeed) {
      expect(watch.mock.calls[1]![5]).toEqual({ kind: 'terminal-read' })
      const chosen = reading(replacement)
      await act(async () => root.unmount())
      await detached.mock.results.at(-1)!.value
      await writeFile(output, '\nAGAIN-ABSENT')
      await until(() => client.readRunReplay(ref), value => value.replay.some(chunk => chunk.data.includes('AGAIN-ABSENT')), 'second release')
      root = createRoot(container)
      await renderTerminal(session, origin)
      await act(async () => await until(() => observation(session)?.liveReady, Boolean, 'new reading restored'))
      expect(watch.mock.calls[2]![5]).toMatchObject({ kind: 'terminal-read', position: {
        seedId: saved!.seedId, throughByte: saved!.throughByte, resizeRevision: saved!.resizeRevision } })
      expect(replacement.element?.isConnected ?? false).toBe(false)
      replacement = fixture.terminals[3]!
      expect(text(replacement)).toContain('AGAIN-ABSENT')
      expect(reading(replacement)).toEqual(chosen)
      expect(container.textContent).not.toContain('Original terminal reading position unavailable')
      resource({ event: 'cold-again', mode, chosen, current: reading(replacement), runId: run.runId, pid: run.pid })
    }
  } else {
    if (openBeforeMount) expect(restored.top).toBe(replacement.buffer.active.baseY)
    else expect(restored).toEqual(before)
    expect(container.textContent).not.toContain('Original terminal reading position unavailable')
  }
  await writeFile(output, alternate ? '\x1b[?1049l\nAFTER-ALT' : '\nLIVE')
  await act(async () => await until(() => text(replacement), v => v.includes(alternate ? 'AFTER-ALT' : 'LIVE'), 'live after release'))
  expect(replacement.buffer.active.type).toBe('normal')
  expect(replacement.buffer.normal.getLine(300)?.translateToString(true)).toBe(prefix + 'ORIGINAL')
  if (resize && !evicted && !openBeforeMount) expect(reading(replacement)).toEqual(before)
  expect(scope.nativeProcessId).toBe(nativePid)
  await originalRunRemains(session)
  if (mode === 'resized') await act(async () => openTerminal())
  const followsOutput = mode === 'resized' || openBeforeMount || noSeed
  if (followsOutput) {
    expect(replacement.buffer.active.viewportY).toBe(replacement.buffer.active.baseY)
    await writeFile(output, '\n'.repeat(replacement.rows) + 'FOLLOWING')
    await act(async () => await until(() => text(replacement), v => v.includes('FOLLOWING'), 'output before input'))
    expect(visibleRows(replacement)).toContain('FOLLOWING')
  }
  await act(async () => { replacement.input('k', true); neighbor.view.input('n', true) })
  await bytes(Buffer.from('k'))
  await act(async () => await until(() => text(neighbor.view), v => v.includes('echo:6e'), 'neighbor input echo'))
  expect(await readFile(neighbor.log)).toEqual(Buffer.from('n'))
  const echoSurface = () => followsOutput ? visibleRows(replacement).join('\n') : text(replacement)
  await act(async () => await until(echoSurface, v => v.includes('echo:6b'), 'rebuilt input echo'))
  expect(echoSurface().split('echo:6b')).toHaveLength(2)
  const after = (await client.readRunReplay(ref)).run
  expect(after).toMatchObject({ pid: run.pid, runId: run.runId, state: 'running', acceptedInputBytes: 1 })
  resource({ event: 'cold-reader', mode, rows, pid: run.pid, runId: run.runId, nativePid, previous,
    whileCold: cold.run.latestOutputBytes, checkpoint: checkpoint.throughByte, restoreBytes: restoreBytes.length,
    resizes, raw, sizes, restored, rebuildMs, attaches: watch.mock.calls.length, acceptedInputBytes: after.acceptedInputBytes })
}, 30000)

it.each(['preserves the retained reading', 'preserves reading after a failed transfer', 'preserves reading after promotion', 'leaves replaced history unselected'] as const)(
  'cold rebuild %s in the original Region', async scenario => {
    const promoted = scenario === 'preserves reading after promotion'
    const preserves = scenario !== 'leaves replaced history unselected'
    const output = join(scope.root, 'cold-reading-output.txt')
    const session = await create('agent', output)
    const client = owner.client as Awaited<ReturnType<typeof scope.client>>
    const nativePid = scope.nativeProcessId
    const original = await mount(session)
    await act(async () => await until(() => observation(session)?.liveReady, Boolean, 'original reader ready'))
    await prepareColdReading()
    const numberedLines = (prefix: string) => Array.from({ length: 800 }, (_, index) =>
      prefix + String(index).padStart(3, '0')).join('\r\n')
    await writeFile(output, numberedLines('ORIGINAL'))
    await act(async () => await until(() => text(original), value => value.includes('ORIGINAL799'), 'original retained history'))
    const reading = (terminal: BrowserTerminal) => ({
      row: terminal.buffer.active.viewportY,
      line: terminal.buffer.active.getLine(terminal.buffer.active.viewportY)?.translateToString(true),
      selection: terminal.getSelection()
    })
    await act(async () => {
      if (preserves) {
        original.scrollToLine(300)
        original.select(0, 300, 11)
      } else {
        const buffer = original.buffer.active
        original.select(0, buffer.baseY + buffer.cursorY, 11)
      }
    })
    if (preserves) expect(reading(original)).toEqual({ row: 300, line: 'ORIGINAL299', selection: 'ORIGINAL299' })
    else expect(original.getSelection()).toBe('ORIGINAL799')

    let placement = origin
    if (promoted) {
      const tab = useAppStore.getState().tabs[origin.tabId]!
      const split = addWorkbenchRegion(tab, origin.regionId, 'right', {
        kind: 'terminal', regionId: 'neighbor-region', workspaceId: origin.workspaceId,
        phase: 'attached', sessionId: 'neighbor-session'
      })
      useAppStore.setState({ tabs: { [tab.id]: split } })
      await act(async () => useAppStore.getState().promoteRegionToTab(origin.workspaceId, origin.tabId, origin.regionId))
      const { tabs } = useAppStore.getState()
      expect(tabs[origin.tabId]?.regions[origin.regionId]).toBeUndefined()
      const moved = Object.values(tabs).find(candidate => candidate.regions[origin.regionId])
      expect(moved?.regions[origin.regionId]?.kind).toBe('agent')
      placement = { ...origin, tabId: moved!.id }
    }
    const disposed = vi.spyOn(original, 'dispose')
    await act(async () => root.unmount())
    expect(disposed).toHaveBeenCalledOnce()
    expect(original.element?.isConnected ?? false).toBe(false)
    expect(observation(session)).toBeFalsy()
    root = createRoot(container)
    const whileCold = 'LIVE-WHILE-XTERM-ABSENT'
    await writeFile(output, (preserves ? '\r\n' : '\r\x1b[2KREPLACED799\r\n') + whileCold)
    await until(() => client.readRunReplay(session.control.run),
      value => value.replay.map(chunk => chunk.data).join('').includes(whileCold), 'original Run advances with no view')
    expect(fixture.terminals).toEqual([original])

    const retry = scenario === 'preserves reading after a failed transfer'
    if (retry) carrier.remaining = 1
    const began = performance.now()
    await renderTerminal(session, placement)
    await act(async () => await until(() => observation(session)?.liveReady, Boolean, 'rebuilt reader ready'))
    const replacement = fixture.terminals[1]!
    expect(replacement).not.toBe(original)
    const rebuildMs = performance.now() - began
    if (retry) expect(carrier.corrupted).toBe(1)
    expect(text(replacement)).toContain(whileCold)
    if (preserves) expect(reading(replacement)).toEqual({ row: 300, line: 'ORIGINAL299', selection: 'ORIGINAL299' })
    else {
      expect(text(replacement)).toContain('REPLACED799')
      expect(text(replacement)).not.toContain('ORIGINAL799')
      expect(reading(replacement).row).toBe(replacement.buffer.active.baseY)
      expect(replacement.getSelection()).toBe('')
    }
    await writeFile(output, '\r\nLIVE-AFTER-XTERM-REBUILD')
    await act(async () => await until(() => text(replacement),
      value => value.includes('LIVE-AFTER-XTERM-REBUILD'), 'original live output after cold rebuild'))
    const afterLive = reading(replacement)
    if (preserves) expect(afterLive).toEqual({ row: 300, line: 'ORIGINAL299', selection: 'ORIGINAL299' })
    else expect(afterLive).toMatchObject({ row: replacement.buffer.active.baseY, selection: '' })
    expect(scope.nativeProcessId).toBe(nativePid)
    await originalRunRemains(session, placement)
    resource({ event: 'reading-rebuilt', scenario, runId: run.runId, pid: run.pid, nativePid,
      originalDisposed: true, ...afterLive, rebuildMs, coldOutput: true, liveOutput: true, acceptedInputBytes: 0 })

    const input = 'input after cold rebuild'
    await act(async () => replacement.input(input, true))
    await bytes(Buffer.from(input))
    const writes = [...bridge.invoke.mock.calls.entries()].filter(([, call]) => call[0] === 'sessions:write')
    expect(writes).toHaveLength(1)
    const [index, call] = writes[0]!
    expect(call.slice(1, 4)).toEqual([session.control, input, 'user'])
    await expect(bridge.invoke.mock.results[index]!.value).resolves.toMatchObject({ ok: true })
    const accepted = await client.readRunReplay(session.control.run)
    expect(accepted.run).toMatchObject({ runId: run.runId, pid: run.pid, state: 'running', acceptedInputBytes: Buffer.byteLength(input) })
    resource({ event: 'cold-input-accepted', scenario, runId: accepted.run.runId, pid: accepted.run.pid,
      acceptedInputBytes: accepted.run.acceptedInputBytes, writes: writes.length })
  }, 40000
)

it('cancels a hidden or replaced consumer wake', async () => {
  const session = await create('terminal')
  vi.spyOn(owner.runtime, 'attachSession').mockRejectedValue(failure())
  const refresh = vi.spyOn(owner.runtime, 'refreshSessionAttachment')
  await mount(session)
  await mount(session, false, false)
  await act(async () => await wait(650))
  expect(refresh).not.toHaveBeenCalled()
  await act(async () => root.unmount()); root = createRoot(container)
  const changed = { ...session, control: { ...session.control, run: { runId: 'replacement-run' } } }
  await mount(changed)
  await act(async () => root.unmount()); root = createRoot(container)
  await act(async () => await wait(650))
  expect(refresh).not.toHaveBeenCalled()
}, 15000)

it.each(['Host', 'Session', 'Run'] as const)('retains the first returned lease but refuses a foreign %s continuation without retrying or applying its bytes', async mismatch => {
  const session = await create(mismatch === 'Session' ? 'agent' : 'terminal')
  vi.spyOn(owner.runtime, 'attachSession').mockRejectedValue(failure())
  const text = 'FOREIGN-CONTINUATION'
  const complete = { ...session, latestOutputBytes: new TextEncoder().encode(text).length }
  const foreign = mismatch === 'Host' ? { ...complete, hostId: 'foreign-host' }
    : mismatch === 'Session' && complete.kind === 'agent' ? { ...complete, control: { ...complete.control, agentSessionId: 'foreign-session' } }
    : { ...complete, control: { ...complete.control, run: { runId: 'foreign-run' } } }
  const refresh = vi.spyOn(owner.runtime, 'refreshSessionAttachment').mockResolvedValue({ attachmentId: 'returned-lease',
    session: foreign, currentSize: { cols: 80, rows: 24 }, gap: null, terminal: { type: 'unknown', reason: 'origin_unknown' }, resizeRevision: 0,
    replay: [{ type: 'data', runId: session.control.run.runId, startByte: 0, endByte: text.length, dataBytes: new TextEncoder().encode(text) }] })
  const terminal = await mount(session)
  await act(async () => await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1), { timeout: 1500 }))
  await act(async () => await wait(600))
  expect(observation(session)?.liveReady).toBe(false)
  expect(Array.from({ length: terminal.buffer.active.length }, (_, index) => terminal.buffer.active.getLine(index)?.translateToString(true)).join('\n')).not.toContain(text)
  expect(refresh).toHaveBeenCalledTimes(1)
}, 30000)
