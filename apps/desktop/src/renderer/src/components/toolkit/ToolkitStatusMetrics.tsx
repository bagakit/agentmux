export type ToolkitStatusMetric = {
  id: string
  label: string
  shortLabel?: string | undefined
  value: string | null
  detail?: string | undefined
  stale?: boolean | undefined
}

export function describeToolkitStatusMetrics(metrics: readonly ToolkitStatusMetric[]) {
  return metrics.map(metric => `${metric.label}: ${metric.value ?? 'Unavailable'}${metric.stale ? ' (previous)' : ''}${metric.detail ? ` · ${metric.detail}` : ''}`).join('\n')
}

export function ToolkitStatusMetrics({ metrics }: { metrics: readonly ToolkitStatusMetric[] }) {
  if (!metrics.length) return null
  return <span className="toolkit-status-metrics" aria-hidden="true">
    {metrics.map(metric => <span className="toolkit-status-metric" key={metric.id} data-metric={metric.id} data-stale={metric.stale || undefined}>
      {metric.shortLabel ? <span className="toolkit-status-metric__label">{metric.shortLabel}</span> : null}
      <span className="toolkit-status-metric__value">{metric.value ?? '—'}</span>
    </span>)}
  </span>
}

export function ToolkitStatusMetricDetails({ metrics }: { metrics: readonly ToolkitStatusMetric[] }) {
  if (!metrics.length) return null
  return <dl className="performance-facts toolkit-status-metric-details" aria-label="Status bar metrics">
    {metrics.map(metric => <div key={metric.id}><dt>{metric.label}</dt><dd>{metric.value ?? 'Unavailable'}{metric.stale ? ' · Previous reading' : ''}{metric.detail ? <small>{metric.detail}</small> : null}</dd></div>)}
  </dl>
}
