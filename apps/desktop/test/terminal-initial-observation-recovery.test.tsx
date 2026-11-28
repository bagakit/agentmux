const { fixtureEpoch: _reshape_fixtureEpoch } = await vi.hoisted(async () => await import("../../../test/fixture-values.mjs"))
// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Terminal as BrowserTerminal } from '@xterm/xterm'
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
import { readTerminalViewObservation } from '../src/renderer/src/lib/terminal-view-observation'
import { DEFAULT_CONFIG } from '../src/main/config-store'
import { SESSION_EVENT_CHANNEL, type AppConfig, type RuntimeEvent, type SessionControl, type SessionSnapshot } from '../src/shared/contracts'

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
    async () => { disposeUi?.(); disposeUi = undefined },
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

async function create(kind: 'terminal' | 'agent', output?: string) {
  received = join(scope.root, 'received.bytes')
  const client = owner.client as Awaited<ReturnType<typeof scope.client>>
  const script = resolve('apps/desktop/test/fixtures/input-authority-pty.mjs')
  let control: SessionControl
  if (kind === 'terminal') {
    run = await client.createTerminal({ createOperationId: 'original-terminal', workspacePath: scope.root,
      command: process.execPath, args: [script, received, ...(output ? [output] : [])], cols: 80, rows: 24 })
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

it('automatically restores the original private PTY output through the mounted Main consumer without metadata scans, input or restart', async () => {
  const session = await create('agent'), client = owner.client as Awaited<ReturnType<typeof scope.client>>
  const attach = vi.spyOn(owner.runtime, 'attachSession').mockRejectedValueOnce(failure()).mockRejectedValueOnce(failure())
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

it('refreshes the exact original after a settled live parser write fails', async () => {
  const output = join(scope.root, 'refresh-after-parser-failure.txt')
  const session = await create('terminal', output)
  const terminal = await mount(session)
  await act(async () => await until(() => observation(session)?.liveReady, Boolean, 'initial live observation'))
  const ready = 'private-input-owner-ready'
  expect(text(terminal)).toContain(ready)
  await act(async () => terminal.select(0, 0, ready.length))
  const client = owner.client as Awaited<ReturnType<typeof scope.client>>
  const cursor = (await client.readRunReplay(session.control.run)).run.latestOutputBytes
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
  await writeFile(output, partial + broken + '\r\n')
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

  const queued = 'QUEUED-ORIGINAL-WHILE-PARSER-CUT-UNCONFIRMED'
  const resumedWrite = vi.spyOn(terminal, 'write')
  await writeFile(output, queued + '\r\n')
  await act(async () => await until(() => owner.sender.send.mock.calls.some(([channel, value]) => {
    const event = (value as RuntimeEvent).event
    return channel === SESSION_EVENT_CHANNEL && event.type === 'terminal-output' &&
      event.run.runId === session.control.run.runId && new TextDecoder().decode(event.dataBytes).includes(queued)
  }), Boolean, 'Main delivers the later live output while the parser cut is unconfirmed'))
  await act(async () => await wait(50))
  expect(resumedWrite, 'Queued output must not replay a partially applied write before a fresh Run observation').not.toHaveBeenCalled()

  await act(async () => { await refreshObservation!() })
  expect(refresh).toHaveBeenCalledTimes(2)
  expect(refresh.mock.calls[1]?.slice(0, 4)).toEqual([owner.sender.id, session.control, attachmentId, cursor])
  expect(fixture.terminals).toEqual([terminal])
  expect(fixture.reports.filter(report => report.stage === 'refresh-completed')).toHaveLength(1)
  expect(terminal.getSelection()).toBe(ready)
  expect(text(terminal).split(partial)).toHaveLength(2)
  expect(text(terminal)).not.toContain(broken)
  const after = 'LIVE-FROM-ORIGINAL-AFTER-REFRESH'
  await writeFile(output, after + '\r\n')
  await act(async () => await until(() => text(terminal), value => value.includes(after), 'later original live output'))
  await originalRunRemains(session)
}, 30000)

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

it.each(['preserves the retained reading', 'preserves reading after promotion', 'leaves replaced history unselected'] as const)(
  'cold rebuild %s in the original Region', async scenario => {
    const promoted = scenario === 'preserves reading after promotion'
    const preserves = scenario !== 'leaves replaced history unselected'
    const output = join(scope.root, 'cold-reading-output.txt')
    const session = await create('agent', output)
    const client = owner.client as Awaited<ReturnType<typeof scope.client>>
    const nativePid = scope.nativeProcessId
    const original = await mount(session)
    await act(async () => await until(() => observation(session)?.liveReady, Boolean, 'original reader ready'))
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

    const began = performance.now()
    await renderTerminal(session, placement)
    await act(async () => await until(() => observation(session)?.liveReady, Boolean, 'rebuilt reader ready'))
    const replacement = fixture.terminals[1]!
    expect(replacement).not.toBe(original)
    const rebuildMs = performance.now() - began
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
    replay: [{ type: 'data', runId: session.control.run.runId, startByte: 0, endByte: text.length, data: text, dataBytes: new TextEncoder().encode(text) }] })
  const terminal = await mount(session)
  await act(async () => await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1), { timeout: 1500 }))
  await act(async () => await wait(600))
  expect(observation(session)?.liveReady).toBe(false)
  expect(Array.from({ length: terminal.buffer.active.length }, (_, index) => terminal.buffer.active.getLine(index)?.translateToString(true)).join('\n')).not.toContain(text)
  expect(refresh).toHaveBeenCalledTimes(1)
}, 30000)
