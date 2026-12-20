// @vitest-environment happy-dom
import { execFile } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { FleetOutput, fleetMetric } from '../src/renderer/src/components/toolkit/FleetOutput'
import { outputThroughput, parseMachineOutput } from '@agentmux/core/output-throughput'
import { AgentMuxControlServer, createInputPerformanceRecorder, hostedCarrierPerformance, type AgentSessionHistoryReadPage } from '@agentmux/core'
import { parseToolkitResultDocument, type ToolkitConfirmedResult, type ToolkitInlineToolConfiguration } from '@agentmux/core/control'
import { objectCliEnvironment } from '../../../packages/core/test/helpers/object-cli-rpc'
import { compileRendererProfileCli } from '../../../packages/core/test/helpers/renderer-profile-cli'
import { deepMetricsSnapshot, usageTurnFixture } from '../../../packages/core/test/helpers/toolkit-metrics'
import { executeSettingsControl } from '../src/main/settings-control'
import { ToolkitOwner } from '../src/main/toolkit-owner'
import { ToolkitStatusBar } from '../src/renderer/src/components/toolkit/ToolkitStatusBar'
import { ModelUsageChart } from '../src/renderer/src/components/settings/ModelUsageChart'
import { ExecutorModelUsage } from '../src/renderer/src/components/settings/ExecutorModelUsage'
import { BuiltinPerformanceSettings } from '../src/renderer/src/components/settings/BuiltinPerformanceSettings'
import { agentObservationSettingsModule } from '../src/renderer/src/components/settings/modules/toolkit'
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
      main: { processId: sample.observation!.scope.mainPid, observedAt: 1000,
        input: createInputPerformanceRecorder().snapshot(), carrier: hostedCarrierPerformance.snapshot() },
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
  useAppStore.setState({ config: { ...composerConfig, toolkit: { agentObservation: { enabled: false } } } })
  await dom.render(footer)
  expect(dom.container.querySelector('button[data-toolkit-id="performance"]')).not.toBeNull()
  expect(dom.container.querySelector('button[data-toolkit-id="builtin:mobile-connection"]')).not.toBeNull()
  expect(footerReads).toBe(0)
  expect(dom.container.querySelector('.toolkit-statusbar__measure')).toBeNull()
  expect(observe).not.toHaveBeenCalled()

  await act(async () => useAppStore.setState({ config: { ...composerConfig, toolkit: { agentObservation: { enabled: false }, performance } } }))
  expect(footerReads).toBeGreaterThan(0)
  expect(metricIn('performance', 'cpu')?.textContent).toBe('CPU34%')
  expect(observe).toHaveBeenCalledOnce()

  const measured = footerReads
  await act(async () => useAppStore.setState({ config: { ...composerConfig, toolkit: { agentObservation: { enabled: false } } } }))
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
  useAppStore.setState({ config: { ...composerConfig, toolkit: { agentObservation: { enabled: false }, performance, mobileConnection: { showActiveDevices: true } } } })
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
  useAppStore.setState({ config: { ...composerConfig, toolkit: { agentObservation: { enabled: false }, performance: { ...performance, statusMetrics } } } })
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
  useAppStore.setState({ config: { ...composerConfig, toolkit: { agentObservation: { enabled: false }, tools: [definition] } } })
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
    items: [], kind: 'model-usage', modelUsage: { observedAt: 2500, truncated: false, responses: [],
      completed: { id: 'wanted', outputTokens: 42, durationMs: 2000 } } }
  const read = vi.spyOn(api.sessions, 'readHistory').mockResolvedValue(page)
  useAppStore.setState(state => ({ ...state, sessions: [session], agentFocus: { ...state.agentFocus, execution: { ...state.agentFocus.execution, sessionId: session.id } },
    config: { ...composerConfig, toolkit: { agentObservation: { enabled: true, scope: { kind: 'focus' } } } } }))
  await dom.render(footer)
  expect(metricIn('builtin:agent-observation', 'throughput')?.textContent).toBe('Turn21 tok/s')
  expect(read).toHaveBeenCalledOnce()
  expect(read.mock.calls[0]?.[0]).toEqual({ hostId: 'local', agentSessionId: session.id })
  expect(read.mock.calls[0]?.[1]).toEqual({ source: 'native', kind: 'model-usage', limit: 80, maxBytes: 131072 })
  read.mockResolvedValue({ ...page, modelUsage: { ...page.modelUsage!, completed: { ...page.modelUsage!.completed!, id: 'new' } }, nativeSource: { providerId: 'codex', nativeSessionId: 'another-source' } })
  await act(async () => useAppStore.setState({ sessions: [{ ...session, semanticStatus: { state: 'done', source: 'native-hook', observedAt: 21, nativeTurnId: 'new' } }] }))
  expect(metricIn('builtin:agent-observation', 'throughput')?.textContent).toBe('Session—')
})

const nativeSession = (id: string, source = id) => ({ ...composerSession(id),
  nativeHandle: { kind: 'provider', providerId: 'codex', sessionId: source } } as const)
