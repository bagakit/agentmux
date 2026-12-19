// @vitest-environment happy-dom
import { act, useState } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { createInputPerformanceRecorder, hostedCarrierPerformance } from '@agentmux/core'
import { parseMetricsObservation, type HostMetric } from '@agentmux/core/control'
import { PerformanceOverview } from '../src/renderer/src/components/performance/PerformanceOverview'
import { PerformancePanel } from '../src/renderer/src/components/performance/PerformancePanel'
import { ToolkitPopover } from '../src/renderer/src/components/performance/PerformancePopover'
import { api } from '../src/renderer/src/lib/api'
import { performanceSnapshot } from '../scripts/fixtures/performance-panel/data'
import { composerDOM, composerConfig, composerSession } from './helpers/composer-dom-fixture'
import { useAppStore } from '../src/renderer/src/store'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'

const dom = composerDOM(), GiB = 1073741824
function snapshot() {
  const value = structuredClone(performanceSnapshot), at = value.observedAt!, observed = value.observation!
  const measured = <T,>(data: T): HostMetric<T> => ({ observedAt: at, data, unavailable: null })
  observed.diagnostics = { state: 'available', observedAt: at, lastSuccessAt: at, reason: null, data: {
    main: { processId: observed.scope.mainPid, observedAt: at, input: createInputPerformanceRecorder().snapshot(), carrier: hostedCarrierPerformance.snapshot() },
    hosts: [], omittedHosts: 0, storage: { location: 'main-user-home-volume', availableBytes: 19 * GiB, totalBytes: 512 * GiB }, storageUnavailable: null,
    eventLoop: { resolutionMs: 20, generation: 1, count: 1, meanMs: 1, maxMs: 1 },
    host: { cpu: measured({ basis: 'whole-host-capacity', percent: 23.5, intervalMs: 1000, logicalCpuCount: 8, unavailable: null }),
      memory: measured({ source: 'node-os', totalBytes: 32 * GiB, freeBytes: 2 * GiB }),
      swap: measured({ source: 'darwin-sysctl', usedBytes: GiB, totalBytes: 2 * GiB }),
      pressure: measured({ source: 'darwin-sysctl', level: 'warning' }),
      network: measured({ source: 'darwin-netstat-link', interfaces: [
        { name: 'en0', linkId: 1, receivedBytes: 16384, sentBytes: 8192, receiveBytesPerSecond: 2048, sendBytesPerSecond: 1024, intervalMs: 5000, unavailable: null },
        { name: 'utun0', linkId: 2, receivedBytes: 16384, sentBytes: 8192, receiveBytesPerSecond: 2048, sendBytesPerSecond: 1024, intervalMs: 5000, unavailable: null }
      ] }) }
  } }
  // Exact public parsing prevents this UI proof from accepting a hand-waved shape.
  parseMetricsObservation(observed)
  return value
}
function node<T extends HTMLElement = HTMLElement>(selector: string) {
  const value = document.querySelector<T>(selector); expect(value, selector).not.toBeNull(); expect(value!.isConnected).toBe(true); return value!
}
const click = async (selector: string) => act(async () => node<HTMLButtonElement>(selector).click())
const render = (value = snapshot()) => dom.render(<PerformanceOverview snapshot={value} close={() => {}} onConfigure={() => {}} onViewScript={() => {}} />)
const tab = (section: string) => `[data-performance-section-tab="${section}"]`
beforeEach(() => { vi.spyOn(api.performance, 'captureProfile'); vi.spyOn(api.performance, 'captureTrace'); vi.spyOn(api.performance, 'captureScene'); vi.spyOn(api.performance, 'captureHeapSnapshot') })

