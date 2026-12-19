import { AGENT_OBSERVATION_TOOL_ID, OUTPUT_BUCKET_MS, outputThroughput } from '@agentmux/core/output-throughput'
import { BuiltinAgentObservationSettings } from '../../../src/renderer/src/components/settings/BuiltinAgentObservationSettings'
import { DEFAULT_AGENT_OBSERVATION_PREFERENCES } from '../../../src/shared/toolkit-preferences'
import { offlineProfiles, offlineSnapshot } from '../performance-reclaim/offline-data'
import { parseRendererCacheResult } from '@agentmux/core/control'
import { usageSample } from './usage-sample'
import { createRoot } from 'react-dom/client'
import { mountThemeRuntime, updateThemeSelection } from '@agentmux/client-ui/theme'
import type { ToolkitConfirmedResult, ToolkitInlineToolConfiguration } from '@agentmux/core/control'
import { createInputPerformanceRecorder, hostedCarrierPerformance } from '../../../../../packages/core/src/performance-diagnostics'
import { deepMetricsSnapshot, usageTurnFixture } from '../../../../../packages/core/test/helpers/toolkit-metrics'
import { ToolkitStatusBar } from '../../../src/renderer/src/components/toolkit/ToolkitStatusBar'
import { WindowUtilityBar } from '../../../src/renderer/src/components/WindowUtilityBar'
import { AgentSettingsPane } from '../../../src/renderer/src/components/settings/AgentSettingsPane'
import { BuiltinPerformanceSettings } from '../../../src/renderer/src/components/settings/BuiltinPerformanceSettings'
import { api } from '../../../src/renderer/src/lib/api'
import { useAppStore } from '../../../src/renderer/src/store'
import type { AppConfig, SessionSnapshot } from '../../../src/shared/contracts'
import '../../../src/renderer/src/styles/index.css'

const performance = { enabled: true, statusBar: 'icon', networkInterface: 'en0',
  statusMetrics: { cpu: true, memory: true, appMemory: true, runMemory: true, disk: true, download: true, upload: true } } as const
const now = Date.now()
const readings = deepMetricsSnapshot()
const source = <T,>(data: T) => ({ data, observedAt: now, unavailable: null })
readings.observedAt = now
readings.trend = [8, 10, 9, 12, 7, 16, 10, 18, 20, 13, 12, 44, 32, 37, 20, 16, 18, 12, 26, 22]
  .map((appCpuPercent, index, series) => {
    const age = series.length - 1 - index
    return { observedAt: now - age * 1000, appCpuPercent,
      appRssKib: 3 * 2 ** 20 - (age * 11 + age % 4 * 9) * 1024 }
  })
const available = { state: 'available', observedAt: now, lastSuccessAt: now, reason: null } as const
readings.observation!.app = { ...available, data: { rssKib: 3 * 2 ** 20, processCount: 8, cpuPercent: 22,
  groups: [
    { role: 'renderer', processCount: 5, cpuPercent: 17.8, rssKib: 1024 ** 2 },
    { role: 'browser', processCount: 3, cpuPercent: 4.2, rssKib: 2 * 1024 ** 2 }
  ], processes: [], omittedProcesses: 8, logicalCpuCount: 8, unavailable: null } }
readings.observation!.process = { ...available, data: [] }
readings.observation!.runTotals = { rssKib: 12 * 2 ** 20, processCount: 124, cpuPercent: 15,
  coverage: { trackedRuns: 20, observedRoots: 20, missingRoots: 0 } }
