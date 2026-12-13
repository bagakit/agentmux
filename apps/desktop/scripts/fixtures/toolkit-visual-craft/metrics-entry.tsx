import { createRoot } from 'react-dom/client'
import { mountThemeRuntime, updateThemeSelection } from '@agentmux/client-ui/theme'
import type { ToolkitConfirmedResult, ToolkitInlineToolConfiguration } from '@agentmux/core/control'
import { deepMetricsSnapshot } from '../../../../../packages/core/test/helpers/toolkit-metrics'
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
const available = { state: 'available', observedAt: now, lastSuccessAt: now, reason: null } as const
readings.observation!.app = { ...available, data: { rssKib: 3 * 2 ** 20, processCount: 8, cpuPercent: 22,
  groups: [], processes: [], omittedProcesses: 8, logicalCpuCount: 8, unavailable: null } }
readings.observation!.process = { ...available, data: [] }
readings.observation!.runTotals = { rssKib: 12 * 2 ** 20, processCount: 124, cpuPercent: 15,
  coverage: { trackedRuns: 20, observedRoots: 20, missingRoots: 0 } }
readings.observation!.diagnostics = { state: 'available', observedAt: now, lastSuccessAt: now, reason: null, data: {
  eventLoop: { resolutionMs: 20, generation: 0, count: 0, meanMs: null, maxMs: null },
  hosts: [], omittedHosts: 0, storageUnavailable: null,
  storage: { location: 'main-user-home-volume', totalBytes: 2 ** 40, availableBytes: 2 ** 37 },
  host: {
    cpu: source({ basis: 'whole-host-capacity', percent: 36, intervalMs: 1000, logicalCpuCount: 8, unavailable: null }),
    memory: source({ source: 'node-os', totalBytes: 64, freeBytes: 16 }),
    swap: { data: null, observedAt: null, unavailable: 'Not observed' }, pressure: { data: null, observedAt: null, unavailable: 'Not observed' },
    network: source({ source: 'darwin-netstat-link', interfaces: [
      { name: 'en0', linkId: 1, intervalMs: 1000, sentBytes: 512, receivedBytes: 65536, sendBytesPerSecond: 512, receiveBytesPerSecond: 65536, unavailable: null }
    ] })
  }
} }
const definition: ToolkitInlineToolConfiguration = { id: 'quota', name: 'Quota', icon: 'gauge', enabled: true, revision: 'test-version',
  showStatusMetric: true, statusBar: 'icon', autoStart: false, workspacePath: '/', script: 'test()', args: [] }
const execution: ToolkitConfirmedResult = { definition, executionId: 'test-execution', invocationId: 'test-execution',
  expectedLatestExecutionId: null, target: { workspacePath: '/' }, run: { hostId: 'local', runId: 'test-run' },
  startedAt: now - 100, endedAt: now, state: 'succeeded', reason: null, exitCode: 0, text: '',
  document: { schema: 'agentmux.toolkit.result.v1', summary: 'Quota remaining', items: [], links: [], notice: '', statusMetric: { label: 'Quota', value: 42, unit: '%' } }
}
api.toolkit.observe = (toolId, read) => {
  if (toolId === 'performance') read(readings)
  if (toolId === 'quota') read({ schema: 'agentmux.toolkit.v1', kind: 'script', toolId, definition, state: 'succeeded', reason: null,
    admission: null, latestConfirmed: execution, consumerCount: 1, sequence: 1 })
  return { dispose() {} }
}
api.deviceManagement.ls = async () => ({ hostId: 'local', mobileAccess: { state: 'connected', message: 'Available' }, devices: [
  { deviceId: 'phone', name: 'Test phone', createdAt: now, online: true }
] })
let showUsage = false
api.sessions.observeHistory = async () => ({ source: { providerId: 'codex', nativeSessionId: 'native-source' }, dispose() {} })
api.sessions.readHistory = async reference => ({
  ...reference, source: 'native', revision: 'test-version', availability: 'available', order: 'chronological-page', budgetBytes: 131072,
  nativeSource: { providerId: 'codex', nativeSessionId: 'native-source' }, nextCursor: null, items: [],
  kind: 'model-usage', modelUsage: {
    observedAt: now, truncated: true,
    responses: Array.from({ length: 40 }, (_, i) => ({
      at: now - (39 - i) * 5000, model: i % 7 === 2 ? 'gpt-5-mini' : i % 3 === 0 ? 'gpt-5.4' : 'gpt-5.5',
      outputTokens: Math.round(20 + 680 * Math.abs(Math.sin(i * 2.2) * Math.sin(i / 6))) })),
    ...(showUsage ? { turn: { id: 'active', outputTokens: 1740, measuredMs: 36000, measuredTokens: 1740, ended: false, waiting: false,
      samples: [26, 35, 39, 42, 39, 46, 42, 37, 32, 34, 43, 55, 59, 53, 51, 58, 62, 57].map((rate, i) => ({ at: now - (17 - i) * 2000, rate })) } } : {}),
    completed: { id: 'turn', outputTokens: 42, durationMs: 2000, at: now - 60000 }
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
;(window as Window & { metricsScene?: unknown }).metricsScene = (theme: 'light' | 'dark', scene: 'footer' | 'settings' | 'baseline' | 'usage') => {
  showUsage = scene === 'usage'
  const showRSS = scene !== 'baseline'
  useAppStore.setState({ sessions: showUsage ? [{ ...agent, semanticStatus: { state: 'working', source: 'native-hook', observedAt: now, nativeTurnId: 'active' } }] : [agent],
    config: { ...config, toolkit: { ...config.toolkit, performance: { ...performance,
    statusMetrics: { ...performance.statusMetrics, appMemory: showRSS, runMemory: showRSS } } } } })
  updateThemeSelection({ appAppearance: theme })
  root.render(<div style={{ height: '100vh', background: 'var(--surface-0)', display: 'flex', flexDirection: 'column' }}>
    <main className={showUsage ? 'settings-content__scroll' : undefined} data-settings-pane={showUsage ? 'agents' : undefined} style={{ flex: 1, height: 0, minHeight: 0, padding: scene === 'footer' ? 0 : 18, overflowY: 'auto' }}>{showUsage ?
      <AgentSettingsPane config={config} executorId="codex" onSave={async () => {}} /> : scene === 'settings' ?
      <BuiltinPerformanceSettings active performance={performance} onSave={async () => {}} /> : null}</main>
    <footer className="window-status-bar">
      <div className="window-status-bar__surface-switch"><span className="window-status-bar__utility-button">Work</span></div>
      <div className="window-status-bar__right"><WindowUtilityBar toolkit={<ToolkitStatusBar />} /></div>
    </footer>
  </div>)
}
