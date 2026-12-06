// @vitest-environment happy-dom
import { execFile } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { AgentMuxControlServer, type AgentSessionHistoryReadPage } from '@agentmux/core'
import { parseToolkitResultDocument, type ToolkitConfirmedResult, type ToolkitInlineToolConfiguration } from '@agentmux/core/control'
import { objectCliEnvironment } from '../../../packages/core/test/helpers/object-cli-rpc'
import { compileRendererProfileCli } from '../../../packages/core/test/helpers/renderer-profile-cli'
import { deepMetricsSnapshot } from '../../../packages/core/test/helpers/toolkit-metrics'
import { executeSettingsControl } from '../src/main/settings-control'
import { ToolkitOwner } from '../src/main/toolkit-owner'
import { ToolkitStatusBar } from '../src/renderer/src/components/toolkit/ToolkitStatusBar'
import { BuiltinPerformanceSettings } from '../src/renderer/src/components/settings/BuiltinPerformanceSettings'
import { toolkitSettingsModule } from '../src/renderer/src/components/settings/modules/toolkit'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { sessionInputOperationResult, unwrapSessionInputOperationResult } from '../src/shared/session-input-result'
import { AGENT_OBSERVATION_TOOL_ID, MOBILE_CONNECTION_TOOL_ID } from '../src/shared/toolkit-preferences'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { configOwnerFixture } from './helpers/config-owner-fixture'

vi.mock('electron', async () => ({ app: { getPath: (await import('node:os')).tmpdir } }))

const dom = composerDOM()
let resize: () => void
let width: number
let footerReads: number
beforeEach(() => {
  width = 1100
  footerReads = 0
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize = callback }
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains('window-status-bar')) footerReads++
    return width
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const measured = this.hasAttribute('data-measure-metrics') ? 270 : this.hasAttribute('data-measure-tool') ? 22 : 0
    return new DOMRect(0, 0, measured, 22)
  })
})

function snapshot() {
  const sample = deepMetricsSnapshot()
  const reading = <T,>(data: T) => ({ data, observedAt: 1000, unavailable: null })
  sample.observation!.diagnostics = {
    state: 'available', lastSuccessAt: 1000, observedAt: 1000, reason: null,
    data: {
      hosts: [], omittedHosts: 0, storage: { location: 'main-user-home-volume', totalBytes: 2 ** 40, availableBytes: 2 ** 36 },
      storageUnavailable: null, eventLoop: { resolutionMs: 20, generation: 1, count: 0, meanMs: null, maxMs: null },
      host: {
        cpu: reading({ basis: 'whole-host-capacity', percent: 34, intervalMs: 1000, logicalCpuCount: 8, unavailable: null }),
        memory: reading({ source: 'node-os', totalBytes: 100, freeBytes: 25 }),
        swap: { data: null, observedAt: null, unavailable: 'Unavailable' }, pressure: { data: null, observedAt: null, unavailable: 'Unavailable' },
        network: reading({ source: 'darwin-netstat-link', interfaces: [
          { name: 'en0', linkId: 1, intervalMs: 1000, sentBytes: 512, receivedBytes: 1024, sendBytesPerSecond: 512, receiveBytesPerSecond: 1024, unavailable: null },
          { name: 'utun0', linkId: 2, intervalMs: 1000, sentBytes: 8112, receivedBytes: 8746, sendBytesPerSecond: 8112, receiveBytesPerSecond: 8746, unavailable: null }
        ] })
      }
    }
  }
  return sample
}

const performance = { enabled: true, statusBar: 'icon', networkInterface: 'en0', statusMetrics: {
  cpu: true, memory: true, disk: true, download: true, upload: true
} } as const
const metricIn = (id: string, field: string) => dom.container.querySelector(`button[data-toolkit-id="${id}"] .toolkit-status-metric[data-metric="${field}"]`)
const footer = <footer className="window-status-bar"><div className="window-status-bar__toolkits"><ToolkitStatusBar /></div></footer>