it('starts with a scoped overview and exposes the original resource owners only from Resources', async () => {
  await render()
  expect(node<HTMLButtonElement>(tab('overview')).getAttribute('aria-selected')).toBe('true')
  expect(node<HTMLElement>('[data-performance-section="resources"]').hidden).toBe(true)
  const overview = node('[data-performance-section="overview"]')
  expect(overview.textContent).toContain('23.5%'); expect(overview.textContent).toContain('19.0 GiB')
  expect(overview.textContent).toContain('Home volume'); expect(overview.textContent).toContain('18.4%')
  expect(overview.textContent).toContain('not a whole-computer total')
  for (const [label, value] of [['System CPU', '23.5'], ['Memory used', '93.75']]) {
    const gauge = node(`.performance-host-load [role="meter"][aria-label="${label}"]`)
    expect(gauge.getAttribute('aria-valuenow')).toBe(value)
    expect(gauge.querySelector(`path[stroke-dasharray="${value} 100"]`)).not.toBeNull()
  }
  const series = overview.querySelector('.performance-trend__series')!
  const previousPath = series.querySelector('.performance-trend__line')!.getAttribute('d')
  const next = snapshot()
  next.observedAt = next.observedAt! + 1000
  next.trend = [...next.trend.slice(-59), { observedAt: next.observedAt, appCpuPercent: 19.5, appRssKib: 524288 }]
  await render(next)
  expect(overview.querySelector('.performance-trend__series')).toBe(series)
  expect(series.querySelector('.performance-trend__line')!.getAttribute('d')).not.toBe(previousPath)
  await click('.performance-live__heading .performance-inline-action'); expect(node<HTMLElement>('[data-performance-section="resources"]').hidden).toBe(false)
  await click(tab('overview')); await click('.performance-overview-runs'); expect(node<HTMLElement>('[data-performance-section="resources"]').hidden).toBe(false)
  expect(document.activeElement).toBe(node(tab('resources')))
  expect(node('[data-settings-target="runs"]').getAttribute('aria-pressed')).toBe('true')
  expect(node('[data-run-totals]').textContent).toContain('All tracked Runs')
  await click('[data-settings-target="runtime"]'); expect(node('.performance-runtime').textContent).toContain('ctxmux')
  await click(tab('overview')); await click('.performance-live__heading .performance-inline-action')
  expect(node('[data-settings-target="app"]').getAttribute('aria-pressed')).toBe('true')
  expect(document.activeElement).toBe(node(tab('resources')))
  await click(tab('diagnostics')); expect(node<HTMLElement>('[data-performance-section="diagnostics"]').hidden).toBe(false)
  expect(node('[data-performance-capture]').isConnected).toBe(true)
  await click(tab('artifacts')); expect(node('[data-performance-profile-import]').isConnected).toBe(true)
  expect(api.performance.captureProfile).not.toHaveBeenCalled(); expect(api.performance.captureTrace).not.toHaveBeenCalled()
  expect(api.performance.captureScene).not.toHaveBeenCalled(); expect(api.performance.captureHeapSnapshot).not.toHaveBeenCalled()
})

it('reads both measurements at a retained peak without attributing current groups to that point', async () => {
  const value = snapshot()
  const sample = (observedAt: number, appCpuPercent: number | null, appRssKib: number | null) =>
    ({ observedAt, appCpuPercent, appRssKib })
  value.trend = [sample(1, 48, 103), sample(2, 13, 473), sample(3, 48, 201), sample(4, null, 115)]
  await render(value)
  const details = () => Array.from(document.querySelectorAll('.performance-live .performance-trend-detail > span'), item => item.textContent)
  const latest = node('.performance-live .performance-metric__value').textContent
  const peak = node<HTMLButtonElement>('[aria-label="Inspect App CPU peak"]')
  await act(async () => { node('[aria-label="App CPU history"]').focus() })
  expect(peak.isConnected).toBe(true)
  await act(async () => { peak.focus(); peak.click() })
  expect(details()).toEqual(['48%', '201 KiB'])
  expect(document.querySelectorAll('.performance-live .performance-trend__cursor')).toHaveLength(2)
  expect(node('.performance-live .performance-metric__value').textContent).toBe(latest)
  await click('[aria-label="Clear App CPU sample selection"]')
  await click('.performance-live [aria-label="Inspect Resident memory peak"]')
  expect(details()).toEqual(['13%', '473 KiB'])
  const chart = node('.performance-live [aria-label="Resident memory history"]')
  await act(async () => { chart.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })) })
  expect(details()).toEqual(['Unavailable', '115 KiB'])
  await click('.performance-live [aria-label="Clear Resident memory sample selection"]')
  expect(details()).toEqual(['3 readings', '4 readings'])
})

it('names independent CPU and memory leaders only from positive, current app samples', async () => {
  const value = snapshot(), source = value.observation!.app, app = source.data!
  const leaders = () => Array.from(document.querySelectorAll('.performance-live-metric .performance-metric__leader'), item => item.textContent)
  app.groups.find(group => group.role === 'main')!.cpuPercent = 154
  app.cpuPercent = 162
  await render(value)
  expect(leaders()).toEqual(['Top · Main 154.0%', 'Top · Renderer 320 MiB'])
  const cpu = node('.performance-live-metric .performance-metric__value')
  expect(cpu.textContent).toBe('162.0%')
  await dom.render(<PerformanceOverview snapshot={value} paused close={() => {}} onConfigure={() => {}} onViewScript={() => {}} />)
  expect(leaders()).toEqual([])
  source.state = 'stale'
  await render(value)
  expect(leaders()).toEqual([])
  source.state = 'available'
  app.cpuPercent = null
  app.groups.find(group => group.role === 'main')!.cpuPercent = null
  await render(value)
  expect(cpu.textContent).toBe('—')
  expect(node('.performance-live-metric').textContent).toContain('Measured groups')
  expect(leaders()[0]).toBe('Top · Renderer 12.8%')
  app.cpuPercent = 0
  for (const group of app.groups) group.cpuPercent = 0
  await render(value)
  expect(leaders()).toEqual(['Top · Renderer 320 MiB'])
  expect(node('.performance-live-metric .performance-metric__value')).toBe(cpu)
  expect(cpu.textContent).toBe('0.0%')
})