function currentTurn(totals: number[]) {
  const turn = usageTurnFixture('current', 5000, 4000, totals)
  if (!turn) throw new Error('Expected a current turn from the usage fixture.')
  return turn
}
const usagePage = (id: string): AgentSessionHistoryReadPage => ({
  source: 'native', hostId: 'local', agentSessionId: id, availability: 'available',
  budgetBytes: 131072, revision: 'revision', order: 'chronological-page', nativeSource: { providerId: 'codex', nativeSessionId: id },
  nextCursor: null, items: [], kind: 'model-usage', modelUsage: { observedAt: 5100, truncated: false,
    responses: [{ model: 'small', outputTokens: 100, at: 1000 }, { model: 'large', outputTokens: 300, at: 5100 }],
    turn: currentTurn([40, 200]) }
})

it('agent shows the known output while only the baseline is available', async () => {
  const session = nativeSession('baseline')
  const page = usagePage(session.id)
  const turn = currentTurn([200])
  vi.spyOn(api.sessions, 'observeHistory').mockResolvedValue({ source: page.nativeSource!, dispose() {} })
  vi.spyOn(api.sessions, 'readHistory').mockResolvedValue({ ...page, modelUsage: { ...page.modelUsage!, turn } })
  useAppStore.setState(state => ({ sessions: [session], agentFocus: { ...state.agentFocus,
    execution: { ...state.agentFocus.execution, sessionId: session.id } },
    config: { ...composerConfig, toolkit: { agentObservation: { enabled: true, scope: { kind: 'focus' } } } } }))
  await dom.render(footer)
  expect(metricIn('builtin:agent-observation', 'throughput')?.textContent).toBe('Out200 tok')
})

it('coalesces live TPS invalidations, pauses during tools and releases the hidden reader', async () => {
  vi.useFakeTimers()
  try {
    const session = nativeSession('live')
    const page = usagePage(session.id)
    const dispose = vi.fn()
    const watch = vi.spyOn(api.sessions, 'observeHistory').mockResolvedValue({ source: page.nativeSource!, dispose })
    const read = vi.spyOn(api.sessions, 'readHistory').mockResolvedValue(page)
    useAppStore.setState(state => ({ sessions: [session], agentFocus: { ...state.agentFocus, execution: { ...state.agentFocus.execution, sessionId: session.id } },
      config: { ...composerConfig, toolkit: { agentObservation: { enabled: true, scope: { kind: 'focus' } } } } }))
    await dom.render(footer)
    const text = () => metricIn('builtin:agent-observation', 'throughput')?.textContent
    expect(text()).toBe('Session≈40 tok/s')
    const notify = () => watch.mock.calls[0]![1]({ agentSessionId: session.id, kind: 'invalidated', source: page.nativeSource! })
    let release!: (page: AgentSessionHistoryReadPage) => void
    read.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    for (let i = 0; i < 200; i++) notify()
    await act(async () => vi.advanceTimersByTimeAsync(1000))
    for (let i = 0; i < 200; i++) notify()
    await act(async () => vi.advanceTimersByTimeAsync(2000))
    expect(read).toHaveBeenCalledTimes(2)
    await act(async () => release({ ...page, modelUsage: { ...page.modelUsage!, turn: { ...page.modelUsage!.turn!, waiting: true } } }))
    expect(text()).toBe('Out200 tok')
    await act(async () => vi.advanceTimersByTimeAsync(1000))
    expect(read).toHaveBeenCalledTimes(3)
    expect(text()).toBe('Session≈40 tok/s')
    await act(async () => vi.advanceTimersByTimeAsync(60000))
    expect(text()).toBe('Out200 tok')
    await act(async () => useAppStore.setState({ sessions: [] }))
    expect(dispose).toHaveBeenCalledOnce()
    notify()
    await act(async () => vi.advanceTimersByTimeAsync(2000))
    expect(read).toHaveBeenCalledTimes(3)
  } finally { vi.useRealTimers() }
})