it('layout measures the original footer only while a tool needs the width budget', async () => {
  const dispose = vi.fn()
  const observe = vi.spyOn(api.toolkit, 'observe').mockImplementation((_id, read) => {
    read(snapshot()); return { dispose }
  })
  useAppStore.setState({ config: composerConfig })
  await dom.render(footer)
  expect(dom.container.querySelector('button[data-toolkit-id="performance"]')).not.toBeNull()
  expect(dom.container.querySelector('button[data-toolkit-id="builtin:mobile-connection"]')).not.toBeNull()
  expect(footerReads).toBe(0)
  expect(dom.container.querySelector('.toolkit-statusbar__measure')).toBeNull()
  expect(observe).not.toHaveBeenCalled()

  await act(async () => useAppStore.setState({ config: { ...composerConfig, toolkit: { performance } } }))
  expect(footerReads).toBeGreaterThan(0)
  expect(metricIn('performance', 'cpu')?.textContent).toBe('CPU34%')
  expect(observe).toHaveBeenCalledOnce()

  const measured = footerReads
  await act(async () => useAppStore.setState({ config: composerConfig }))
  expect(footerReads).toBe(measured)
  expect(dom.container.querySelector('.toolkit-statusbar__measure')).toBeNull()
  expect(dispose).toHaveBeenCalledOnce()
})

it('builtins present owner readings in original triggers and release the lease as available width shrinks', async () => {
  const dispose = vi.fn()
  const observe = vi.spyOn(api.toolkit, 'observe').mockImplementation((id, read) => {
    expect(id).toBe('performance'); read(snapshot()); return { dispose }
  })
  const devices = vi.spyOn(api.deviceManagement, 'ls').mockResolvedValue({ hostId: 'local', mobileAccess: { state: 'connected', message: 'Available' },
    devices: [{ deviceId: 'online', name: 'Online', createdAt: 1, online: true }, { deviceId: 'revoked', name: 'Revoked', createdAt: 1, online: true, revokedAt: 2 },
      { deviceId: 'unknown', name: 'Unknown', createdAt: 1 }] })
  useAppStore.setState({ config: { ...composerConfig, toolkit: { performance, mobileConnection: { showActiveDevices: true } } } })
  await dom.render(footer)
  expect(metricIn('performance', 'cpu')?.textContent).toBe('CPU34%')
  expect(metricIn('performance', 'memory')?.textContent).toBe('MEM75%')
  expect(metricIn('performance', 'disk')?.textContent).toBe('Disk64.0 GiB')
  expect(metricIn('performance', 'download')?.textContent).toBe('↓1.0 KiB/s')
  expect(metricIn('performance', 'upload')?.textContent).toBe('↑512 B/s')
  expect(metricIn('builtin:mobile-connection', 'devices')?.textContent).toBe('1+')
  expect(observe).toHaveBeenCalledOnce()
  expect(devices).toHaveBeenCalledWith({})
  width = 170
  await act(async () => resize())
  expect(dispose).toHaveBeenCalledOnce()
  expect(metricIn('performance', 'cpu')).toBeNull()
  expect(dom.container.querySelector('button[data-toolkit-id="performance"]')).not.toBeNull()
  expect(dom.container.querySelector('button[data-toolkit-id="builtin:mobile-connection"]')).not.toBeNull()
})