readings.observation!.diagnostics = { state: 'available', observedAt: now, lastSuccessAt: now, reason: null, data: {
  main: { processId: readings.observation!.scope.mainPid, observedAt: now, input: createInputPerformanceRecorder().snapshot(), carrier: hostedCarrierPerformance.snapshot() },
  eventLoop: { resolutionMs: 20, generation: 0, count: 0, meanMs: null, maxMs: null },
  hosts: [], omittedHosts: 0, storageUnavailable: null,
  storage: { location: 'main-user-home-volume', totalBytes: 2 ** 40, availableBytes: 2 ** 37 },
  host: {
    cpu: source({ basis: 'whole-host-capacity', percent: 36, intervalMs: 1000, logicalCpuCount: 8, unavailable: null }),
    memory: source({ source: 'node-os', totalBytes: 64 * 2 ** 30, freeBytes: 16 * 2 ** 30 }),
    swap: { data: null, observedAt: null, unavailable: 'Not observed' }, pressure: { data: null, observedAt: null, unavailable: 'Not observed' },
    network: source({ source: 'darwin-netstat-link', interfaces: [
      { name: 'en0', linkId: 1, intervalMs: 1000, sentBytes: 512, receivedBytes: 65536, sendBytesPerSecond: 512, receiveBytesPerSecond: 65536, unavailable: null }
    ] })
  }
} }
api.browser.listProfiles = async () => structuredClone(offlineProfiles)
api.browser.listTargets = async () => ({ targets: [], coverage: 'complete' })
api.browser.onTargetsChanged = () => () => {}
api.browser.inspectProfileStorage = async profileId => ({
  snapshot: { ...offlineSnapshot(profileId), observedAt: now }, receipt: null, pending: []
})
api.performance.inspectCache = async input => parseRendererCacheResult({
  ...input, schema: 'agentmux.renderer-cache.v1', scope: 'renderer-process-platform-cache', units: 'bytes',
  action: 'inspect', status: 'completed', timing: { requestedAt: now, finishedAt: now },
  sourceVerified: { before: true, after: true }, clear: { requested: false, completed: false },
  before: { sampledAt: now, usage: Object.fromEntries(Object.entries({
    images: 27, scripts: 16, fonts: 4, cssStyleSheets: 2, xslStyleSheets: 0, other: 1
  }).map(([name, mib]) => [name, { count: mib, sizeBytes: mib * 2 ** 20, decodedBytes: 0 }])) },
  after: null, issues: []
}, input, 'inspect')
const definition: ToolkitInlineToolConfiguration = { id: 'quota', name: 'Quota', icon: 'gauge', enabled: true, revision: 'test-version',
  showStatusMetric: true, statusBar: 'icon', autoStart: false, workspacePath: '/', script: 'test()', args: [] }
