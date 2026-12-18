import { OUTPUT_BUCKET_MS, OUTPUT_WINDOW_MS, type MachineOutputSnapshot } from '@agentmux/core/output-throughput'
import type { ToolkitStatusMetric } from './ToolkitStatusMetrics'
import { PerformanceTrend } from '../performance/PerformanceTrend'

const format = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 3 })
const speed = (tokens: number, ms: number, partial: boolean) =>
  (partial ? '≥' : '') + format.format(tokens * 1000 / ms)
const rate = (tokens: number, ms: number, partial = false) => speed(tokens, ms, partial) + ' tok/s'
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

function PeakDial({ latest, peak }: { latest: number; peak: number }) {
  const share = latest * 100 / peak
  const label = share > 0 && share < 1 ? '<1%' : share > 99 && share < 100 ? '>99%' : Math.round(share) + '%'
  const arc = 'M-24 24 A34 34 0 1 1 24 24'
  return <div className="fleet-output__dial" role="img" aria-label={label + ' of ' + windowLabel + ' peak'}>
    <svg viewBox="-41 -41 82 72" aria-hidden="true" fill="none" stroke="currentColor">
      <path d={arc} pathLength="100" strokeWidth="8" strokeDasharray=".65 1.85" opacity=".42" />
      <path d={arc} pathLength="100" strokeWidth="4" opacity=".14" />
      {share > 0 && <path d={arc} pathLength="100" strokeWidth="4" strokeLinecap="round" strokeDasharray={share + ' 100'} />}
    </svg>
    <span>{label}<small>of peak</small></span>
  </div>
}

export function FleetOutput({ sample, metric }: { sample?: MachineOutputSnapshot | undefined; metric: ToolkitStatusMetric }) {
  if (!sample?.sources) return <section className="fleet-output" aria-label="Fleet throughput">
    <p className="performance-note">{metric.detail}</p>
  </section>
  const { input, cache, decode, reports, samples, partial } = sample
  const coverage = (n: number) => <span className="fleet-output__coverage">
    {n.toLocaleString()} / {reports.toLocaleString()} {reports === 1 ? 'report' : 'reports'}
  </span>
  const hit = cache?.inputTokens ? cache.readTokens * 100 / cache.inputTokens : null
  const inputPartial = partial || (input?.reports ?? 0) < reports
  const bucketRate = (tokens: number) => rate(tokens, OUTPUT_BUCKET_MS, partial)
  const outputs = samples.map(point => point.outputTokens)
  const latest = outputs.at(-1)!
  const peak = Math.max(...outputs)
  const peakIndex = peak > 0 ? outputs.lastIndexOf(peak) : -1
  return <section className="fleet-output" aria-label="Fleet throughput">
    <div className="fleet-output__headline">
      {!partial && peak > 0 && <PeakDial latest={latest} peak={peak} />}
      <dl className="fleet-output__rates" aria-label="Output speed">
        <div><dt>Latest · {bucketSeconds}s</dt><dd>{speed(latest, OUTPUT_BUCKET_MS, partial)} <small>tok/s</small></dd></div>
        <div><dt>Avg · {windowLabel}</dt><dd>{speed(sample.outputTokens, sample.windowMs, partial)} <small>tok/s</small></dd></div>
        <div><dt>Peak · {bucketSeconds}s</dt><dd>{speed(peak, OUTPUT_BUCKET_MS, partial)} <small>tok/s</small></dd></div>
      </dl>
    </div>
    <div className="fleet-output__legend">
      <span>Output</span>{input && <span>Input</span>}
      <small>{input ? 'tok/s · separate scales' : 'tok/s'}</small>
    </div>
    <PerformanceTrend live color="var(--green)" unit="tok/s" label={input ? 'Output and input per second' : 'Output per second'}
      bins={{ ticks, peakIndex, reference: sample.outputTokens * 1000 / sample.windowMs, ...(input && { barColor: 'var(--blue)' }) }}
      points={samples.map(point => ({
        id: String(point.at), at: point.at, value: point.outputTokens / bucketSeconds,
        ...(point.input && { bar: point.input.tokens / bucketSeconds }),
        detail: 'Output ' + bucketRate(point.outputTokens) + (input ? ' · Input ' +
          (point.input ? rate(point.input.tokens, OUTPUT_BUCKET_MS, partial || point.input.reports < point.reports) : '—') : '')
      }))} />
    <div className="fleet-output__summary">
      <span><b>{sample.outputTokens.toLocaleString()}</b> output tokens</span>
      <span><b>{sample.activeSessions}</b> active · <b>{sample.sources}</b> {sample.sources === 1 ? 'source' : 'sources'}</span>
    </div>
    <dl className="usage-rates">
      <div><dt>Input</dt>
        <dd>{input ? rate(input.tokens, sample.windowMs, inputPartial) : '—'}</dd>
        <dd>{input ? input.tokens.toLocaleString() + ' tokens' : 'No input counts'}{coverage(input?.reports ?? 0)}</dd></div>
      <div><dt>Cache hit</dt>
        <dd>{hit !== null && <span className="fleet-output__cache" aria-hidden="true"><span style={{ width: hit + '%' }} /></span>}
          {hit === null ? '—' : format.format(hit) + '%'}</dd>
        <dd>{cache?.inputTokens ? cache.readTokens.toLocaleString() + ' / ' + cache.inputTokens.toLocaleString() + ' input tokens' :
          cache ? 'No input tokens' : 'No cache counts'}{coverage(cache?.reports ?? 0)}</dd></div>
      <div><dt>Server decode</dt>
        <dd>{decode ? rate(decode.intervals, decode.generationMs) : '—'}</dd>
        <dd>{decode ? format.format(decode.generationMs / 1000) + 's combined' : 'No matching engine timing'}
          {coverage(decode?.reports ?? 0)}
          {!decode && <span className="fleet-output__hint">Requires a backend started with timing and a single engine call per response. Existing runs keep their launch settings.</span>}</dd></div>
    </dl>
    <p className="performance-note">{sample.providers.join(' · ')} · {bucketSeconds}s buckets · Input and output include idle time.</p>
    {partial && <p className="performance-note">Partial coverage. Only confirmed usage is counted.</p>}
  </section>
}
