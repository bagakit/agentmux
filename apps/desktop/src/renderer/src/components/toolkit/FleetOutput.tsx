import { useId, useState } from 'react'
import { OUTPUT_BUCKET_MS, OUTPUT_WINDOW_MS, type MachineOutputSnapshot } from '@agentmux/core/output-throughput'
import type { ToolkitStatusMetric } from './ToolkitStatusMetrics'
import { PerformanceTrend, type TrendSelection } from '../performance/PerformanceTrend'

const format = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 3 })
const speed = (tokens: number, ms: number, partial: boolean) =>
  (partial ? '≥' : '') + format.format(tokens * 1000 / ms)
const rate = (tokens: number, ms: number, partial = false) => speed(tokens, ms, partial) + ' tok/s'
const bucketSeconds = OUTPUT_BUCKET_MS / 1000
const minutes = OUTPUT_WINDOW_MS / 60000
const windowLabel = minutes + ' min'
const ticks = Array.from({ length: minutes }, (_, i) => '−' + (minutes - i) + 'm')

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
  const gradient = useId()
  const share = latest * 100 / peak
  const label = share > 0 && share < 1 ? '<1%' : share > 99 && share < 100 ? '>99%' : Math.round(share) + '%'
  const arc = 'M-24 24 A34 34 0 1 1 24 24'
  return <div className="fleet-output__dial" role="img" aria-label={label + ' of ' + windowLabel + ' peak'}>
    <svg viewBox="-44 -44 88 76" aria-hidden="true" fill="none" stroke="currentColor">
      <defs>
        <linearGradient id={gradient} x1="0" y1="1" x2="1" y2="0">
          <stop stopColor="var(--blue)" /><stop offset=".55" stopColor="currentColor" /><stop offset="1" stopColor="var(--green-text)" />
        </linearGradient>
      </defs>
      <path d={arc} transform="scale(1.17)" pathLength="100" strokeWidth="4" strokeDasharray=".55 1.95" opacity=".56" />
      <path d={arc} pathLength="100" strokeWidth="5" strokeLinecap="round" opacity=".14" />
      {share > 0 && <path d={arc} pathLength="100" stroke={`url(#${gradient})`} strokeWidth="5" strokeLinecap="round" strokeDasharray={share + ' 100'} />}
      <circle transform={`rotate(${share * 2.7})`} cx="-24" cy="24" r="3" fill="var(--text)" stroke="var(--surface-2)" />
    </svg>
    <span>{label}<small>of peak</small></span>
  </div>
}

