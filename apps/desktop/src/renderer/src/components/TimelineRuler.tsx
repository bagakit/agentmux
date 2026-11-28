import { memo, type ReactNode, type Ref } from 'react'
import { timePosition, type TimeWindow } from '../lib/timeline-scale'

const tiers = ['major', 'short', 'shorter', 'fine'] as const
export type TimelineTick = { instant: number; tier: typeof tiers[number]; edge?: 'start' | 'end' }

/** The caller supplies time labels and marks. The ruler only places them. */
export function TimelineRuler<Tick extends TimelineTick>({ window, ticks, label, describe, className, tickClassName, title, scaleRef, children }: {
  window: TimeWindow
  ticks: readonly Tick[]
  label: (tick: Tick) => ReactNode
  describe: (tick: Tick) => string
  className: string
  tickClassName: string
  title?: string | undefined
  scaleRef?: Ref<HTMLDivElement>
  children?: ReactNode
}) {
  return <div className={className} title={title} ref={scaleRef}>
    {ticks.map(tick => {
      const content = label(tick)
      return <span key={tick.instant} className={tickClassName} data-tier={tick.tier} data-tick-at={tick.instant}
        data-tick-edge={tick.edge} title={describe(tick)} style={{ left: `${timePosition(tick.instant, window)}%` }}>
        {content == null ? null : <time dateTime={new Date(tick.instant).toISOString()}>{content}</time>}
      </span>
    })}
    {children}
  </div>
}

/** One path per tier covers the whole plot, regardless of row count. */
export const TimelineGrid = memo(function TimelineGrid({ window, ticks, className }: {
  window: TimeWindow
  ticks: readonly TimelineTick[]
  className: string
}) {
  const paths = new Map<TimelineTick['tier'], string>()
  for (const tick of ticks) {
    if (!tick.edge) paths.set(tick.tier, (paths.get(tick.tier) ?? '') + `M${timePosition(tick.instant, window)} 0V1`)
  }
  return <svg className={className} viewBox="0 0 100 1" preserveAspectRatio="none" aria-hidden="true">
    {tiers.map(tier => paths.has(tier) ? <path key={tier} data-tier={tier} d={paths.get(tier)} vectorEffect="non-scaling-stroke" /> : null)}
  </svg>
})