const execution: ToolkitConfirmedResult = { definition, executionId: 'test-execution', invocationId: 'test-execution',
  expectedLatestExecutionId: null, target: { workspacePath: '/' }, run: { hostId: 'local', runId: 'test-run' },
  startedAt: now - 100, endedAt: now, state: 'succeeded', reason: null, exitCode: 0, text: '',
  document: { schema: 'agentmux.toolkit.result.v1', summary: 'Quota remaining', items: [], links: [], notice: '', statusMetric: { label: 'Quota', value: 42, unit: '%' } }
}
let coverage: 'timed' | 'untimed' | 'partial' = 'timed'
api.toolkit.observe = (toolId, read) => {
  if (toolId === AGENT_OBSERVATION_TOOL_ID) {
    const events = Array.from({ length: 30 }, (_, index) => ({
      source: String(index % 16), at: now - (29 - index) * OUTPUT_BUCKET_MS,
      inputTokens: 54000 + index * 1000 + (index * 7 % 11) * 16000,
      cachedInputTokens: 48000 + index * 800 + (index * 7 % 11) * 15000,
      ...(coverage === 'timed' && index % 3 && { generationMs: 38500 }),
      outputTokens: 3500 + Math.round(1250 * Math.cos(index * 0.53) + 420 * Math.sin(index * 1.7))
    })).flatMap((bucket, index) => {
      // Vary report density independently of token rates, preserving each bucket total.
      const count = 1 + index * 3 % 5
      return Array.from({ length: count }, (_, i) => {
        const part = (n: number) => Math.floor(n / count) + Number(i < n % count)
        return { ...bucket, outputTokens: part(bucket.outputTokens), inputTokens: part(bucket.inputTokens),
          cachedInputTokens: part(bucket.cachedInputTokens), ...(bucket.generationMs && { generationMs: part(bucket.generationMs) }) }
      })
    })
    read({ schema: 'agentmux.toolkit.v1', kind: 'throughput', toolId,
      observation: coverage === 'partial' ? outputThroughput([], now, 0, [], true) : outputThroughput(events, now, 18, ['codex', 'claude'], false) })
  }
  if (toolId === 'performance') read(readings)
  if (toolId === 'quota') read({ schema: 'agentmux.toolkit.v1', kind: 'script', toolId, definition, state: 'succeeded', reason: null,
    admission: null, latestConfirmed: execution, consumerCount: 1, sequence: 1 })
  return { dispose() {} }
}
api.deviceManagement.ls = async () => ({ hostId: 'local', mobileAccess: { state: 'connected', message: 'Available' }, devices: [
  { deviceId: 'phone', name: 'Test phone', createdAt: now, online: true }
] })
let showUsage = false
const responses = usageSample(now)
const sampledAt = responses.at(-1)!.at + 3 * 60000
const turn = usageTurnFixture('active', sampledAt, 2000, [
  200, 252, 322, 400, 484, 562, 654, 738, 812, 876, 944, 1030, 1140, 1258, 1364, 1484, 1604, 1736, 1826
])
api.sessions.observeHistory = async () => ({ source: { providerId: 'codex', nativeSessionId: 'native-source' }, dispose() {} })
api.sessions.readHistory = async reference => ({
  ...reference, source: 'native', revision: 'test-version', availability: 'available', order: 'chronological-page', budgetBytes: 131072,
  nativeSource: { providerId: 'codex', nativeSessionId: 'native-source' }, nextCursor: null, items: [],
  kind: 'model-usage', modelUsage: {
    observedAt: sampledAt, truncated: true, responses: [...responses.slice(2),
      { at: sampledAt - 60000, model: responses.at(-1)!.model, outputTokens: 420, inputTokens: 7200, cachedInputTokens: 4800 },
      { at: sampledAt - 2000, model: responses.at(-1)!.model, outputTokens: 1826, inputTokens: 10800, cachedInputTokens: 9600 }],
    ...(showUsage ? { turn } : {}),
    completed: { id: 'turn', outputTokens: 420, durationMs: 20000, decode: { measuredTokens: 245, measuredMs: 5000 }, at: sampledAt - 60000 }
  }
})
const extraTools = ['Notes backup', 'Workspace report', 'Disk check', 'Release status'].map((name, index) => ({
  ...definition, id: 'extra-' + index, name, statusBar: 'label' as const, showStatusMetric: false
}))
const config: AppConfig = {
  version: 9, hosts: [{ id: 'local', kind: 'local', label: 'This Mac' }],
  executors: { codex: { label: 'Codex', providerId: 'codex', command: 'codex', args: [], env: {}, injectAgentMuxGuide: true } }, workspaces: [], appearance: { terminalTheme: 'graphite' },
  browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, more: true, saveBookmark: true } },
  toolkit: { performance, mobileConnection: { showActiveDevices: true }, agentObservation: { enabled: true }, tools: [definition, ...extraTools] }
}
const agent: SessionSnapshot = {
  id: 'agent', kind: 'agent', hostId: 'local', providerId: 'codex', executorId: 'codex', label: 'Workspace agent',
  workspacePath: '/', createdAt: now, updatedAt: now, agentSessionUpdatedAt: now,
  processState: 'running', status: { state: 'running', source: 'run-process', observedAt: now },
  latestOutputBytes: 0, promptSubmissionPredecessor: null,
  capabilities: { terminal: true, timeline: 'complete-events', permission: 'observe', providerResume: true, replyCorrelation: 'none' },
  nativeHandle: { kind: 'provider', providerId: 'codex', sessionId: 'native-source' },
  control: { kind: 'agent', hostId: 'local', agentSessionId: 'agent', run: { runId: 'agent-run' } }
}
useAppStore.setState({ config, detectExecutors: async () => {}, loading: false, sessions: [agent], agentFocus: { execution: { sessionId: agent.id, history: [] }, pmo: { sessionId: null } } })
mountThemeRuntime(window, { appAppearance: 'light' })
const root = createRoot(document.body.appendChild(document.createElement('div')))
;(window as Window & { metricsScene?: unknown }).metricsScene = (theme: 'light' | 'dark', scene: 'footer' | 'settings' | 'baseline' | 'usage' | 'observation', sample: typeof coverage = 'timed') => {
  coverage = sample
  showUsage = scene === 'usage'
  const showRSS = scene !== 'baseline'
  useAppStore.setState({ sessions: showUsage ? [{ ...agent, semanticStatus: { state: 'working', source: 'native-hook', observedAt: now, nativeTurnId: 'active' } }] : [agent],
    config: { ...config, toolkit: { ...config.toolkit,
      ...(showUsage ? { agentObservation: { scope: { kind: 'focus' as const } } } : {}), performance: { ...performance,
    statusMetrics: { ...performance.statusMetrics, appMemory: showRSS, runMemory: showRSS } } } } })
  updateThemeSelection({ appAppearance: theme })
  root.render(<div style={{ height: '100vh', background: 'var(--surface-0)', display: 'flex', flexDirection: 'column' }}>
    <main className={showUsage || scene === 'observation' ? 'settings-content__scroll' : undefined} data-settings-pane={showUsage ? 'agents' : scene === 'observation' ? 'toolkit-observation' : scene === 'settings' ? 'toolkit-performance' : undefined} style={{ flex: 1, height: 0, minHeight: 0, padding: scene === 'footer' ? 0 : 18, overflowY: 'auto' }}>{showUsage ?
      <AgentSettingsPane config={config} executorId="codex" onSave={async () => {}} /> : scene === 'observation' ?
      <BuiltinAgentObservationSettings preferences={DEFAULT_AGENT_OBSERVATION_PREFERENCES} active onSave={async () => {}} /> : scene === 'settings' ?
      <BuiltinPerformanceSettings active performance={performance} onSave={async () => {}} /> : null}</main>
    <footer className="window-status-bar">
      <div className="window-status-bar__surface-switch"><span className="window-status-bar__utility-button">Work</span></div>
      <div className="window-status-bar__right"><WindowUtilityBar toolkit={<ToolkitStatusBar />} /></div>
    </footer>
  </div>)
}