it('samples only the visible Executor on the correct Host, once per unambiguous native source', async () => {
  const remote = nativeSession('remote')
  const read = vi.spyOn(api.sessions, 'readHistory').mockImplementation(async ref => usagePage(ref.agentSessionId))
  useAppStore.setState({ sessions: [nativeSession('matching'), nativeSession('alias', 'matching'),
    nativeSession('shared'), { ...nativeSession('other', 'shared'), executorId: 'another' },
    { ...remote, hostId: 'away', control: { ...remote.control, hostId: 'away' } }] })
  const view = (active = true) => <ExecutorModelUsage active={active} executorId="codex" hostId="local" providerId="codex" />
  await dom.render(view())
  expect(read).not.toHaveBeenCalled()
  const details = dom.container.querySelector('details')!
  await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle')) })
  expect(read).toHaveBeenCalledOnce()
  expect(read.mock.calls[0]![0]).toEqual({ hostId: 'local', agentSessionId: 'matching' })
  expect(details.textContent).toContain('400 output tokens')
  expect(details.textContent).toContain('75.0%')
  expect(details.textContent).toContain('1 of 1 sampled source')
  expect(details.textContent).toContain('1 shared source excluded')
  await dom.click('.model-usage__rows button')
  expect(details.textContent).toContain('300 output tokens')
  expect(details.querySelectorAll('[data-dim]')).toHaveLength(1)
  await dom.click('[data-option="week"]')
  expect(details.querySelectorAll('[data-cell]')).toHaveLength(168)
  expect(details.querySelectorAll('[data-cell][data-level]')).toHaveLength(1)
  const cell = details.querySelector<HTMLButtonElement>('[data-cell][data-level]')!
  await dom.click('[data-cell][data-level]')
  expect(cell.getAttribute('aria-pressed')).toBe('true')
  expect(details.textContent).toContain('400 output tokens')
  await act(async () => {
    cell.focus()
    cell.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  expect(cell.getAttribute('aria-pressed')).toBe('false')
  await act(async () => { cell.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })) })
  expect(document.activeElement).toBe(details.querySelector('[data-cell="167"]'))
  await dom.click('.model-usage__rows button')
  expect(details.textContent).toContain('300 output tokens')
  expect(details.querySelector('[data-level][data-cell]')?.getAttribute('aria-label')).toContain('400 tok · All models')
  await dom.click('[data-option="day"]')
  expect(details.querySelectorAll('[data-cell]')).toHaveLength(24)
  await dom.click('[data-option="month"]')
  expect(details.querySelectorAll('[data-cell]')).toHaveLength(31)
  expect(details.querySelector('[data-cell][data-level]')?.getAttribute('aria-label')).toContain('400 tok')
  await dom.click('[data-option="recent"]')
  expect(details.querySelectorAll('.model-usage__bars span')).toHaveLength(2)
  await dom.render(view(false))
  expect(details.textContent).not.toContain('output tokens')
  expect(read).toHaveBeenCalledOnce()
})

it('keeps the same model colour and exact small counts when narrowing a sample', async () => {
  const day = 24 * 3600 * 1000
  const responses = [{ at: day, model: 'large', outputTokens: 8500 }, { at: day * 4, model: 'small', outputTokens: 1864 }]
  await dom.render(<ModelUsageChart responses={responses} observedAt={day * 4} />)
  const colour = () => Array.from(dom.container.querySelectorAll('.model-usage__rows button'))
    .find(row => row.textContent?.includes('small'))?.querySelector('i')?.style.background
  const original = colour()
  expect(original).toBeTruthy()
  await dom.click('[data-option="day"]')
  expect(colour()).toBe(original)
  const tile = () => dom.container.querySelector('[data-cell][data-level] span')?.textContent
  expect(tile()).toBe('1864')
  await dom.click('[aria-label="Previous sampled day"]')
  expect(tile()).toBe('8500')
  await dom.click('[aria-label="Next sampled day"]')
  expect(tile()).toBe('1864')
})

it('samples only confirmed sources and reports unknown sessions separately', async () => {
  const unknown = Array.from({ length: 14 }, (_, i) => composerSession('unknown-' + i))
  useAppStore.setState({ sessions: [nativeSession('sample'), ...unknown] })
  const read = vi.spyOn(api.sessions, 'readHistory').mockResolvedValue(usagePage('sample'))
  await dom.render(<ExecutorModelUsage active executorId="codex" hostId="local" providerId="codex" />)
  const details = dom.container.querySelector('details')!
  await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle')) })
  expect(read).toHaveBeenCalledOnce()
  expect(details.textContent).toContain('1 of 1 sampled source')
  expect(details.textContent).toContain('14 sessions without a confirmed source')
  expect(details.textContent).not.toContain('Latest 12')
})

it('caps concurrent Executor reads, cancels on close and never queues a full history scan', async () => {
  const sessions = Array.from({ length: 25 }, (_, i) => nativeSession('source-' + i))
  useAppStore.setState({ sessions })
  let inFlight = 0, peak = 0
  const read = vi.spyOn(api.sessions, 'readHistory').mockImplementation(async (ref, options) => {
    peak = Math.max(++inFlight, peak)
    await Promise.resolve()
    inFlight--
    expect(options.limit).toBe(80)
    return usagePage(ref.agentSessionId)
  })
  await dom.render(<ExecutorModelUsage active executorId="codex" hostId="local" providerId="codex" />)
  const details = dom.container.querySelector('details')!
  await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle')) })
  expect(read).toHaveBeenCalledTimes(12)
  expect(peak).toBe(2)
  expect(details.textContent).toContain('12 of 12 sampled sources')
  expect(details.textContent).toContain('Latest 12 of 25 sources')
  const blocked = Promise.withResolvers<AgentSessionHistoryReadPage>()
  read.mockImplementation(() => blocked.promise)
  await dom.click('.model-usage__scope button')
  expect(read).toHaveBeenCalledTimes(14)
  await act(async () => { details.open = false; details.dispatchEvent(new Event('toggle')) })
  expect(read.mock.calls.at(-1)![2]?.signal?.aborted).toBe(true)
  await act(async () => blocked.resolve(usagePage('source-0')))
  expect(read).toHaveBeenCalledTimes(14)
})

