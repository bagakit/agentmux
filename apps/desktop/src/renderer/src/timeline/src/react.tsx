import { memo, useEffect, useRef, type ReactNode, type Ref, type RefObject } from 'react'
import { timeAtPosition, timePosition, type TimeWindow } from './index.js'

const tiers = ['major', 'short', 'shorter', 'fine'] as const
export type TimelineTick = { instant: number; tier: typeof tiers[number]; edge?: 'start' | 'end' }

type Inspection = { viewport: RefObject<HTMLElement | null>; readTime: (at: number) => string }
export type TimelineRulerProps<Tick extends TimelineTick = TimelineTick> = {
  window: TimeWindow
  ticks: readonly Tick[]
  label: (tick: Tick) => ReactNode
  describe: (tick: Tick) => string
  className?: string
  tickClassName?: string
  title?: string | undefined
  'aria-label'?: string
  scaleRef?: Ref<HTMLDivElement>
  children?: ReactNode
} & (Inspection | { viewport?: never; readTime?: never })

/** Supply viewport and readTime for pointer and keyboard inspection, or omit both for a static ruler. */
export function TimelineRuler<Tick extends TimelineTick>({ window, ticks, label, describe,
  className = 'timeline-ruler', tickClassName = 'timeline-tick', title, 'aria-label': name,
  scaleRef, viewport, readTime, children }: TimelineRulerProps<Tick>) {
  return <div className={className} title={title} ref={scaleRef} role={name ? 'group' : undefined} aria-label={name}>
    {ticks.map(tick => {
      const content = label(tick)
      return <span key={tick.instant} className={tickClassName} data-tier={tick.tier} data-tick-at={tick.instant}
        data-tick-edge={tick.edge} title={describe(tick)} style={{ left: `${timePosition(tick.instant, window)}%` }}>
        {content == null ? null : <time dateTime={new Date(tick.instant).toISOString()}>{content}</time>}
      </span>
    })}
    {children}
    {viewport && readTime && <TimelineGuide viewport={viewport} window={window} readTime={readTime} />}
  </div>
}

export type TimelineGridProps = {
  window: TimeWindow
  ticks: readonly TimelineTick[]
  className?: string
}

/** One path per tier covers the whole plot, regardless of row count. */
export const TimelineGrid = memo(function TimelineGrid({ window, ticks, className = 'timeline-grid' }: TimelineGridProps) {
  const paths = new Map<TimelineTick['tier'], string>()
  for (const tick of ticks) {
    if (!tick.edge) paths.set(tick.tier, (paths.get(tick.tier) ?? '') + `M${timePosition(tick.instant, window)} 0V1`)
  }
  return <svg className={className} viewBox="0 0 100 1" preserveAspectRatio="none" aria-hidden="true">
    {tiers.map(tier => paths.has(tier) ? <path key={tier} data-tier={tier} d={paths.get(tier)} vectorEffect="non-scaling-stroke" /> : null)}
  </svg>
})

type LabelBox = { node: HTMLElement; left: number; right: number }

// Labels may be sparse, unsorted, or wider than their neighbours. Index the
// actual bounds once, then probe only the badge's neighbourhood.
function measureLabels(ruler: HTMLElement) {
  let widest = 0
  const boxes = Array.from(ruler.querySelectorAll<HTMLElement>(':scope > [data-tick-at] > time'), node => {
    const { left, right } = node.getBoundingClientRect()
    widest = Math.max(widest, right - left)
    return { node, left, right }
  })
  boxes.sort((a, b) => a.left - b.left)
  return { boxes, widest }
}

function markerTime(target: Element, view: HTMLElement, focus: boolean) {
  const marker = target.closest(focus ? '[data-timeline-at],[data-timeline-start]' : '[data-timeline-at]')
  if (!marker || !view.contains(marker)) return
  const value = marker.getAttribute('data-timeline-at') ?? marker.getAttribute('data-timeline-start')
  if (value?.trim() && Number.isFinite(Number(value))) return Number(value)
}

