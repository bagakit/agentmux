import { useId, useMemo, useState } from 'react'
import type { RecoveryActivitySnapshot } from '@agentmux/core/agent-session-recovery'
import { clockTime, dependencyWaits, elapsed, groupLabel, queueSteps, type ActivityFilter } from './recovery-activity-view'

const compactWait = (ms: number) => ms < 1000 ? `${ms}ms` : ms < 60_000 ? `${Math.round(ms / 1000)}s` : `${Math.round(ms / 60_000)}m`

export const RECOVERY_TIME_COLUMNS = 12

export function RecoveryActivityCharts({ snapshot, filter, onFilter }: {
  snapshot: RecoveryActivitySnapshot
  filter: ActivityFilter | null
  onFilter(filter: ActivityFilter | null): void
}) {
  const gradient = useId()
  const [groupPage, setGroupPage] = useState(0)
  const columns = RECOVERY_TIME_COLUMNS
  const from = snapshot.coveredFrom
  const span = Math.max(1, snapshot.observedAt - from)
  const at = (index: number) => from + span * index / columns
  const range = (index: number) => `${clockTime(at(index))}–${clockTime(at(index + 1))}`
  const series = useMemo(() => [
    { name: 'Queued for checks', css: 'observation', points: queueSteps(snapshot, 'observation', 'waiting') },
    { name: 'Checks in flight', css: 'checking', points: queueSteps(snapshot, 'observation', 'inFlight') },
    { name: 'Waiting for a Start slot', css: 'start-wait', points: queueSteps(snapshot, 'start', 'waiting') },
    { name: 'Start slots held', css: 'start', points: queueSteps(snapshot, 'start', 'inFlight') }
  ], [snapshot])
  const heat = useMemo(() => dependencyWaits(snapshot, columns), [snapshot, columns])
  const visiblePage = Math.min(groupPage, Math.max(0, Math.ceil(heat.rows.length / 8) - 1))
  const selectedSlice = (index: number) => Boolean(filter && filter.from < at(index + 1) && filter.to > at(index))
  const toggle = (index: number, group?: string) => onFilter(selectedSlice(index) && filter?.group === group ? null
    : { from: at(index), to: at(index + 1) + (index === columns - 1 ? 1 : 0), ...(group ? { group } : {}) })
  const hasQueueHistory = snapshot.events.some(event => event.kind === 'queue')
  const budget = Math.max(snapshot.queues.observation.capacity, snapshot.queues.start.capacity)
  const max = Math.max(1, budget, ...series.flatMap(line => line.points.map(point => point[1])))
  const x = (time: number) => 36 + Math.max(0, Math.min(1, (time - from) / span)) * 624
  const y = (count: number) => 126 - count / max * 104
  const ticks = [...new Set([max, Math.round(max / 2), 0])]
  const steps = (points: typeof series[number]['points']) => points.map(([time, count], i) =>
    i === 0 ? `M ${x(time)} ${y(count)}` : `H ${x(time)} V ${y(count)}`).join(' ')
  const sharedBudget = snapshot.queues.observation.capacity === snapshot.queues.start.capacity
  return <div className="recovery-activity-charts">
    <section className="recovery-chart" aria-labelledby={`${gradient}-queue`}>
      <header><h3 id={`${gradient}-queue`}>Queue &amp; Start slots</h3><span>Queue entries / slots</span></header>
      <div className="recovery-chart-legend">{series.map(line => <span key={line.css} className={`recovery-series--${line.css}`}><i />{line.name}</span>)}<span className="recovery-series--budget"><i />Slot limits</span></div>
      {hasQueueHistory ? <>
        <svg viewBox="0 0 676 145" role="img" aria-label="Recovery queue time series and observed slot budgets">
          <defs><linearGradient id={gradient} x2="0" y2="1" gradientUnits="objectBoundingBox">
            <stop offset="0" stopColor="var(--recovery-observe)" stopOpacity=".29" />
            <stop offset="1" stopColor="var(--recovery-observe)" stopOpacity="0" />
          </linearGradient></defs>
          {filter ? <rect x={x(filter.from)} y="10" width={Math.max(0, x(filter.to) - x(filter.from))} height="117" className="recovery-chart-selection" /> : null}
          {ticks.map(tick => <g key={tick}>
            <line x1="36" x2="660" y1={y(tick)} y2={y(tick)} className="recovery-chart-rule" />
            <text x="28" y={y(tick) + 4} textAnchor="end">{tick}</text>
          </g>)}
          {[...new Set([snapshot.queues.observation.capacity, snapshot.queues.start.capacity])].map(capacity =>
            <line key={capacity} x1="36" x2="660" y1={y(capacity)} y2={y(capacity)} className="recovery-chart-budget">
              <title>{sharedBudget ? 'Both budgets' : capacity === snapshot.queues.start.capacity ? 'Start-slot budget' : 'Check budget'} · {capacity}</title>
            </line>)}
          {series.map(line => line.points.length > 1 ? <g className={`recovery-series--${line.css}`} key={line.css}>
            {line.css === 'observation' ? <path d={`${steps(line.points)} V ${y(0)} H ${x(line.points[0]![0])} Z`} fill={`url(#${gradient})`} /> : null}
            <path d={steps(line.points)} className="recovery-chart-line" />
          </g> : null)}
        </svg>
        <div className="recovery-chart-axis" aria-label="Choose a time slice">{Array.from({ length: columns }, (_, index) =>
          <button type="button" key={index} aria-label={`Time slice ${range(index)}`} title={range(index)}
            aria-pressed={selectedSlice(index) && !filter?.group}
            onClick={() => toggle(index)}><span className="recovery-chart-tick">{(index === 0 || index === 4 || index === 8 || index === columns - 1) && clockTime(at(index === columns - 1 ? columns : index))}</span></button>)}</div>
      </> : <p className="recovery-chart-empty">No queue transitions were observed in this window.</p>}
    </section>
    <section className="recovery-chart" aria-labelledby={`${gradient}-heat`}>
      <header><h3 id={`${gradient}-heat`}>Dependency wait</h3><span>Longest observed wait per slice</span></header>
      {heat.rows.length ? <div className="recovery-heatmap" role="group" aria-label="Recovery dependency wait heatmap">
        <div className="recovery-heatmap-row recovery-heatmap-times" aria-hidden="true">
          {[0, 4, 8, columns].map(index => <span key={index} style={{ gridColumn: 2 + Math.min(index, columns - 1) }}>{clockTime(at(index))}</span>)}
        </div>
        {heat.rows.slice(visiblePage * 8, visiblePage * 8 + 8).map(row => <div className="recovery-heatmap-row" key={row.key}>
          <div className="recovery-heatmap-label" title={row.key}>{groupLabel(row.key)}</div>
          {row.cells.map((cell, index) => {
            if (!cell.samples) return <span className="recovery-heatmap-empty" aria-label="No observed wait" key={index}>·</span>
            const selected = selectedSlice(index) && filter?.group === row.key
            return <button type="button" key={index} aria-pressed={selected}
              style={{ '--recovery-heat': `${Math.round(18 + 70 * cell.waitedMs / Math.max(1, heat.maxWait))}%` } as React.CSSProperties}
              title={`${range(index)} · ${elapsed(cell.waitedMs)} · ${cell.samples} checks`}
              aria-label={`${groupLabel(row.key)}, ${range(index)}, longest wait ${elapsed(cell.waitedMs)}, ${cell.samples} checks`}
              onClick={() => toggle(index, row.key)}>{compactWait(cell.waitedMs)}</button>
          })}
        </div>)}
        {heat.rows.length > 8 ? <div className="recovery-heatmap-pages">
          <button type="button" className="recovery-secondary" disabled={visiblePage === 0} onClick={() => setGroupPage(visiblePage - 1)}>Previous groups</button>
          <span>{visiblePage * 8 + 1}–{Math.min(heat.rows.length, visiblePage * 8 + 8)} of {heat.rows.length}</span>
          <button type="button" className="recovery-secondary" disabled={(visiblePage + 1) * 8 >= heat.rows.length} onClick={() => setGroupPage(visiblePage + 1)}>Next groups</button>
        </div> : null}
        <div className="recovery-heatmap-scale"><span>Shorter</span><i /><span>{elapsed(heat.maxWait)}</span></div>
      </div> : <p className="recovery-chart-empty">Wait lengths appear after a queued check or Start slot is acquired.</p>}
    </section>
  </div>
}