it('save-receipt confirms the first Toolkit save with an explicit Mobile device count preference', async () => {
  const tool: ToolkitInlineToolConfiguration = { id: 'saved-tool', revision: 'original-revision', name: 'Saved tool', icon: 'terminal',
    statusBar: 'icon', enabled: false, workspacePath: process.cwd(), script: 'console.log("Ready")', args: [], showStatusMetric: true }
  const f = await configOwnerFixture({ toolkit: { agentObservation: { enabled: false }, mobileConnection: { showActiveDevices: false }, tools: [tool] } })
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
  const Pane = agentObservationSettingsModule.Pane
  function Settings() {
    const config = useAppStore(state => state.config)!
    return <Pane active config={config} onClose={vi.fn()} onNavigate={vi.fn()} />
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
      expect.objectContaining({ toolId: AGENT_OBSERVATION_TOOL_ID, kind: 'throughput', readonly: true }),
      expect.objectContaining({ toolId: tool.id, readonly: false, revision: tool.revision, showStatusMetric: true })
    ]) } })
    const sessions = join(directory, 'sessions')
    await mkdir(sessions, { recursive: true })
    await writeFile(join(sessions, 'rollout-observation.jsonl'), [
      { type: 'session_meta', payload: { id: 'external' } },
      { type: 'token_usage_record', timestamp: new Date().toISOString(), payload: { response_id: 'unique', usage: { output_tokens: 1080, input_tokens: 2600, cached_input_tokens: 2200 } } }
    ].map(row => JSON.stringify(row) + '\n').join(''))
    vi.stubEnv('CODEX_HOME', directory)
    vi.stubEnv('CLAUDE_CONFIG_DIR', directory)
    try {
      const fleet = await call('toolkit', 'inspect', AGENT_OBSERVATION_TOOL_ID)
      expect(fleet.result.snapshot).toMatchObject({ kind: 'throughput', observation: { windowMs: 300000, outputTokens: 1080, activeSessions: 1,
        input: { tokens: 2600 }, cache: { inputTokens: 2600, readTokens: 2200 } } })
      expect(fleet.result.snapshot.observation.samples).toContainEqual(expect.objectContaining({
        reports: 1, input: { tokens: 2600, reports: 1 }, outputTokens: 1080
      }))
      expect(JSON.stringify(fleet)).not.toContain('rollout-observation')
    } finally { vi.unstubAllEnvs() }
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

it('defaults to all local executors without focus reads, releases on hide and reconnects after a lost subscription', async () => {
  vi.useFakeTimers()
  try {
    const read = vi.spyOn(api.sessions, 'readHistory')
    const dispose = vi.fn()
    let end: (reason: string) => void
    const observe = vi.spyOn(api.toolkit, 'observe').mockImplementation((toolId, deliver, onEnd) => {
      expect(toolId).toBe(AGENT_OBSERVATION_TOOL_ID)
      end = onEnd!
      deliver({ schema: 'agentmux.toolkit.v1', kind: 'throughput', toolId: AGENT_OBSERVATION_TOOL_ID,
        observation: outputThroughput([{ at: 300000, source: 'external', outputTokens: 108000 }], 300000, 1, ['codex'], false) })
      return { dispose }
    })
    const session = composerSession()
    useAppStore.setState({ config: composerConfig, sessions: [session] })
    await dom.render(footer)
    const value = () => metricIn(AGENT_OBSERVATION_TOOL_ID, 'throughput')?.textContent
    expect(value()).toBe('Fleet360 tok/s')
    await act(async () => useAppStore.setState({ sessions: [] }))
    expect(observe).toHaveBeenCalledOnce()
    expect(read).not.toHaveBeenCalled()
    await act(async () => end('stream lost'))
    expect(value()).toBe('Fleet—')
    await act(async () => vi.advanceTimersByTimeAsync(10000))
    expect(value()).toBe('Fleet360 tok/s')
    expect(observe).toHaveBeenCalledTimes(2)
    width = 110
    await act(async () => resize())
    expect(dispose).toHaveBeenCalledOnce()
  } finally { vi.useRealTimers() }
})