/** A single transient guide for the viewport. Moving it never renders a track. */
function TimelineGuide({ viewport, window: { start, end, anchor, compression }, readTime }: Inspection & { window: TimeWindow }) {
  const ref = useRef<HTMLSpanElement>(null)
  const formatter = useRef(readTime)
  const refresh = useRef<(() => void) | null>(null)
  // A label or formatter can change without a change to the scale. Keep live
  // listeners and pending samples, but don't keep stale text or measurements.
  useEffect(() => {
    formatter.current = readTime
    refresh.current?.()
  })
  useEffect(() => {
    const view = viewport.current, guide = ref.current, ruler = guide?.parentElement
    const host = view?.ownerDocument.defaultView
    if (!view || !guide || !ruler || !host || end <= start) return
    const window = { start, end, ...(anchor !== undefined && { anchor }), ...(compression !== undefined && { compression }) }
    let frame: number | undefined
    let x: number | undefined, at: number | undefined
    let labels: ReturnType<typeof measureLabels> | undefined
    const dimmed = new Map<LabelBox, string>()
    const restore = () => {
      for (const [label, opacity] of dimmed) label.node.style.opacity = opacity
      dimmed.clear()
    }
    let scaleLeft = 0, scaleWidth = 0
    let last: { fraction: number; height: number; offset: number; width: number; clock: string } | undefined
    const hide = () => {
      if (frame !== undefined) host.cancelAnimationFrame(frame)
      frame = undefined
      restore()
      labels = undefined
      if (!guide.hidden) guide.hidden = true
    }
    const paint = () => {
      frame = undefined
      const scale = ruler.getBoundingClientRect(), bounds = view.getBoundingClientRect()
      let left = Math.max(scale.left, bounds.left)
      const right = Math.min(scale.right, bounds.right)
      // A sticky gutter may cover a scrolled ruler. Ignore a preceding
      // full-bleed grid or a header on a different row.
      const gutter = ruler.previousElementSibling?.getBoundingClientRect()
      if (gutter && gutter.bottom > scale.top && gutter.top < scale.bottom && gutter.right < right) {
        left = Math.max(left, gutter.right)
      }
      if (!scale.width || right <= left) return hide()
      const fraction = at === undefined ? (x! - scale.left) / scale.width : timePosition(at, window) / 100
      const point = scale.left + fraction * scale.width
      if (point < left || point > right) return hide()
      // Finish geometry reads before touching the guide or tick styles.
      const height = view.clientHeight
      if (!labels || scaleWidth !== scale.width || scaleLeft !== scale.left) {
        scaleWidth = scale.width
        scaleLeft = scale.left
        labels = measureLabels(ruler)
        restore()
      }
      const instant = at ?? Math.round(timeAtPosition(fraction * 100, window))
      const clock = formatter.current(instant)
      const width = Math.min(clock.length > 12 ? 148 : 80, right - left)
      const badgeLeft = Math.max(left, Math.min(right - width, point - width / 2))
      const offset = badgeLeft - point
      const { boxes, widest } = labels
      const min = badgeLeft - 3, max = badgeLeft + width + 3
      let lo = 0, hi = boxes.length
      while (lo < hi) {
        const mid = (lo + hi) >>> 1
        if (boxes[mid]!.left + widest <= min) lo = mid + 1
        else hi = mid
      }
      for (const [label, opacity] of dimmed) {
        if (label.right > min && label.left < max) continue
        label.node.style.opacity = opacity
        dimmed.delete(label)
      }
      for (let i = lo; i < boxes.length && boxes[i]!.left < max; i++) {
        const label = boxes[i]!
        if (label.right <= min || dimmed.has(label)) continue
        dimmed.set(label, label.node.style.opacity)
        label.node.style.opacity = '0'
      }
      if (last?.fraction !== fraction) guide.style.left = `${fraction * 100}%`
      if (last?.height !== height) guide.style.height = `${height}px`
      if (last?.offset !== offset) guide.style.setProperty('--guide-left', `${offset}px`)
      if (last?.width !== width) guide.style.setProperty('--guide-width', `${width}px`)
      if (last?.clock !== clock) guide.dataset.clock = clock
      last = { fraction, height, offset, width, clock }
      if (guide.hidden) guide.hidden = false
    }
    const schedule = () => {
      if (frame === undefined) frame = host.requestAnimationFrame(paint)
    }
    refresh.current = () => {
      labels = undefined
      if (!guide.hidden) schedule()
    }
    const inspect = (event: PointerEvent | FocusEvent) => {
      // Event targets can change before paint. Keep only the latest coordinate
      // or original marker time without queueing another frame.
      x = 'clientX' in event ? event.clientX : undefined
      at = event.target instanceof host.Element ? markerTime(event.target, view, x === undefined) : undefined
      if (at === undefined && x === undefined) return hide()
      schedule()
    }
    view.addEventListener('pointermove', inspect)
    view.addEventListener('focusin', inspect)
    view.addEventListener('focusout', hide)
    view.addEventListener('pointerleave', hide)
    view.addEventListener('pointercancel', hide)
    view.addEventListener('scroll', hide)
    return () => {
      refresh.current = null
      hide()
      view.removeEventListener('pointermove', inspect)
      view.removeEventListener('focusin', inspect)
      view.removeEventListener('focusout', hide)
      view.removeEventListener('pointerleave', hide)
      view.removeEventListener('pointercancel', hide)
      view.removeEventListener('scroll', hide)
    }
  }, [viewport, start, end, anchor, compression])
  return <span className="timeline-guide" ref={ref} aria-hidden="true" hidden />
}

export type TimelineBandProps = { children: ReactNode; className?: string }

/** Aligned with the ruler. A path per kind keeps dense summaries small. */
export function TimelineBand({ children, className = 'timeline-band' }: TimelineBandProps) {
  return <svg className={className} viewBox="0 0 100 16" preserveAspectRatio="none" aria-hidden="true">{children}</svg>
}