it('keeps each selected status metric and its own reading time behind one disclosure without another observer', async () => {
  const value = snapshot(), observation = value.observation!
  observation.process.lastSuccessAt! -= 60000
  observation.diagnostics.data!.host.network.observedAt! -= 120000
  const observe = vi.spyOn(api.toolkit, 'observe').mockImplementation((_id, read) => {
    read(value)
    return { dispose: vi.fn() }
  })
  const statusMetrics = { cpu: true, memory: true, appMemory: true, runMemory: true, disk: true, download: true, upload: true }
  useAppStore.setState({ config: { ...composerConfig, toolkit: { performance: { statusMetrics, networkInterface: 'en0' } } } })
  await dom.render(<PerformancePanel selectedToolId="performance" onSelectTool={() => {}} showMetrics />)
  const details = node<HTMLDetailsElement>('.performance-status-details')
  expect(details.open).toBe(false)
  expect(node('.performance-host').compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  await click('.performance-status-details > summary')
  expect(details.open).toBe(true)
  const rows = details.querySelectorAll('dd')
  expect(rows).toHaveLength(7)
  expect(rows[1]!.textContent).toContain('94%')
  expect(rows[2]!.textContent).toContain('640 MiB')
  expect(rows[3]!.textContent).toContain('Unavailable')
  expect(rows[3]!.textContent).toContain('7 / 8 roots observed')
  expect(rows[3]!.textContent).toContain('1m old')
  expect(rows[5]!.textContent).toContain('2.0 KiB/s')
  expect(rows[6]!.textContent).toContain('en0')
  expect(rows[6]!.textContent).toContain('2m old')
  await click('[data-performance-observation-toggle]')
  expect(details.open).toBe(true)
  expect(rows[2]!.textContent).toContain('Previous reading')
  expect(document.querySelector('[data-performance-live] [data-live=true]')).toBeNull()
  expect(observe).toHaveBeenCalledOnce()
})

it('leads with measured App trends and keeps unavailable samples honest', async () => {
  const value = snapshot()
  await render(value)
  const live = node<HTMLElement>('[data-performance-live]')
  expect(live.compareDocumentPosition(node('.performance-host')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(live.querySelectorAll('.performance-live-metric')).toHaveLength(2)
  expect(live.querySelectorAll('.performance-trend-reader[data-compact=true][data-live=true]')).toHaveLength(2)
  expect(live.querySelectorAll('.performance-trend__line')).toHaveLength(2)
  expect(live.querySelectorAll('.performance-trend__area')).toHaveLength(2)
  expect(live.querySelectorAll('.performance-trend__latest')).toHaveLength(2)
  expect(live.querySelector('.performance-run-summary')).not.toBeNull()

  for (const interrupted of [{ pending: true }, { error: 'Observation ended' }]) {
    await dom.render(<PerformanceOverview {...interrupted} snapshot={value} close={() => {}} onConfigure={() => {}} onViewScript={() => {}} />)
    expect(live.querySelectorAll('.performance-trend__latest')).toHaveLength(0)
    expect(live.querySelector('.performance-reading-time')?.textContent).toContain('Previous')
  }
  expect(document.querySelector('.performance-status-details')).toBeNull()
  const missing = snapshot()
  missing.executionId = 'missing-samples'
  missing.observation!.app = { state: 'unavailable', data: null, observedAt: missing.observedAt!, lastSuccessAt: missing.observation!.app.lastSuccessAt, reason: 'Original App source unavailable' }
  missing.trend = missing.trend.map(point => ({ ...point, appCpuPercent: null, appRssKib: null }))
  await render(missing)
  expect([...document.querySelectorAll('.performance-live-metric .performance-metric__value')].map(item => item.textContent)).toEqual(['—', '—'])
  expect(document.querySelectorAll('.performance-live .performance-trend__line')).toHaveLength(0)
  expect(document.querySelectorAll('.performance-live .performance-trend__latest')).toHaveLength(0)
  expect([...document.querySelectorAll('.performance-live .performance-trend > text')].map(item => item.textContent)).toEqual(['History unavailable', 'History unavailable'])
  expect(live.textContent).toContain('Original App source unavailable')
  expect(document.querySelector('[data-performance-live]')!.textContent).not.toContain('0.0%')
})

it('switches accessible sections by keyboard and restores each section reading position', async () => {
  await render()
  expect(node('.performance-navigation > .liquid-selection')).toBeTruthy()
  const body = node('.performance-body'); body.scrollTop = 120
  await act(async () => body.dispatchEvent(new Event('scroll', { bubbles: true })))
  await act(async () => node(tab('overview')).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })))
  expect(document.activeElement).toBe(node(tab('resources'))); expect(body.scrollTop).toBe(0)
  body.scrollTop = 80; await act(async () => body.dispatchEvent(new Event('scroll', { bubbles: true })))
  await act(async () => node(tab('resources')).dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })))
  expect(document.activeElement).toBe(node(tab('overview'))); expect(body.scrollTop).toBe(120)
  await click(tab('resources')); expect(body.scrollTop).toBe(80)
  expect(document.querySelectorAll('[role="tab"][tabindex="0"]')).toHaveLength(1)
  const selected = node('[role="tab"][aria-selected="true"]')
  expect(document.getElementById(selected.getAttribute('aria-controls')!)?.getAttribute('aria-labelledby')).toBe(selected.id)
})