it('pins Decode to the exact host and session, never substituting turn or focus speed', async () => {
  const session = { ...composerSession(), nativeHandle: { kind: 'provider', providerId: 'codex', sessionId: 'source' } } as const
  const { hostId, agentSessionId } = session.control
  const read = vi.spyOn(api.sessions, 'readHistory').mockResolvedValue({ source: 'native', hostId, agentSessionId,
    availability: 'available', budgetBytes: 131072, revision: 'rev', order: 'chronological-page',
    nativeSource: { providerId: 'codex', nativeSessionId: 'source' }, nextCursor: null, items: [], kind: 'model-usage',
    modelUsage: { observedAt: 20000, truncated: false, responses: [],
      completed: { id: 'done', outputTokens: 300, durationMs: 20000, decode: { measuredTokens: 200, measuredMs: 4000 } } } })
  const config = { ...composerConfig, toolkit: { agentObservation: { metric: 'decode' as const,
    scope: { kind: 'session' as const, hostId, agentSessionId } } } }
  useAppStore.setState({ config, sessions: [session] })
  await dom.render(footer)
  const value = () => metricIn(AGENT_OBSERVATION_TOOL_ID, 'throughput')?.textContent
  expect(value()).toBe('Decode≈50 tok/s')
  await act(async () => useAppStore.setState({ sessions: [{ ...session, control: { ...session.control, hostId: 'other' } }] }))
  expect(value()).toBe('Decode—')
  expect(read).toHaveBeenCalledOnce()
})

it('groups AgentMux output by original Host and excludes only disputed sources from executor attribution', async () => {
  const recent = Date.now(), base = composerSession()
  const agent = (hostId: string, id: string, native: string, executorId: string, updatedAt = recent) => ({
    ...base, id, hostId, executorId, updatedAt, agentSessionUpdatedAt: updatedAt,
    semanticStatus: { state: 'done' as const, observedAt: updatedAt, source: 'native-hook' as const },
    nativeHandle: { kind: 'provider' as const, providerId: 'codex', sessionId: native },
    control: { ...base.control, hostId, agentSessionId: id }
  })
  const sessions = [agent('local', 'left', 'same', 'work'), agent('local', 'alias', 'same', 'work'),
    agent('remote', 'right', 'same', 'work', recent - 11 * 60000), agent('local', 'a', 'shared', 'work'), agent('local', 'b', 'shared', 'play'),
    agent('remote', 'other', 'other', 'play')]
  const read = vi.spyOn(api.sessions, 'readHistory').mockImplementation(async ({ hostId, agentSessionId }) => {
    const native = sessions.find(s => s.id === agentSessionId)!.nativeHandle.sessionId
    const observedAt = hostId === 'remote' ? 700000 : 400000
    return { source: 'native', hostId, agentSessionId, availability: 'available', budgetBytes: 131072,
      revision: 'rev', order: 'chronological-page', nativeSource: { providerId: 'codex', nativeSessionId: native },
      nextCursor: null, items: [], kind: 'model-usage', modelUsage: { observedAt, truncated: false, responses: [
        { at: observedAt - 300001, outputTokens: 90000 }, { at: observedAt - 1000, outputTokens: 3000 }
      ] } }
  })
  useAppStore.setState({ sessions, config: { ...composerConfig, toolkit: { agentObservation: { scope: { kind: 'agentmux' } } } } })
  await dom.render(footer)
  const value = () => metricIn(AGENT_OBSERVATION_TOOL_ID, 'throughput')?.textContent
  expect(value()).toBe('Fleet40 tok/s')
  expect(read).toHaveBeenCalledTimes(4)
  read.mockClear()
  await act(async () => useAppStore.setState({ config: { ...composerConfig, toolkit: {
    agentObservation: { scope: { kind: 'executor', executorId: 'work' } }
  } } }))
  expect(value()).toBe('Fleet≥20 tok/s')
  expect(read.mock.calls.map(([ref]) => ref.agentSessionId)).toEqual(['left', 'right'])
})

it('keeps a disconnected single-session Fleet unknown and resumes on the original source', async () => {
  vi.useFakeTimers()
  try {
    const session = nativeSession('live')
    const page = usagePage(session.id)
    const dispose = vi.fn()
    const watch = vi.spyOn(api.sessions, 'observeHistory').mockResolvedValueOnce({ source: page.nativeSource!, dispose })
      .mockRejectedValueOnce(new Error('temporarily offline')).mockResolvedValue({ source: page.nativeSource!, dispose })
    vi.spyOn(api.sessions, 'readHistory').mockResolvedValue(page)
    useAppStore.setState({ sessions: [session], config: { ...composerConfig, toolkit: { agentObservation: {
      metric: 'fleet', scope: { kind: 'session', hostId: 'local', agentSessionId: session.id }
    } } } })
    await dom.render(footer)
    const value = () => metricIn(AGENT_OBSERVATION_TOOL_ID, 'throughput')?.textContent
    expect(value()).toBe('Fleet1.33 tok/s')
    await act(async () => watch.mock.calls[0]![1]({ agentSessionId: session.id, kind: 'unavailable', code: 'HOST_DISCONNECTED', message: 'Host unavailable', source: page.nativeSource! }))
    expect(value()).toBe('Fleet—')
    await act(async () => vi.advanceTimersByTimeAsync(10000))
    expect(dispose).toHaveBeenCalledOnce()
    expect(value()).toBe('Fleet—')
    await act(async () => vi.advanceTimersByTimeAsync(10000))
    expect(value()).toBe('Fleet1.33 tok/s')
    expect(watch).toHaveBeenCalledTimes(3)
  } finally { vi.useRealTimers() }
})

