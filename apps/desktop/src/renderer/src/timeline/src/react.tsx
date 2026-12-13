import { memo, useEffect, useRef, type ReactNode, type Ref, type RefObject } from 'react'
import { timeAtPosition, timePosition, type TimeWindow } from './index.js'

const tiers = ['major', 'short', 'shorter', 'fine'] as const
export type TimelineTick = { instant: number; tier: typeof tiers[number]; edge?: 'start' | 'end' }

/** The caller supplies time labels and marks. The ruler only places them. */
export function TimelineRuler<Tick extends TimelineTick>({ window, ticks, label, describe, className = 'timeline-ruler', tickClassName = 'timeline-tick', title, scaleRef, viewport, readTime, children }: {
  window: TimeWindow
  ticks: readonly Tick[]
  label: (tick: Tick) => ReactNode
  describe: (tick: Tick) => string
  className?: string
  tickClassName?: string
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
export const TimelineGrid = memo(function TimelineGrid({ window, ticks, className = 'timeline-grid' }: {
  window: TimeWindow
  ticks: readonly TimelineTick[]
  className?: string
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
    let frame: number | undefined
    let x: number | undefined, at: string | undefined
    let labels: { node: HTMLElement; box: DOMRect; dimmed: boolean }[] | undefined
    let scaleLeft = 0, scaleWidth = 0
    let last: { fraction: number; height: number; offset: number; width: number; clock: string } | undefined
    const hide = () => {
      if (frame !== undefined) host.cancelAnimationFrame(frame)
      frame = undefined
      for (const label of labels ?? []) if (label.dimmed) label.node.style.removeProperty('opacity')
      labels = undefined
      if (!guide.hidden) guide.hidden = true
    }
    const paint = () => {
      frame = undefined
      const scale = ruler.getBoundingClientRect(), bounds = view.getBoundingClientRect()
      const left = Math.max(scale.left, ruler.previousElementSibling?.getBoundingClientRect().right ?? bounds.left)
      const right = Math.min(scale.right, bounds.right)
      const fraction = at === undefined ? (x! - scale.left) / scale.width : timePosition(Number(at), window) / 100
      const point = scale.left + fraction * scale.width
      if (!scale.width || point < left || point > right) return hide()
      // Finish geometry reads before touching the guide or tick styles.
      const height = view.clientHeight
      if (!labels || scaleWidth !== scale.width || scaleLeft !== scale.left) {
        scaleWidth = scale.width
        scaleLeft = scale.left
        labels = Array.from(ruler.querySelectorAll<HTMLElement>('[data-tick-at] time'),
          node => ({ node, box: node.getBoundingClientRect(), dimmed: node.style.opacity === '0' }))
      }
      const instant = at === undefined ? Math.round(timeAtPosition(fraction * 100, window)) : Number(at)
      const clock = readTime(instant)
      const width = Math.min(clock.length > 12 ? 148 : 80, right - left)
      const badgeLeft = Math.max(left, Math.min(right - width, point - width / 2))
      const offset = badgeLeft - point
      for (const label of labels) {
        const overlaps = label.box.right > badgeLeft - 3 && label.box.left < badgeLeft + width + 3
        if (label.dimmed === overlaps) continue
        label.dimmed = overlaps
        label.node.style.opacity = overlaps ? '0' : ''
      }
      if (last?.fraction !== fraction) guide.style.left = `${fraction * 100}%`
      if (last?.height !== height) guide.style.height = `${height}px`
      if (last?.offset !== offset) guide.style.setProperty('--guide-left', `${offset}px`)
      if (last?.width !== width) guide.style.setProperty('--guide-width', `${width}px`)
      if (last?.clock !== clock) guide.dataset.clock = clock
      last = { fraction, height, offset, width, clock }
      if (guide.hidden) guide.hidden = false
    }
    const inspect = (event: PointerEvent | FocusEvent) => {
      // Event targets can change before paint. Keep only the latest coordinate
      // or original marker time without queueing another frame.
      const target = event.target as HTMLElement
      x = 'clientX' in event ? event.clientX : undefined
      at = target.closest<HTMLElement>('[data-timeline-at]')?.dataset.timelineAt
        ?? (x === undefined ? target.dataset.timelineStart : undefined)
      if (at === undefined && x === undefined) return hide()
      if (frame === undefined) frame = host.requestAnimationFrame(paint)
    }
    view.addEventListener('pointermove', inspect)
    view.addEventListener('focusin', inspect)
    view.addEventListener('focusout', hide)
    view.addEventListener('pointerleave', hide)
    view.addEventListener('pointercancel', hide)
    view.addEventListener('scroll', hide)
    return () => {
      hide()
      view.removeEventListener('pointermove', inspect)
      view.removeEventListener('focusin', inspect)
      view.removeEventListener('focusout', hide)
      view.removeEventListener('pointerleave', hide)
      view.removeEventListener('pointercancel', hide)
      view.removeEventListener('scroll', hide)
    }
  }, [viewport, start, end, anchor, compression, readTime])
  return <span className="timeline-guide" ref={ref} aria-hidden="true" hidden />
}

/** Aligned with the ruler. A path per kind keeps dense summaries small. */
export function TimelineBand({ children }: { children: ReactNode }) {
  return <svg className="timeline-band" viewBox="0 0 100 16" preserveAspectRatio="none" aria-hidden="true">{children}</svg>
}
