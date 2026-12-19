import { PerformanceTrend } from './PerformanceTrend'

export function PerformanceMetric({ label, value, hint, leader, points, color, sourceKey, unit = '%', compact = false, live = false, emptyLabel }: {
  label: string; value: string; hint: string; points?: { id: string; at: number; value: number | null }[]
  leader?: { name: string; value: string } | undefined
  color: string; sourceKey?: string; unit?: '%' | 'KiB'; compact?: boolean; live?: boolean; emptyLabel?: string
}) {
  return <section className={compact ? 'performance-metric performance-live-metric' : 'performance-metric'} data-live={live || undefined}>
    <span className="performance-metric__label">{label}</span>
    <strong className="performance-metric__value">{value}</strong>
    <small>{hint}
      {leader && <span className="performance-metric__leader"><span>Top · {leader.name}</span> <b>{leader.value}</b></span>}
    </small>
    {points ? <PerformanceTrend key={sourceKey} points={points} color={color} label={label} unit={unit} compact={compact} live={live} emptyLabel={emptyLabel} /> : null}
  </section>
}