it('keeps input, paired cache hit rate and server decode separate in the same observation', async () => {
  const events = [
    { at: 1, source: 'first', outputTokens: 101, inputTokens: 1200, cachedInputTokens: 900, generationMs: 2000 },
    { at: 2, source: 'second', outputTokens: 199, inputTokens: 1800 }
  ]
  const sample = outputThroughput(events, 300000, 2, ['codex'], false)
  await dom.render(<FleetOutput sample={sample} metric={fleetMetric('AgentMux', sample)} />)
  const rates = () => Array.from(document.querySelectorAll('.usage-rates td:first-of-type'), el => el.textContent)
  const coverage = () => Array.from(document.querySelectorAll<HTMLMeterElement>('.usage-rates meter'), el =>
    [el.getAttribute('aria-label'), Number(el.getAttribute('value')), Number(el.getAttribute('max'))])
  expect(rates()).toEqual(['10 tok/s', '75%', '50 tok/s'])
  expect(coverage()).toEqual([['Input report coverage', 2, 2], ['Cache report coverage', 1, 2], ['Server decode report coverage', 1, 2]])
  expect(document.querySelector('.usage-rates')?.textContent).toContain('1 / 2 reports')
  const missing = outputThroughput(events.slice(1), 300000, 1, ['codex'], false)
  await dom.render(<FleetOutput sample={missing} metric={fleetMetric('AgentMux', missing)} />)
  expect(rates()).toEqual(['6 tok/s', '—', '—'])
  expect(coverage().at(-1)).toEqual(['Server decode report coverage', 0, 1])
  await dom.render(<FleetOutput sample={outputThroughput([], 300000, 1, ['codex'], false)} metric={fleetMetric('AgentMux')} />)
  expect(coverage()).toEqual([])
})

it('separates rolling average, latest and peak output and inspects both series at the same bucket', async () => {
  const events = [
    { at: 10000, source: 'first', outputTokens: 600, inputTokens: 0 },
    { at: 290000, source: 'second', outputTokens: 100 },
    { at: 300000, source: 'first', outputTokens: 200, inputTokens: 420 }
  ]
  const show = async (sample: ReturnType<typeof outputThroughput>) =>
    dom.render(<FleetOutput sample={sample} metric={fleetMetric('AgentMux', sample)} />)
  const rates = () => Array.from(document.querySelectorAll('[aria-label="Output speed"] dd'), el => el.textContent)
  await show(outputThroughput(events, 300000, 2, ['codex'], false))
  expect(rates()).toEqual(['20 tok/s', '3 tok/s', '60 tok/s'])
  expect(document.querySelector('.fleet-output__rates div:nth-child(2) dt')?.textContent).toBe('Fleet · 5 min avg')
  const chart = document.querySelector('[aria-label="Output and input per second history"]')!
  expect(document.querySelector('.performance-trend-detail > span')?.textContent).toBe('Output 20 tok/s · Input 42 tok/s')
  expect(Array.from(document.querySelectorAll('.performance-trend-scales span'), el => el.textContent)).toEqual(['60', '30', '0', '42', '0'])
  const read = async (key: string) => {
    await act(async () => { chart.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })) })
    return document.querySelector('.performance-trend-detail > span')?.textContent
  }
  await act(async () => { document.querySelector<HTMLButtonElement>('.performance-trend-inspect')!.click() })
  expect(document.activeElement).toBe(chart)
  expect(document.querySelector('[data-sample-state=selected] > span')?.textContent).toBe('Output 60 tok/s · Input 0 tok/s')
  expect(await read('Home')).toBe('Output 60 tok/s · Input 0 tok/s')
  expect(await read('ArrowLeft')).toBe('Output 60 tok/s · Input 0 tok/s')
  expect(await read('End')).toBe('Output 20 tok/s · Input 42 tok/s')
  expect(await read('ArrowLeft')).toBe('Output 10 tok/s · Input —')
  const step = (label: string) => document.querySelector<HTMLButtonElement>(`[aria-label="${label} sample"]`)!
  await act(async () => step('Next').click())
  expect(step('Next').disabled).toBe(true)
  expect(document.querySelector('[data-sample-state=selected] > span')?.textContent).toBe('Output 20 tok/s · Input 42 tok/s')
  await act(async () => step('Previous').click())
  expect(document.querySelector('[data-sample-state=selected] > span')?.textContent).toBe('Output 10 tok/s · Input —')
  expect(await read('Escape')).toBe('Output 20 tok/s · Input 42 tok/s')
  await show(outputThroughput([...events, { at: 299999, source: 'second', outputTokens: 10 }], 300000, 2, ['codex'], false))
  expect(await read('End')).toBe('Output 21 tok/s · Input ≥42 tok/s')
  const reports = () => document.querySelector('.performance-trend-detail small')?.textContent
  expect(reports()).toContain('2 reports')
  const cells = document.querySelectorAll('.performance-trend__reports rect')
  const density = (index: number) => Number(cells[index]!.getAttribute('fill-opacity'))
  expect(cells).toHaveLength(30)
  expect(density(29)).toBeGreaterThan(density(28))
  expect(density(28)).toBeGreaterThan(0)
  expect(density(27)).toBe(0)
  await read('ArrowLeft')
  expect(reports()).toContain('1 report')
  await read('ArrowLeft')
  expect(reports()).toContain('No reports')
  await read('Home')
  expect(step('Previous').disabled).toBe(true)
  await show(outputThroughput(events, 310000, 2, ['codex'], false))
  expect(document.querySelector('[data-sample-state=expired] > span')?.textContent).toBe('Sample expired')
  expect(step('Next')).toBeNull()
  await act(async () => { document.querySelector<HTMLButtonElement>('[aria-label^="Latest "]')!.click() })
  expect(document.querySelector('[data-sample-state=idle] small')?.textContent).toContain('Last 10s')
  await show(outputThroughput(events.slice(0, 2), 300000, 2, ['codex'], true))
  expect(rates()).toEqual(['≥0 tok/s', '≥2.33 tok/s', '≥60 tok/s'])
  expect(document.querySelector('.usage-rates')?.textContent).toContain('0 / 2 reports')
  await show(outputThroughput([], 300000, 1, ['codex'], false))
  expect(rates()).toEqual(['0 tok/s', '0 tok/s', '0 tok/s'])
  await show(outputThroughput([], 300000, 0, [], false))
  expect(rates()).toEqual([])
  expect(document.querySelector('.fleet-output')?.textContent).toContain('No attributable output reports')
  await show(outputThroughput([], 300000, 0, [], true))
  expect(rates()).toEqual([])
  expect(document.querySelector('.fleet-output')?.textContent).toContain('Partial coverage')
})

