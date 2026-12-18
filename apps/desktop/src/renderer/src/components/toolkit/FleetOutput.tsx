import { OUTPUT_BUCKET_MS, OUTPUT_WINDOW_MS, type MachineOutputSnapshot } from '@agentmux/core/output-throughput'
import type { ToolkitStatusMetric } from './ToolkitStatusMetrics'
import { PerformanceTrend } from '../performance/PerformanceTrend'

const format = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 3 })
const rate = (tokens: number, ms: number, partial = false) =>
  (partial ? '≥' : '') + format.format(tokens * 1000 / ms) + ' tok/s'
const windowLabel = OUTPUT_WINDOW_MS / 60000 + ' min'

export function fleetMetric(scope: string, sample?: MachineOutputSnapshot, error?: string): ToolkitStatusMetric {
  return {
    id: 'throughput', label: 'Fleet · ' + scope, shortLabel: 'Fleet',
    value: sample?.sources ? rate(sample.outputTokens, sample.windowMs, sample.partial) : null,
    detail: error ?? (!sample ? 'Reading output…' : !sample.sources ? 'No attributable output reports in this window.' :
      [windowLabel, sample.activeSessions + ' active', sample.partial && 'Partial coverage'].filter(Boolean).join(' · '))
  }
}

export function FleetOutput({ sample, metric }: { sample?: MachineOutputSnapshot | undefined; metric: ToolkitStatusMetric }) {
  const { input, cache, decode, reports = 0 } = sample ?? {}
  const coverage = (n: number) => n.toLocaleString() + ' / ' + reports.toLocaleString() + (reports === 1 ? ' report' : ' reports')
  const hit = cache?.inputTokens ? format.format(cache.readTokens * 100 / cache.inputTokens) + '%' : '—'
  return <section className="usage-speed" aria-label="Fleet throughput">
    <div className="usage-speed__head"><span>Output · last {windowLabel}</span><strong>{metric.value ?? '—'}</strong></div>
    {sample?.sources ? <>
      <PerformanceTrend live color="var(--green)" unit="tok/s" label="Output per second"
        points={sample.samples.map(point => ({ id: String(point.at), at: point.at,
          value: point.outputTokens * 1000 / OUTPUT_BUCKET_MS }))} />
      <p className="performance-note">{sample.outputTokens.toLocaleString()} output tokens · {sample.activeSessions} active · {sample.sources} {sample.sources === 1 ? 'source' : 'sources'}</p>
      <dl className="usage-rates">
        <div><dt>Input</dt>
          <dd>{input ? rate(input.tokens, sample.windowMs, sample.partial || input.reports < reports) : '—'}</dd>
          <dd>{input ? input.tokens.toLocaleString() + ' tokens' : 'No input counts'} · {coverage(input?.reports ?? 0)}</dd></div>
        <div><dt>Cache hit</dt>
          <dd>{hit}</dd>
          <dd>{cache?.inputTokens ? cache.readTokens.toLocaleString() + ' / ' + cache.inputTokens.toLocaleString() + ' input tokens' :
            cache ? 'No input tokens' : 'No cache counts'} · {coverage(cache?.reports ?? 0)}</dd></div>
        <div><dt>Server decode</dt>
          <dd>{decode ? rate(decode.intervals, decode.generationMs) : '—'}</dd>
          <dd>{decode ? coverage(decode.reports) + ' · ' + format.format(decode.generationMs / 1000) + 's combined' : 'No matching engine timing · ' + coverage(0)}</dd></div>
      </dl>
      <p className="performance-note">{sample.providers.join(' · ')} · {OUTPUT_BUCKET_MS / 1000}s buckets · Input and output include idle time.</p>
    </> : <p className="performance-note">{metric.detail}</p>}
    {sample?.partial && <p className="performance-note">Partial coverage. Only confirmed usage is counted.</p>}
  </section>
}