it('keeps separate Host source times and does not use free memory to invent pressure', async () => {
  const value = snapshot(), source = value.observation!.diagnostics, host = source.data!.host
  host.pressure.observedAt! -= 120000; host.swap.observedAt! -= 60000
  await render(value)
  expect(node('[data-memory-pressure]').textContent).toBe('Warning')
  host.cpu.data!.percent = 0
  await render(value)
  expect(node('.performance-host-load [aria-label="System CPU"]').getAttribute('aria-valuenow')).toBe('0')
  expect(node('.performance-host-load [aria-label="System CPU"]').querySelector('circle')).not.toBeNull()
  expect(node('.performance-host-sources').textContent).toContain('2m old')
  expect(node('.performance-host-sources').textContent).toContain('1m old')
  host.pressure = { observedAt: null, data: null, unavailable: 'Pressure is not supported on this source' }
  host.cpu.data!.percent = null; host.cpu.data!.intervalMs = null; host.cpu.data!.unavailable = 'Waiting for a valid interval'
  await render(value)
  expect(node('[data-memory-pressure]').textContent).toBe('Unavailable')
  expect(node('.performance-host-sources').textContent).toContain('Pressure is not supported')
  expect(node('.performance-host-load').textContent).toContain('8 logical cores')
  expect(node('.performance-host-load').textContent).toContain('Waiting for interval')
  expect(node('.performance-host-load [aria-label="System CPU unavailable"]').querySelector('circle')).toBeNull()
  expect(document.querySelectorAll('.performance-host-load [role="meter"]')).toHaveLength(1)
  expect(node('[data-host-volume]').textContent).toContain('19.0 GiB')
})

it('keeps the selected link through unavailable interface readings and resumes its rates when the list returns', async () => {
  const value = snapshot()
  await render(value)
  const select = node<HTMLSelectElement>('[aria-label="Network interface"]')
  const key = JSON.stringify(['en0', 1])
  await act(async () => { select.value = key; select.dispatchEvent(new Event('change', { bubbles: true })) })
  const pending = snapshot()
  pending.observation!.diagnostics = { state: 'pending', observedAt: null, lastSuccessAt: null, reason: null, data: null }
  parseMetricsObservation(pending.observation!)
  await render(pending)
  expect(node('[data-host-network] summary').textContent).toContain('Waiting for interfaces')
  expect(node<HTMLSelectElement>('[aria-label="Network interface"]').value).toBe(key)
  const interrupted = snapshot()
  interrupted.observation!.diagnostics.data!.host.network = { data: null, observedAt: null, unavailable: 'Interface counters are unavailable' }
  parseMetricsObservation(interrupted.observation!)
  await render(interrupted)
  expect(node('[data-host-network] summary').textContent).toContain('Interface list unavailable')
  expect(node('[data-host-network]').textContent).toContain('Interface counters are unavailable')
  expect(node('[data-host-network]').textContent).not.toContain('missing')
  expect(node<HTMLSelectElement>('[aria-label="Network interface"]').value).toBe(key)
  expect(node('.performance-network-rates').textContent).toBe('↓ Download—↑ Upload—')
  await render(value)
  expect(node<HTMLSelectElement>('[aria-label="Network interface"]').value).toBe(key)
  expect(node('[data-host-network] summary').textContent).toContain('en0 · ↓ 2.0 KiB/s · ↑ 1.0 KiB/s')
})

