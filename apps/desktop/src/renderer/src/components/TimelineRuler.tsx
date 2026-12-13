import { memo, useEffect, useRef, type ReactNode, type Ref, type RefObject } from 'react'
import { timeAtPosition, timePosition, type TimeWindow } from '../lib/timeline-scale'

const tiers = ['major', 'short', 'shorter', 'fine'] as const
export type TimelineTick = { instant: number; tier: typeof tiers[number]; edge?: 'start' | 'end' }

/** The caller supplies time labels and marks. The ruler only places them. */
export function TimelineRuler<Tick extends TimelineTick>({ window, ticks, label, describe, className, tickClassName, title, scaleRef, viewport, readTime, children }: {
  window: TimeWindow
  ticks: readonly Tick[]
  label: (tick: Tick) => ReactNode
  describe: (tick: Tick) => string
  className: string
  tickClassName: string
  title?: string | undefined
  scaleRef?: Ref<HTMLDivElement>
  viewport: RefObject<HTMLDivElement | null>
  readTime: (at: number) => string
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
    <TimelineGuide viewport={viewport} {...window} readTime={readTime} />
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

/** A single transient guide for the viewport. Moving it never renders a track. */
function TimelineGuide({ viewport, start, end, anchor, compression, readTime }: TimeWindow & {
  viewport: RefObject<HTMLDivElement | null>
  readTime: (at: number) => string
}) {
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const view = viewport.current, guide = ref.current, ruler = guide?.parentElement
    if (!view || !guide || !ruler || end <= start) return
    const window = { start, end, ...(anchor !== undefined && { anchor }), ...(compression !== undefined && { compression }) }
    const host = view.ownerDocument.defaultView!
    let frame = 0
    let labels: { node: HTMLElement; box: DOMRect }[] | undefined
    let width = 0
    const hide = () => {
      for (const label of labels ?? []) label.node.style.removeProperty('opacity')
      labels = undefined
      host.cancelAnimationFrame(frame)
      guide.hidden = true
    }
    const inspect = (event: PointerEvent | FocusEvent) => {
      const target = event.target as HTMLElement
      const x = 'clientX' in event ? event.clientX : undefined
      const at = target.closest<HTMLElement>('[data-timeline-at]')?.dataset.timelineAt
        ?? (x === undefined ? target.dataset.timelineStart : undefined)
      if (at === undefined && x === undefined) return hide()
      host.cancelAnimationFrame(frame)
      frame = host.requestAnimationFrame(() => {
        const scale = ruler.getBoundingClientRect(), bounds = view.getBoundingClientRect()
        const left = Math.max(scale.left, ruler.previousElementSibling?.getBoundingClientRect().right ?? bounds.left)
        const right = Math.min(scale.right, bounds.right)
        const fraction = at === undefined ? (x! - scale.left) / scale.width : timePosition(Number(at), window) / 100
        const point = scale.left + fraction * scale.width
        if (!scale.width || point < left || point > right) return hide()
        // Measure the bounded ruler labels once per inspection, never the
        // tracks. Leave the ruler's own visibility and tick lines untouched.
        if (!labels || width !== scale.width) {
          width = scale.width
          labels = Array.from(ruler.querySelectorAll<HTMLElement>('[data-tick-at] time'),
            node => ({ node, box: node.getBoundingClientRect() }))
        }
        const instant = at === undefined ? Math.round(timeAtPosition(fraction * 100, window)) : Number(at)
        const clock = readTime(instant)
        const badgeWidth = Math.min(clock.length > 12 ? 148 : 80, right - left)
        const badgeLeft = Math.max(left, Math.min(right - badgeWidth, point - badgeWidth / 2))
        for (const { node, box } of labels) {
          const overlaps = box.right > badgeLeft - 3 && box.left < badgeLeft + badgeWidth + 3
          node.style.opacity = overlaps ? '0' : ''
        }
        guide.style.left = `${fraction * 100}%`
        guide.style.height = `${view.clientHeight}px`
        guide.style.setProperty('--guide-left', `${badgeLeft - point}px`)
        guide.style.setProperty('--guide-width', `${badgeWidth}px`)
        guide.dataset.clock = clock
        guide.hidden = false
      })
    }
    view.addEventListener('pointermove', inspect)
    view.addEventListener('focusin', inspect)
    view.addEventListener('focusout', hide)
    view.addEventListener('pointerleave', hide)
    view.addEventListener('scroll', hide)
    return () => {
      hide()
      view.removeEventListener('pointermove', inspect)
      view.removeEventListener('focusin', inspect)
      view.removeEventListener('focusout', hide)
      view.removeEventListener('pointerleave', hide)
      view.removeEventListener('scroll', hide)
    }
  }, [viewport, start, end, anchor, compression, readTime])
  return <span className="timeline-guide" ref={ref} aria-hidden="true" hidden />
}

/** Aligned with the ruler. A path per kind keeps dense summaries small. */
export function TimelineBand({ children }: { children: ReactNode }) {
  return <svg className="timeline-band" viewBox="0 0 100 16" preserveAspectRatio="none" aria-hidden="true">{children}</svg>
}