export function FleetOutput({ sample: current, metric }: { sample?: MachineOutputSnapshot | undefined; metric: ToolkitStatusMetric }) {
  // Every read anchors new buckets to its own clock. Keep one original window
  // while inspecting it, without changing the observation or the status bar.
  const [inspection, setInspection] = useState<{ point: TrendSelection; window: MachineOutputSnapshot } | null>(null)
  // A pending read temporarily hides the graph. A confirmed empty source set ends inspection.
  if (!current?.sources) {
    if (current && inspection) setInspection(null)
    return <section className="fleet-output" aria-label="Fleet throughput">
      <p className="performance-note">{metric.detail}</p>
    </section>
  }
  const pinned = inspection && inspection.point.at > current.observedAt - current.windowMs
  const sample = pinned ? inspection.window : current
  const { input, cache, decode, reports, samples, partial } = sample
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
        <div><dt>{pinned ? 'As of ' + new Date(sample.observedAt).toLocaleTimeString('en-GB') : 'Latest · ' + bucketSeconds + 's'}</dt><dd>{speed(latest, OUTPUT_BUCKET_MS, partial)} <small>tok/s</small></dd></div>
        <div><dt>Fleet · {windowLabel} avg</dt><dd>{speed(sample.outputTokens, sample.windowMs, partial)} <small>tok/s</small></dd></div>
        <div><dt>Peak · {bucketSeconds}s</dt><dd>{speed(peak, OUTPUT_BUCKET_MS, partial)} <small>tok/s</small></dd></div>
      </dl>
    </div>
    <div className="fleet-output__legend">
      <span>Output</span>{input && <span className="fleet-output__input">Input</span>}
      <span className="fleet-output__reports">Reports</span>
      <small>{input ? 'tok/s · separate scales' : 'tok/s'}</small>
    </div>
    <PerformanceTrend live={!pinned} color="var(--green)" unit="tok/s" label={input ? 'Output and input per second' : 'Output per second'}
      bins={{
        ticks: [...ticks, pinned ? 'Pinned' : 'Now'], peakIndex, durationMs: OUTPUT_BUCKET_MS,
        reference: sample.outputTokens * 1000 / sample.windowMs, ...(input && { barColor: 'var(--blue)' }),
        selected: inspection?.point ?? null,
        onSelect: point => setInspection(point ? { point, window: sample } : null)
      }}
      points={samples.map(point => ({
        id: String(point.at), at: point.at, reports: point.reports, value: point.outputTokens / bucketSeconds,
        ...(point.input && { bar: point.input.tokens / bucketSeconds }),
        detail: <><b>Output {bucketRate(point.outputTokens)}</b>{input && <> · <b>Input {point.input
          ? rate(point.input.tokens, OUTPUT_BUCKET_MS, partial || point.input.reports < point.reports) : '—'}</b></>}</>
      }))} />
    <div className="fleet-output__summary">
      <span><b>{sample.outputTokens.toLocaleString()}</b> output tokens</span>
      <span><b>{sample.activeSessions}</b> active · <b>{sample.sources}</b> {sample.sources === 1 ? 'source' : 'sources'}</span>
    </div>
    <table className="usage-rates">
      <thead><tr><th>{pinned ? 'Pinned' : 'Last'} {windowLabel}</th><th>Value</th><th>Report coverage</th></tr></thead>
      <tbody>
        <tr>
          <th scope="row">Input<small>{input ? input.tokens.toLocaleString() + ' tokens' : 'No input counts'}</small></th>
          <td>{input ? rate(input.tokens, sample.windowMs, inputPartial) : '—'}</td>
          <Coverage label="Input" count={input?.reports ?? 0} reports={reports} />
        </tr>
        <tr>
          <th scope="row">Cache hit<small>{cache?.inputTokens ? cache.readTokens.toLocaleString() + ' / ' +
            cache.inputTokens.toLocaleString() + ' input tokens' : cache ? 'No input tokens' : 'No cache counts'}</small></th>
          <td>{hit !== null && <svg className="fleet-output__cache" viewBox="0 0 20 20" aria-hidden="true">
            <circle cx="10" cy="10" r="8" opacity=".18" />
            <circle cx="10" cy="10" r="8" pathLength="100" strokeDasharray={hit + ' 100'} />
          </svg>}{hit === null ? '—' : format.format(hit) + '%'}</td>
          <Coverage label="Cache" count={cache?.reports ?? 0} reports={reports} />
        </tr>
        <tr>
          <th scope="row">Server decode<small>{decode ? format.format(decode.generationMs / 1000) + 's combined' :
            'No matching engine timing'}</small></th>
          <td>{decode ? rate(decode.intervals, decode.generationMs) : '—'}</td>
          <Coverage label="Server decode" count={decode?.reports ?? 0} reports={reports} />
        </tr>
      </tbody>
    </table>
    {!decode && <p className="performance-note">Decode needs a single engine call and a matching clock from a timing-enabled backend.</p>}
    <p className="performance-note">{sample.providers.join(' · ')} · {bucketSeconds}s buckets · Input and output include idle time.</p>
    {partial && <p className="performance-note">Partial coverage. Only confirmed usage is counted.</p>}
  </section>
}

function Coverage({ label, count, reports }: { label: string; count: number; reports: number }) {
  const text = count.toLocaleString() + ' / ' + reports.toLocaleString() + (reports === 1 ? ' report' : ' reports')
  return <td className="fleet-output__coverage">
    {reports > 0 && <meter min={0} value={count} max={reports} aria-label={label + ' report coverage'} aria-valuetext={text} />}
    {reports ? text : 'No reports'}
  </td>
}