it('reads one selected interface without summing duplicated VPN traffic or replacing a vanished identity', async () => {
  const value = snapshot(); await render(value)
  const select = node<HTMLSelectElement>('[aria-label="Network interface"]')
  expect(select.value).toBe(''); expect(node('.performance-network-rates').textContent).toBe('↓ Download—↑ Upload—')
  await act(async () => { select.value = JSON.stringify(['en0', 1]); select.dispatchEvent(new Event('change', { bubbles: true })) })
  expect(node('.performance-network-rates').textContent).toContain('2.0 KiB/s')
  expect(node('.performance-network-rates').textContent).not.toContain('4.0 KiB/s')
  const network = value.observation!.diagnostics.data!.host.network
  network.data!.interfaces = network.data!.interfaces.filter(item => item.name !== 'en0')
  await render(value)
  expect(node<HTMLSelectElement>('[aria-label="Network interface"]').value).toBe(JSON.stringify(['en0', 1]))
  expect(node('[data-host-network] summary').textContent).toContain('Selected interface missing')
  expect(node('[data-host-network]').textContent).toContain('selected interface is missing')
  expect(node('.performance-network-rates').textContent).toBe('↓ Download—↑ Upload—')
  network.data!.interfaces.push({ name: 'en0', linkId: 3, receivedBytes: 1, sentBytes: 1, receiveBytesPerSecond: null, sendBytesPerSecond: null, intervalMs: null, unavailable: 'New interface interval' })
  await render(value)
  expect(node<HTMLSelectElement>('[aria-label="Network interface"]').value).toBe(JSON.stringify(['en0', 1]))
  await act(async () => { select.value = JSON.stringify(['en0', 3]); select.dispatchEvent(new Event('change', { bubbles: true })) })
  expect(node('[data-host-network]').textContent).toContain('New interface interval')
  expect(node('.performance-network-rates').textContent).toBe('↓ Download—↑ Upload—')
})

it('expands and compacts the same actual ToolkitPopover without replacing its local readers', async () => {
  const value = snapshot()
  function Tool() {
    const [selected, setSelected] = useState<string | symbol | null>('performance')
    return <ToolkitPopover toolId="performance" name="Performance" icon={null} selectedToolId={selected} onSelectTool={setSelected}>{close =>
      <PerformanceOverview snapshot={value} close={close} onConfigure={() => {}} onViewScript={() => {}} />}</ToolkitPopover>
  }
  await dom.render(<Tool />)
  const panel = node('.performance-popover'), input = node('[aria-label="Choose saved CPU profile"]'), capture = node('[data-performance-capture]')
  await click('[aria-label="Expand Performance"]'); expect(panel.dataset.performanceExpanded).toBe('true')
  await click(tab('artifacts')); await click('[aria-label="Compact Performance"]')
  expect(node('.performance-popover')).toBe(panel); expect(panel.dataset.performanceExpanded).toBe('false')
  expect(node('[aria-label="Choose saved CPU profile"]')).toBe(input); expect(node('[data-performance-capture]')).toBe(capture)
  await click('[aria-label="Close Performance"]'); expect(document.querySelector('.performance-popover')).toBeNull()
})

it('keeps the Run source age and incomplete coverage visible beside a fresh App summary', async () => {
  const value = snapshot(), observed = value.observation!, process = observed.process
  process.state = 'stale'; process.lastSuccessAt! -= 60000; process.observedAt! -= 60000
  process.reason = 'Original process source failed while App stayed fresh'
  observed.runTotals!.cpuPercent = 41.7; observed.runTotals!.rssKib = 1048576
  await render(value)
  const overview = node('[data-performance-section="overview"]')
  expect(observed.app.state).toBe('available')
  expect(overview.textContent).toContain('1m old')
  expect(overview.textContent).toContain('Previous reading')
  expect(overview.textContent).toContain('Original process source failed')
  expect(overview.textContent).toContain('missing roots; totals incomplete')
  expect(overview.textContent).toContain('18.4%')
  expect(node('.performance-overview-runs').textContent).toContain('41.7%')
  expect(node('.performance-overview-runs').textContent).toContain('1.0 GiB')
})


