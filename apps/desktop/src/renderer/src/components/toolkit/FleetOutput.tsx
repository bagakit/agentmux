import { OUTPUT_BUCKET_MS, OUTPUT_WINDOW_MS, type MachineOutputSnapshot } from '@agentmux/core/output-throughput'
import type { ToolkitStatusMetric } from './ToolkitStatusMetrics'
import { PerformanceTrend } from '../performance/PerformanceTrend'

const format = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 3 })
const rate = (tokens: number, ms: number, partial = false) =>
  (partial ? '≥' : '') + format.format(tokens * 1000 / ms) + ' tok/s'
const bucketSeconds = OUTPUT_BUCKET_MS / 1000
const minutes = OUTPUT_WINDOW_MS / 60000
const windowLabel = minutes + ' min'
const ticks = Array.from({ length: minutes + 1 }, (_, i) => i === minutes ? 'Now' : '−' + (minutes - i) + 'm')

export function fleetMetric(scope: string, sample?: MachineOutputSnapshot, error?: string): ToolkitStatusMetric {
  return {
    id: 'throughput', label: 'Fleet · ' + scope, shortLabel: 'Fleet',
    value: sample?.sources ? rate(sample.outputTokens, sample.windowMs, sample.partial) : null,
    detail: error ?? (!sample ? 'Reading output…' : !sample.sources ?
      (sample.partial ? 'Partial coverage. ' : '') + 'No attributable output reports in this window.' :
      [windowLabel, sample.activeSessions + ' active', sample.partial && 'Partial coverage'].filter(Boolean).join(' · '))
  }
}

export function FleetOutput({ sample, metric }: { sample?: MachineOutputSnapshot | undefined; metric: ToolkitStatusMetric }) {
  if (!sample?.sources) return <section className="fleet-output" aria-label="Fleet throughput">
    <p className="performance-note">{metric.detail}</p>
  </section>
  const { input, cache, decode, reports, samples, partial } = sample
  const coverage = (n: number) => n.toLocaleString() + ' / ' + reports.toLocaleString() + (reports === 1 ? ' report' : ' reports')
  const hit = cache?.inputTokens ? cache.readTokens * 100 / cache.inputTokens : null
  const inputPartial = partial || (input?.reports ?? 0) < reports
  const bucketRate = (tokens: number) => rate(tokens, OUTPUT_BUCKET_MS, partial)
  const peak = Math.max(...samples.map(point => point.outputTokens))
  return <section className="fleet-output" aria-label="Fleet throughput">
    <dl className="fleet-output__rates" aria-label="Output speed">
      <div><dt>Latest · {bucketSeconds}s</dt><dd>{bucketRate(samples.at(-1)!.outputTokens)}</dd></div>
      <div><dt>Average · {windowLabel}</dt><dd>{metric.value ?? '—'}</dd></div>
      <div><dt>Peak · {bucketSeconds}s</dt><dd>{bucketRate(peak)}</dd></div>
    </dl>
    <div className="fleet-output__legend">
      <span>Output</span><span>Average</span>{input && <span>Input</span>}
      <small>{input ? 'tok/s · separate scales' : 'tok/s'}</small>
    </div>
    <PerformanceTrend live color="var(--green)" unit="tok/s" label={input ? 'Output and input per second' : 'Output per second'}
      ticks={ticks} reference={sample.outputTokens * 1000 / sample.windowMs} {...(input && { barColor: 'var(--blue)' })}
      points={samples.map(point => ({
        id: String(point.at), at: point.at, value: point.outputTokens / bucketSeconds,
        ...(point.input && { bar: point.input.tokens / bucketSeconds }),
        detail: 'Output ' + bucketRate(point.outputTokens) + (input ? ' · Input ' +
          (point.input ? rate(point.input.tokens, OUTPUT_BUCKET_MS, partial || point.input.reports < point.reports) : '—') : '')
      }))} />
    <p className="performance-note">{sample.outputTokens.toLocaleString()} output tokens · {sample.activeSessions} active · {sample.sources} {sample.sources === 1 ? 'source' : 'sources'}</p>
    <dl className="usage-rates">
      <div><dt>Input</dt>
        <dd>{input ? rate(input.tokens, sample.windowMs, inputPartial) : '—'}</dd>
        <dd>{input ? input.tokens.toLocaleString() + ' tokens' : 'No input counts'} · {coverage(input?.reports ?? 0)}</dd></div>
      <div><dt>Cache hit</dt>
        <dd>{hit === null ? '—' : format.format(hit) + '%'}</dd>
        <dd>{cache?.inputTokens ? cache.readTokens.toLocaleString() + ' / ' + cache.inputTokens.toLocaleString() + ' input tokens' :
          cache ? 'No input tokens' : 'No cache counts'} · {coverage(cache?.reports ?? 0)}
          {hit !== null && <span className="fleet-output__cache" aria-hidden="true"><span style={{ width: hit + '%' }} /></span>}</dd></div>
      <div><dt>Server decode</dt>
        <dd>{decode ? rate(decode.intervals, decode.generationMs) : '—'}</dd>
        <dd>{decode ? coverage(decode.reports) + ' · ' + format.format(decode.generationMs / 1000) + 's combined' :
          <>No matching engine timing · {coverage(0)}
            <span className="fleet-output__hint">Requires a backend started with timing and a single engine call per response. Existing runs keep their launch settings.</span></>}</dd></div>
    </dl>
    <p className="performance-note">{sample.providers.join(' · ')} · {bucketSeconds}s buckets · Input and output include idle time.</p>
    {partial && <p className="performance-note">Partial coverage. Only confirmed usage is counted.</p>}
  </section>
}