it('shows aggregate coverage without drawing unknown buckets as zero reports or zero input', async () => {
  const full = outputThroughput([{ at: 300000, source: 'one', outputTokens: 3000, inputTokens: 420 }], 300000, 1, ['fixture'], false)
  let publish!: (samples: unknown[]) => void
  vi.spyOn(api.toolkit, 'observe').mockImplementation((toolId, deliver) => {
    expect(toolId).toBe(AGENT_OBSERVATION_TOOL_ID)
    publish = samples => deliver({ schema: 'agentmux.toolkit.v1', kind: 'throughput', toolId: AGENT_OBSERVATION_TOOL_ID,
      observation: parseMachineOutput({ ...full, samples }) })
    return { dispose: vi.fn() }
  })
  useAppStore.setState({ config: composerConfig, sessions: [] })
  await dom.render(footer)
  await act(async () => publish(full.samples.map(({ at, outputTokens }) => ({ at, outputTokens }))))
  await act(async () => document.querySelector<HTMLButtonElement>('button[data-toolkit-id="builtin:agent-observation"]')!.click())
  const detail = () => document.querySelector('.fleet-output .performance-trend-detail')!.textContent
  expect(metricIn(AGENT_OBSERVATION_TOOL_ID, 'throughput')?.textContent).toBe('Fleet10 tok/s')
  expect(document.querySelector('.fleet-output__legend')?.textContent).toContain('Reports unavailable')
  expect(document.querySelector('.usage-rates')?.textContent).toContain('1 / 1 report')
  expect(document.querySelector('.performance-trend__bars')).toBeNull()
  expect(document.querySelector('.performance-trend__reports')).toBeNull()
  expect(document.querySelector('.performance-trend-scales b')).toBeNull()
  expect(detail()).toContain('Output 300 tok/s · Input —')
  expect(detail()).not.toContain('No reports')

  await act(async () => publish(full.samples.map(({ reports: _, ...point }) => point)))
  expect(detail()).toContain('Input ≥42 tok/s')
  expect(document.querySelector('.performance-trend__reports')).toBeNull()
  await act(async () => publish(full.samples))
  expect(detail()).toContain('Input 42 tok/s')
  expect(detail()).toContain('1 report')
  expect(document.querySelectorAll('.performance-trend__reports rect')).toHaveLength(30)
})

it('pins the original interval across a manual refresh while the status bar keeps following new reports', async () => {
  let publish!: (at: number) => void
  const observe = vi.spyOn(api.toolkit, 'observe').mockImplementation((toolId, deliver) => {
    expect(toolId).toBe(AGENT_OBSERVATION_TOOL_ID)
    publish = at => deliver({ schema: 'agentmux.toolkit.v1', kind: 'throughput', toolId: AGENT_OBSERVATION_TOOL_ID,
      observation: outputThroughput([{ at, source: 'external', outputTokens: at === 300000 ? 3000 : 6000 }], at, 1, ['codex'], false) })
    return { dispose: vi.fn() }
  })
  useAppStore.setState({ config: composerConfig, sessions: [] })
  await dom.render(footer)
  const click = async (selector: string) => act(async () => { document.querySelector<HTMLButtonElement>(selector)!.click() })
  await act(async () => publish(300000))
  await click(`button[data-toolkit-id="${AGENT_OBSERVATION_TOOL_ID}"]`)
  await click('.performance-trend-inspect')
  await click('.performance-actions button')
  expect(observe).toHaveBeenCalledTimes(2)
  expect(document.querySelector('.fleet-output__rates')).toBeNull()
  await act(async () => publish(310001))
  expect(metricIn(AGENT_OBSERVATION_TOOL_ID, 'throughput')?.textContent).toBe('Fleet20 tok/s')
  expect(document.querySelector('[data-sample-state=selected] > span')?.textContent).toBe('Output 300 tok/s')
  await click('[aria-label^="Latest "]')
  expect(document.querySelector('[data-sample-state=idle] > span')?.textContent).toBe('Output 600 tok/s')
})