function prepareRuns() {
  const value = snapshot(), session = composerSession('client-reader')
  session.workspacePath = fixturePath('home/projects/repo')
  session.control = { ...session.control, agentSessionId: 'durable-reader', run: { runId: 'observed-reader' } }
  const run = value.observation!.process.data![0]!
  value.observation!.process.data = [{ ...run, hostId: 'local', runId: 'observed-reader', cpuPercent: 12.3 },
    { ...run, hostId: 'local', runId: 'unmapped-reader', cpuPercent: 4.3 }]
  delete value.document!.agentCards
  useAppStore.setState({ sessions: [session], config: { ...composerConfig, workspaces: [{ ...composerConfig.workspaces[0]!, path: session.workspacePath }] }, agentNames: { [session.id]: 'Atlas' }, localHome: fixturePath('home'),
    loading: false, tabs: {}, layouts: {}, activeWorkspaceId: 'workspace', mainSurface: 'workbench', closingWorkbenchViews: {},
    agentFocus: { execution: { sessionId: null, history: [] }, pmo: { sessionId: null } } })
  return { value, session }
}

it('resolves visible Run identities without result cards and navigates through the original client Session action', async () => {
  const { value, session } = prepareRuns(), close = vi.fn()
  const select = vi.spyOn(useAppStore.getState(), 'selectSession')
  await dom.render(<PerformanceOverview snapshot={value} close={close} onConfigure={() => {}} onViewScript={() => {}} />)
  await click(tab('resources')); await click('[data-settings-target="runs"]')
  const row = node('[data-run-id="observed-reader"]')
  expect(row.textContent).toContain('Atlas'); expect(row.textContent).toContain('Project')
  expect(row.querySelector('[data-card-field="workspace"]')?.textContent).toContain('~/projects/repo')
  expect(row.querySelector('[data-card-field="workspace"]')?.getAttribute('title')).toBe('~/projects/repo')
  const unmapped = node('[data-run-id="unmapped-reader"]')
  expect(unmapped.textContent).toContain('Agent identity unavailable'); expect(unmapped.textContent).toContain('4.3%')
  expect(unmapped.querySelector('[data-performance-open-run]')).toBeNull()
  await click('[data-run-id="observed-reader"] [data-performance-open-run]')
  expect(select).toHaveBeenCalledExactlyOnceWith(session.id)
  expect(close).toHaveBeenCalledOnce()
  const state = useAppStore.getState()
  expect(state.agentFocus.execution.sessionId).toBe(session.id)
  expect(Object.values(state.tabs).some(tab => JSON.stringify(tab).includes(session.id))).toBe(true)
  expect(state.sessions).toEqual([session]); expect(state.sessions[0]!.control.run.runId).toBe('observed-reader')
})

it('retains the reading on a refused navigation and revalidates a stale Run at click time', async () => {
  const { value, session } = prepareRuns(), close = vi.fn()
  useAppStore.setState({ closingWorkbenchViews: { held: { tabId: 'held', reservedSessionIds: [session.id] } } })
  const select = vi.spyOn(useAppStore.getState(), 'selectSession')
  await dom.render(<PerformanceOverview snapshot={value} close={close} onConfigure={() => {}} onViewScript={() => {}} />)
  await click(tab('resources')); await click('[data-settings-target="runs"]')
  await click('[data-performance-open-run]')
  expect(select).toHaveBeenCalledOnce(); expect(close).not.toHaveBeenCalled()
  expect(node('[data-run-id="observed-reader"] [role="status"]').textContent).toContain('reading are kept')
  expect(node('[data-run-id="observed-reader"]').textContent).toContain('12.3%')
  const button = node<HTMLButtonElement>('[data-performance-open-run]')
  await act(async () => {
    useAppStore.setState({ closingWorkbenchViews: {}, sessions: [{ ...session, control: { ...session.control, run: { runId: 'replacement-reader' } } }] })
    expect(button.isConnected).toBe(true); button.click()
  })
  expect(select).toHaveBeenCalledOnce(); expect(close).not.toHaveBeenCalled()
  expect(node('[data-run-id="observed-reader"] [role="status"]').textContent).toContain('identity unavailable')
  expect(node('[data-run-id="observed-reader"]').textContent).toContain('12.3%')
  expect(useAppStore.getState().tabs).toEqual({})
})

