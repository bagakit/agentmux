import type { MetricsObservation } from '@agentmux/core/control'
import { PerformanceTrend, useTrendCursor } from './PerformanceTrend'

type Reading = { label: string; value: string; hint: string }
type LoadReading = Reading & { leader?: { name: string; value: string } | undefined; live: boolean }
type Sample = { at: number; cpu: number | null; rss: number | null }

export function PerformanceMetric({ label, value, hint }: Reading) {
  return <section className="performance-metric">
    <span className="performance-metric__label">{label}</span>
    <strong className="performance-metric__value">{value}</strong>
    <small>{hint}</small>
  </section>
}

export function RunCoverage({ totals, current }: { totals: MetricsObservation['runTotals'] | undefined; current: boolean }) {
  const coverage = totals?.coverage
  if (!coverage) return <small>Coverage unavailable</small>
  if (!coverage.trackedRuns) return <small>No tracked Runs</small>
  const label = `${coverage.observedRoots} / ${coverage.trackedRuns} roots observed`
  return <small data-partial={coverage.missingRoots > 0}>
    {current && <meter aria-label="Observed Run roots" aria-valuetext={label}
      min={0} max={coverage.trackedRuns} value={coverage.observedRoots} />}
    {label}
  </small>
}

/** Both plots index the same source observations. A gap stays in both point arrays. */
export function PerformanceLoad({ samples, cpu, memory, compact = false }: {
  samples: Sample[]; cpu: LoadReading; memory: LoadReading; compact?: boolean
}) {
  const cursor = useTrendCursor()
  const points = samples.map(sample => ({ id: JSON.stringify([sample.at, sample.cpu, sample.rss]), at: sample.at }))
  function plot(metric: LoadReading, field: 'cpu' | 'rss') {
    const { label, value, hint, leader, live } = metric
    const processor = field === 'cpu'
    return <section className="performance-live-metric" data-live={live || undefined}>
      <PerformanceMetric label={label} value={value} hint={hint} />
      {leader && <span className="performance-metric__leader"><span>Top · {leader.name}</span> <b>{leader.value}</b></span>}
      <PerformanceTrend points={points.map((point, index) => ({ ...point, value: samples[index]![field] }))}
        label={label} color={processor ? 'var(--green)' : 'var(--blue)'} unit={processor ? '%' : 'KiB'}
        linked={cursor} compact={compact} live={live} emptyLabel={live ? 'Collecting history' : 'History unavailable'} />
    </section>
  }
  return <div className="performance-metrics performance-live-metrics">{plot(cpu, 'cpu')}{plot(memory, 'rss')}</div>
}