it('resident memory uses one lease and keeps app freshness separate from Run coverage and host load', async () => {
  const sample = snapshot()
  let publish!: (value: typeof sample) => void
  const dispose = vi.fn()
  const observe = vi.spyOn(api.toolkit, 'observe').mockImplementation((_id, read) => {
    publish = read
    read(sample)
    return { dispose }
  })
  const statusMetrics = { appMemory: true, runMemory: true, memory: true }
  useAppStore.setState({ config: { ...composerConfig, toolkit: { performance: { ...performance, statusMetrics } } } })
  await dom.render(footer)
  const metric = (id: string) => metricIn('performance', id)!
  expect(metric('appMemory').textContent).toBe('App—')
  expect(metric('runMemory').textContent).toBe('Runs—')
  const observation = sample.observation!
  const current = { state: 'available', observedAt: 1000, lastSuccessAt: 1000, reason: null } as const
  observation.app = { ...current, data: { rssKib: 768 * 1024, processCount: 4, cpuPercent: 12,
    groups: [], processes: [], omittedProcesses: 4, logicalCpuCount: 8, unavailable: null } }
  observation.process = { ...current, data: [] }
  observation.runTotals = { coverage: { trackedRuns: 3, observedRoots: 2, missingRoots: 1 },
    processCount: null, cpuPercent: null, rssKib: null }
  const refresh = () => act(async () => publish({ ...sample, observation: { ...observation } }))
  await refresh()
  expect(metric('appMemory').textContent).toBe('App768 MiB')
  expect(metric('runMemory').textContent).toBe('Runs—')
  expect(metric('runMemory').closest('button')!.title).toContain('2 / 3 roots observed')
  observation.runTotals = { coverage: { trackedRuns: 3, observedRoots: 3, missingRoots: 0 },
    processCount: 21, cpuPercent: 4, rssKib: 12 * 2 ** 20 }
  observation.app.state = 'stale'
  await refresh()
  expect(metric('runMemory').textContent).toBe('Runs12.0 GiB')
  expect(metric('appMemory').hasAttribute('data-stale')).toBe(true)
  expect(metric('runMemory').hasAttribute('data-stale')).toBe(false)
  observation.process.state = 'stale'
  await refresh()
  expect(metric('runMemory').hasAttribute('data-stale')).toBe(true)
  expect(metric('memory').hasAttribute('data-stale')).toBe(false)
  expect(observe).toHaveBeenCalledOnce()
  width = 170
  await act(async () => resize())
  expect(dispose).toHaveBeenCalledOnce()
})

it('builtins persist a new metric from a config with no metric keys', async () => {
  const { owner, disk } = await configOwnerFixture()
  const preferences = { enabled: true, statusBar: 'icon' } as const
  const onSave = vi.fn(async (value, expected) => {
    const original = owner.current
    await owner.edit({ ...original, toolkit: { performance: expected } }, { ...original, toolkit: { performance: value } })
  })
  await dom.render(<BuiltinPerformanceSettings active performance={preferences} onSave={onSave} />)
  for (const name of ['System CPU', 'AgentMux app memory (RSS)', 'Agent Runs memory (RSS)']) {
    const checkbox = Array.from(dom.container.querySelectorAll('label')).find(label => label.textContent === name)!.querySelector('input')!
    await act(async () => checkbox.click())
    expect(checkbox.checked).toBe(true)
  }
  expect(dom.container.querySelector<HTMLButtonElement>('button.primary-button')?.disabled).toBe(false)
  await dom.click('button.primary-button')
  await act(async () => { await onSave.mock.results[0]!.value })
  expect((await disk()).toolkit?.performance?.statusMetrics).toEqual({ cpu: true, appMemory: true, runMemory: true })
})

it('custom shows the authenticated numeric reading through a passive status bar reader', async () => {
  const definition: ToolkitInlineToolConfiguration = { id: 'quota', revision: 'last', enabled: true, name: 'Quota', icon: 'gauge',
    statusBar: 'icon', showStatusMetric: true, workspacePath: '/', script: 'test()', args: [] }
  const document = { schema: 'agentmux.toolkit.result.v1', summary: 'Report', items: [], links: [], notice: '' } as const
  const statusMetric = { label: 'Quota', value: 42, unit: '%' }
  const execution: ToolkitConfirmedResult = { definition, executionId: 'custom-execution', invocationId: 'custom-execution',
    target: { workspacePath: '/' }, expectedLatestExecutionId: null, run: { hostId: 'local', runId: 'run' },
    startedAt: 10, endedAt: 30, state: 'succeeded', reason: null, exitCode: 0, text: '', document: parseToolkitResultDocument({ ...document, statusMetric }) }
  const stop = vi.fn(), run = vi.spyOn(api.toolkit, 'run'), evaluate = vi.spyOn(api.toolkit, 'evaluate')
  const observe = vi.spyOn(api.toolkit, 'observe').mockImplementation((id, read, _error, options) => {
    expect(id).toBe('quota')
    expect(options).toBeUndefined()
    read({ schema: 'agentmux.toolkit.v1', kind: 'script', toolId: 'quota', definition, state: 'succeeded', reason: null,
      admission: null, latestConfirmed: execution, consumerCount: 1, sequence: 1 })
    return { dispose: stop }
  })
  useAppStore.setState({ config: { ...composerConfig, toolkit: { tools: [definition] } } })
  await dom.render(footer)
  expect(metricIn('quota', 'custom')?.textContent).toBe('Quota42 %')
  expect(observe).toHaveBeenCalledOnce()
  expect(run).not.toHaveBeenCalled()
  expect(evaluate).not.toHaveBeenCalled()
  width = 170
  await act(async () => resize())
  expect(stop).toHaveBeenCalledOnce()
  expect(metricIn('quota', 'custom')).toBeNull()
  expect(parseToolkitResultDocument(document)).toEqual(document)
  expect(() => parseToolkitResultDocument({ ...document, statusMetric: { ...statusMetric, value: Infinity } })).toThrow()
  expect(() => parseToolkitResultDocument({ ...document, statusMetric: { ...statusMetric, label: 'Bad\nreading' } })).toThrow()
})