function toolSample() {
  const value = snapshot(), observation = value.observation!
  const runs = observation.process.data!.slice(0, 7)
  observation.process.data = runs
  const last = runs[5]!
  last.tools = { groups: [{ name: 'project-index', instances: 2, processCount: 2, rssKib: 122880, cpuPercent: 0,
    oldestAgeSeconds: 3723, repeatParentPid: last.rootPid, growth: { rssKib: 16384, samples: 4 } }], omittedGroups: 0 }
  observation.runTotals = {
    coverage: { trackedRuns: runs.length, observedRoots: runs.length, missingRoots: 0 },
    processCount: runs.length * 3, cpuPercent: 42.8, rssKib: runs.reduce((sum, run) => sum + run.rssKib!, 0),
    detachedTools: { items: [{ name: 'file-monitor', hostId: 'local', runId: 'former-run', pid: 7865, rssKib: 262144 }], omitted: 2 }
  }
  delete value.document!.agentCards
  parseMetricsObservation(observation)
  return value
}

async function openRuns(value: ReturnType<typeof snapshot>) {
  await render(value)
  await click(tab('resources'))
  await click('[data-settings-target="runs"]')
}

it('finds tool signals below the top five and separates detached processes from Run totals', async () => {
  const value = toolSample()
  await openRuns(value)
  expect(document.querySelectorAll('[data-run-id]')).toHaveLength(5)
  expect(document.querySelector('[data-run-id="preparation-run-6"]')).toBeNull()
  const review = node('.performance-tool-review')
  expect(review.textContent).toContain('Review tools')
  expect(review.textContent).toContain('Title matches 1 · RSS growth 1 · Detached 3')
  expect(review.textContent).not.toContain('project-index')
  expect(node('[data-run-total-values]').textContent).toContain('3.0 GiB')
  await click('.performance-tool-review summary')
  expect(review.textContent).toContain('local / preparation-run-6')
  expect(review.textContent).toContain('Matching launch titles under PID 3106')
  expect(review.textContent).toContain('RSS +16 MiB over 4 samples')
  expect(review.textContent).toContain('cannot confirm who uses a tool')
  expect(review.textContent).toContain('excluded from Run totals')
  expect(review.textContent).toContain('file-monitor · local / former-run')
  expect(review.textContent).toContain('PID 7865 · 256 MiB RSS')
  expect(review.textContent).toContain('Detached processes omitted · 2')
  expect(document.querySelectorAll('[data-run-id]')).toHaveLength(5)
  await click('.performance-tool-review summary')
  await click('.performance-show-all')
  await click('[data-run-id="preparation-run-6"] summary')
  const row = node('[data-run-id="preparation-run-6"]')
  expect(row.textContent).toContain('2 instances · 2 processes · Oldest 1h02m03s')
  expect(row.textContent).toContain('Included in descendants')
  expect(row.textContent).not.toContain('file-monitor')
  expect(row.querySelector('.performance-tool-item')?.textContent).toContain('project-index0.0%120 MiB')
  await click('[data-run-id="preparation-run-6"] summary')
  expect(row.textContent).not.toContain('project-index')
})

it('keeps independent signals and the detached identity when its original Run is gone', async () => {
  const value = toolSample(), observation = value.observation!
  const group = observation.process.data![5]!.tools!.groups[0]!
  group.growth = null
  parseMetricsObservation(observation)
  await openRuns(value)
  const summary = () => node('.performance-tool-review summary span').textContent
  expect(summary()).toBe('Title matches 1 · Detached 3')
  const growing = toolSample()
  growing.observation!.process.data![5]!.tools!.groups[0]!.repeatParentPid = null
  parseMetricsObservation(growing.observation)
  await render(growing)
  expect(summary()).toBe('RSS growth 1 · Detached 3')
  const detached = toolSample(), source = detached.observation!
  source.process.data = []
  source.runTotals = { ...source.runTotals!, coverage: { trackedRuns: 0, observedRoots: 0, missingRoots: 0 }, processCount: 0, cpuPercent: 0, rssKib: 0 }
  parseMetricsObservation(source)
  await render(detached)
  expect(summary()).toBe('Detached 3')
  await click('.performance-tool-review summary')
  expect(node('.performance-tool-review').textContent).toContain('file-monitor · local / former-run')
  expect(node('[data-run-total-values]').textContent).toContain('0 KiB')
  const missing = structuredClone(detached)
  missing.observation!.process = { state: 'unavailable', observedAt: null, lastSuccessAt: null, data: null, reason: 'No process sample' }
  missing.observation!.runTotals = null
  parseMetricsObservation(missing.observation)
  await render(missing)
  expect(document.querySelector('.performance-tool-review')).toBeNull()
  expect(node('[data-performance-section="resources"]').textContent).toContain('No process sample')
})