it('pins the original Fleet window through poll drift, then returns to current readings without rebucketing the selection', async () => {
  const show = async (now: number, sources = 1) => {
    const sample = outputThroughput([
      { at: 150000, source: 'one', outputTokens: 450, inputTokens: 3000 },
      { at: 150001, source: 'one', outputTokens: 200, inputTokens: 500 },
      { at: 310001, source: 'one', outputTokens: 800, inputTokens: 100 }
    ].filter(event => event.at <= now), now, sources, ['codex'], false)
    await dom.render(<FleetOutput sample={sample} metric={fleetMetric('AgentMux', sample)} />)
  }
  const click = async (selector: string) => act(async () => { document.querySelector<HTMLButtonElement>(selector)!.click() })
  const detail = () => document.querySelector('.performance-trend-detail > span')?.textContent
  const inspect = () => click('.performance-trend-inspect')
  await show(300000)
  await inspect()
  expect(detail()).toBe('Output 45 tok/s · Input 300 tok/s')
  await show(310001)
  expect(detail()).toBe('Output 45 tok/s · Input 300 tok/s')
  expect(document.querySelector('.fleet-output__summary')?.textContent).toContain('650 output tokens')
  expect(document.querySelector('.performance-trend-ticks')?.textContent).not.toContain('Now')
  await click('[aria-label="Next sample"]')
  expect(detail()).toBe('Output 20 tok/s · Input 50 tok/s')
  await show(449999)
  await click('[aria-label="Previous sample"]')
  expect(detail()).toBe('Output 45 tok/s · Input 300 tok/s')
  await show(450000)
  expect(detail()).toBe('Sample expired')
  await click('[aria-label^="Latest"]')
  // The report one millisecond after the cutoff still contributes.
  expect(document.querySelector('.fleet-output__summary')?.textContent).toContain((200 + 800).toLocaleString() + ' output tokens')
  await inspect()
  await show(460020)
  await click('[aria-label^="Latest"]')
  expect(detail()).toBe('Output 0 tok/s · Input —')
  await inspect()
  await show(610001, 0)
  await show(610002)
  expect(document.querySelector('[data-sample-state=idle]')).not.toBeNull()
})

it('keeps fractional rates to scale and never draws a positive bar for a measured zero', async () => {
  const sample = outputThroughput([
    { at: 1, source: 'only', outputTokens: 1, inputTokens: 3 },
    { at: 300000, source: 'only', outputTokens: 0, inputTokens: 0 }
  ], 300000, 1, ['codex'], false)
  await dom.render(<FleetOutput sample={sample} metric={fleetMetric('AgentMux', sample)} />)
  expect(Array.from(document.querySelectorAll('.performance-trend-scales span'), el => el.textContent))
    .toEqual(['0.1', '0.05', '0', '0.3', '0'])
  const bars = document.querySelectorAll('.performance-trend__bars rect')
  expect(document.querySelector('.performance-trend-detail small')?.textContent).toContain('1 report')
  expect(bars).toHaveLength(1)
  expect(bars[0]?.getAttribute('height')).toBe('16')
  expect(document.querySelector('.performance-trend-detail > span')?.textContent).toBe('Output 0 tok/s · Input 0 tok/s')
})

it('shows latest output relative to the observed peak only when the ratio is meaningful', async () => {
  const show = async (peak: number, latest: number, partial = false) => {
    const sample = outputThroughput([
      { at: 1, source: 'first', outputTokens: peak },
      { at: 300000, source: 'second', outputTokens: latest }
    ], 300000, 2, ['codex'], partial)
    await dom.render(<FleetOutput sample={sample} metric={fleetMetric('AgentMux', sample)} />)
    return document.querySelector('.fleet-output [role="img"]')?.getAttribute('aria-label')
  }
  expect(await show(400, 100)).toBe('25% of 5 min peak')
  expect(await show(100, 400)).toBe('100% of 5 min peak')
  expect(await show(400, 0)).toBe('0% of 5 min peak')
  expect(await show(400, 1)).toBe('<1% of 5 min peak')
  expect(await show(400, 399)).toBe('>99% of 5 min peak')
  expect(await show(400, 100, true)).toBeUndefined()
  expect(await show(0, 0)).toBeUndefined()
})