it('agent shows only native output and elapsed time joined on the same completed turn', async () => {
  const session = { ...composerSession(), nativeHandle: { kind: 'provider', providerId: 'codex', sessionId: 'source' } } as const
  const page: AgentSessionHistoryReadPage = { source: 'native', hostId: 'local', agentSessionId: session.id, availability: 'available',
    budgetBytes: 131072, revision: 'revision', order: 'chronological-page', nativeSource: { providerId: 'codex', nativeSessionId: 'source' }, nextCursor: null,
    items: [
      { kind: 'item', item: { id: 'first', kind: 'activity', turnId: 'wanted', contentParts: [], metrics: { scope: 'turn', usage: { outputTokens: 12 } } } },
      { kind: 'item', item: { id: 'cumulative', kind: 'activity', turnId: 'wanted', contentParts: [], metrics: { scope: 'turn', usage: { outputTokens: 42 } } } },
      { kind: 'item', item: { id: 'other', kind: 'activity', turnId: 'unrelated', contentParts: [], metrics: { scope: 'turn', usage: { outputTokens: 100 } } } },
      { kind: 'item', item: { id: 'outcome', kind: 'activity', turnId: 'wanted', contentParts: [], metrics: { scope: 'turn', durationMs: 2000 }, turnOutcome: { status: 'completed' } } }
    ] }
  const read = vi.spyOn(api.sessions, 'readHistory').mockResolvedValue(page)
  useAppStore.setState(state => ({ ...state, sessions: [session], agentFocus: { ...state.agentFocus, execution: { ...state.agentFocus.execution, sessionId: session.id } },
    config: { ...composerConfig, toolkit: { agentObservation: { enabled: true } } } }))
  await dom.render(footer)
  expect(metricIn('builtin:agent-observation', 'throughput')?.textContent).toBe('Turn21 tok/s')
  expect(read).toHaveBeenCalledOnce()
  expect(read.mock.calls[0]?.[0]).toEqual({ hostId: 'local', agentSessionId: session.id })
  read.mockResolvedValue({ ...page, nativeSource: { providerId: 'codex', nativeSessionId: 'another-source' } })
  await act(async () => useAppStore.setState({ sessions: [{ ...session, semanticStatus: { state: 'done', source: 'native-hook', observedAt: 21, nativeTurnId: 'new' } }] }))
  expect(metricIn('builtin:agent-observation', 'throughput')?.textContent).toBe('Turn—')
})