it('keeps previous tool facts clearly historical during interruptions and suppresses unsupported signals', async () => {
  const value = toolSample()
  await openRuns(value)
  await click('.performance-tool-review summary')
  for (const state of [{ paused: true }, { pending: true }, { error: 'Observation ended' }]) {
    await dom.render(<PerformanceOverview {...state} snapshot={value} close={() => {}} onConfigure={() => {}} onViewScript={() => {}} />)
    expect(node('.performance-tool-review summary').textContent).toContain('Past tool readings')
    expect(node('.performance-tool-review').textContent).toContain('project-index')
  }
  const old = structuredClone(value)
  old.observation!.process.state = 'stale'
  old.observation!.process.reason = 'Process scan failed'
  parseMetricsObservation(old.observation)
  await render(old)
  expect(node('.performance-tool-review summary').textContent).toContain('Past tool readings')
  expect(node('[data-performance-section="resources"]').textContent).toContain('Process scan failed')
  await render({ ...value, state: 'paused' })
  expect(node('.performance-tool-review summary').textContent).toContain('Past tool readings')
  const next = structuredClone(value)
  const runs = next.observation!.process.data!
  runs[0]!.processCount = 5
  runs[0]!.descendantProcessCount = 4
  next.observation!.runTotals!.processCount! += 2
  runs[0]!.tools = { groups: [{ ...runs[5]!.tools!.groups[0]!, oldestAgeSeconds: null, growth: null, repeatParentPid: null }], omittedGroups: 2 }
  delete runs[5]!.tools
  delete next.observation!.runTotals!.detachedTools
  parseMetricsObservation(next.observation)
  await render(next)
  expect(document.querySelector('.performance-tool-review')).toBeNull()
  expect(node('[data-performance-section="resources"]').textContent).toContain('2 tool groups omitted across Runs')
  await click('[data-run-id="preparation-run-1"] summary')
  expect(node('[data-run-id="preparation-run-1"]').textContent).toContain('2 instances · 2 processes · Oldest unknown')
  expect(node('[data-run-id="preparation-run-1"]').textContent).toContain('2 more groups omitted. Other signals may be missing.')
  await click('[data-run-id="preparation-run-2"] summary')
  expect(node('[data-run-id="preparation-run-2"]').textContent).toContain('Tool breakdown unavailable')
  await render(value)
  expect(node('.performance-tool-review summary').textContent).toContain('Review tools')
})

it('does no hidden tool scan and reads details for five groups until the user requests more', async () => {
  const value = toolSample(), observation = value.observation!, template = observation.process.data![5]!
  const group = template.tools!.groups[0]!
  let signalReads = 0, detailReads = 0
  const sample = (size: number) => {
    const next = structuredClone(value), metrics = next.observation!
    metrics.process.data = Array.from({ length: size }, (_, i) => ({ ...template, runId: 'worker-' + i, rootPid: 4000 + i,
      tools: { omittedGroups: 0, groups: [{ ...group, repeatParentPid: 4000 + i }] } }))
    metrics.runTotals = { coverage: { trackedRuns: size, observedRoots: size, missingRoots: 0 }, cpuPercent: 0,
      rssKib: size * template.rssKib!, processCount: size * template.processCount! }
    parseMetricsObservation(metrics)
    for (const run of metrics.process.data) {
      const groups = run.tools!.groups
      groups[0] = new Proxy(groups[0]!, { get(target, key) {
        if (key === 'repeatParentPid') signalReads++
        if (key === 'rssKib') detailReads++
        return Reflect.get(target, key)
      } })
    }
    signalReads = detailReads = 0
    return next
  }
  await render(sample(128))
  await click(tab('resources'))
  expect(signalReads).toBe(0)
  await click('[data-settings-target="runs"]')
  expect(signalReads).toBeGreaterThanOrEqual(128)
  expect(detailReads).toBe(0)
  await click('.performance-tool-review summary')
  expect(node('.performance-tool-review summary').textContent).toContain('Title matches 128')
  expect(document.querySelectorAll('.performance-tool-item')).toHaveLength(5)
  expect(detailReads).toBe(5)
  await render(sample(256))
  expect(node('.performance-tool-review summary').textContent).toContain('RSS growth 256')
  expect(detailReads).toBe(5)
  await click('.performance-tool-review button')
  expect(document.querySelectorAll('.performance-tool-item')).toHaveLength(256)
  await click('.performance-tool-review button')
  expect(document.querySelectorAll('.performance-tool-item')).toHaveLength(5)
  signalReads = detailReads = 0
  await click(tab('overview'))
  expect([signalReads, detailReads]).toEqual([0, 0])
  await render(sample(512))
  expect([signalReads, detailReads]).toEqual([0, 0])
  await click(tab('resources'))
  expect(node('.performance-tool-review summary').textContent).toContain('RSS growth 512')
  expect(document.querySelectorAll('.performance-tool-item')).toHaveLength(5)
})
