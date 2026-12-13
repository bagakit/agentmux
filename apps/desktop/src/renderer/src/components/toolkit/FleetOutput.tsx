import { OUTPUT_BUCKET_MS, OUTPUT_WINDOW_MS, type MachineOutputSnapshot } from '@agentmux/core/output-throughput'
import type { ToolkitStatusMetric } from './ToolkitStatusMetrics'
import { PerformanceTrend } from '../performance/PerformanceTrend'

const format = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 3 })
const windowLabel = OUTPUT_WINDOW_MS / 60000 + ' min'

export function fleetMetric(scope: string, sample?: MachineOutputSnapshot, error?: string): ToolkitStatusMetric {
  return {
    id: 'throughput', label: 'Fleet · ' + scope, shortLabel: 'Fleet',
    value: sample?.sources ? (sample.partial ? '≥' : '') + format.format(sample.outputTokens * 1000 / sample.windowMs) + ' tok/s' : null,
    detail: error ?? (!sample ? 'Reading output…' : !sample.sources ? 'No attributable output reports in this window.' :
      [windowLabel, sample.activeSessions + ' active', sample.partial && 'Partial coverage'].filter(Boolean).join(' · '))
  }
}

export function FleetOutput({ sample, metric }: { sample?: MachineOutputSnapshot | undefined; metric: ToolkitStatusMetric }) {
  return <section className="usage-speed" aria-label="Fleet throughput">
    <div className="usage-speed__head"><span>Fleet · last {windowLabel}</span><strong>{metric.value ?? '—'}</strong></div>
    {sample?.sources ? <>
      <PerformanceTrend live color="var(--green)" unit="tok/s" label="Output per second"
        points={sample.samples.map(point => ({ id: String(point.at), at: point.at,
          value: point.outputTokens * 1000 / OUTPUT_BUCKET_MS }))} />
      <dl><div><dt>Output</dt><dd>{sample.outputTokens.toLocaleString()}</dd></div>
        <div><dt>Active</dt><dd>{sample.activeSessions}</dd></div>
        <div><dt>Sources</dt><dd>{sample.sources}</dd></div></dl>
      <p className="performance-note">{sample.providers.join(' · ')} · {OUTPUT_BUCKET_MS / 1000}s buckets · Includes idle time</p>
    </> : <p className="performance-note">{metric.detail}</p>}
    {sample?.partial && <p className="performance-note">Partial coverage. Only confirmed output is counted.</p>}
  </section>
}