it('save-receipt confirms the first Toolkit save with an explicit Mobile device count preference', async () => {
  const tool: ToolkitInlineToolConfiguration = { id: 'saved-tool', revision: 'original-revision', name: 'Saved tool', icon: 'terminal',
    statusBar: 'icon', enabled: false, workspacePath: process.cwd(), script: 'console.log("Ready")', args: [], showStatusMetric: true }
  const f = await configOwnerFixture({ toolkit: { mobileConnection: { showActiveDevices: false }, tools: [tool] } })
  const directory = dirname(f.store.filePath)
  const cliEntry = resolve('packages/core/dist/agentmux.js')
  const openRunPort = vi.fn(async () => { throw new Error('Settings and discovery should not start a Run') })
  const toolkit = new ToolkitOwner({ config: f.owner, enabled: () => true, openRunPort,
    receiptPath: join(directory, 'toolkit-receipts.json'), launch: () => ({ runner: process.execPath, cli: cliEntry,
      script: resolve('apps/desktop/resources/toolkit/performance.mjs'), cwd: directory, env: {} }) })
  const publish = f.publish.getMockImplementation()!
  f.publish.mockImplementation(saved => {
    publish(saved)
    toolkit.configurationChanged()
    useAppStore.getState().setConfig(saved)
  })
  const save = vi.spyOn(api.config, 'save').mockImplementation(async (next, expected) =>
    unwrapSessionInputOperationResult(await sessionInputOperationResult(() => f.owner.edit(expected, next))))
  useAppStore.setState({ config: f.owner.current, loading: false })
  const Pane = toolkitSettingsModule.Pane
  function Settings() {
    const config = useAppStore(state => state.config)!
    return <Pane active config={config} toolId={AGENT_OBSERVATION_TOOL_ID} />
  }

  const server = new AgentMuxControlServer({ socketPath: join(directory, 'control.sock'), coreClients: () => [], toolkit,
    execute: request => {
      if (request.operation === 'settings.get' || request.operation === 'settings.set') return executeSettingsControl(request, f.owner)
      throw new Error('Unexpected settings operation')
    } })
  try {
    await dom.render(<Settings />)
    const observation = 'section[aria-label="Agent observation"]'
    const saveBar = `${observation} + [data-settings-save-bar]`
    const toggle = dom.container.querySelector<HTMLInputElement>(`${observation} input`)!
    expect(toggle.checked).toBe(false)
    await act(async () => toggle.click())
    expect(toggle.checked).toBe(true)
    expect(dom.container.querySelector<HTMLButtonElement>(`${saveBar} button`)?.disabled).toBe(false)
    await dom.click(`${saveBar} button`)
    expect(save).toHaveBeenCalledOnce()
    await act(async () => { await save.mock.results[0]!.value.catch(() => {}) })
    expect((await f.store.readSaved()).toolkit).toMatchObject({ agentObservation: { enabled: true }, mobileConnection: { showActiveDevices: false } })
    expect(dom.container.querySelector(`${saveBar} [role="alert"]`)?.textContent ?? null, 'First save must acknowledge the already durable value').toBeNull()
    expect(dom.container.querySelector(`${saveBar} [role="status"]`)?.textContent).toContain('Changes saved')

    await server.start()
    const cli = await compileRendererProfileCli(process.cwd(), directory, {})
    const call = async (...args: string[]) => JSON.parse((await promisify(execFile)(process.execPath, [cli, ...args], {
      env: objectCliEnvironment(directory), timeout: 10_000 })).stdout)
    const listed = await call('toolkit', 'ls')
    expect(listed).toMatchObject({ ok: true, result: { tools: expect.arrayContaining([
      expect.objectContaining({ toolId: MOBILE_CONNECTION_TOOL_ID, name: 'Phone connection', readonly: true }),
      expect.objectContaining({ toolId: tool.id, readonly: false, revision: tool.revision, showStatusMetric: true })
    ]) } })
    const first = await call('toolkit', 'inspect', MOBILE_CONNECTION_TOOL_ID)
    expect(first).toMatchObject({ ok: true, result: { snapshot: { definition: { revision: expect.any(String) } } } })
    await act(async () => {
      expect(await call('settings', 'set', 'toolkit.mobileConnection.showActiveDevices', 'true')).toMatchObject({ ok: true, result: { entry: { value: true } } })
    })
    expect((await f.store.readSaved()).toolkit).toMatchObject({ agentObservation: { enabled: true }, mobileConnection: { showActiveDevices: true } })
    const current = await call('toolkit', 'inspect', MOBILE_CONNECTION_TOOL_ID)
    expect(current.result.snapshot.definition).toEqual(first.result.snapshot.definition)
    expect(current.result.snapshot.definition).not.toHaveProperty('showActiveDevices')
    expect(openRunPort).not.toHaveBeenCalled()
  } finally {
    await server.stop()
    await toolkit.dispose()
  }
}, 30_000)
