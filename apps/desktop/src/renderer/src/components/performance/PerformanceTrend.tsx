import { useId, useRef, useState, type ReactNode } from 'react'
import { performanceCPU, performanceMemory } from './performance-format'
import { semanticIconComponent } from '@agentmux/client-ui/icons'

const Previous = semanticIconComponent('navigation.back')
const Next = semanticIconComponent('navigation.forward')

type Point = { id: string; at: number; value: number | null; bar?: number; reports?: number; detail?: ReactNode }
export type TrendSelection = Pick<Point, 'id' | 'at'>
export function useTrendCursor() {
  const [selected, onSelect] = useState<TrendSelection | null>(null)
  const [hover, onHover] = useState<TrendSelection | null>(null)
  return { selected, onSelect, hover, onHover }
}

type Bins = {
  ticks: string[]; reference: number; peakIndex: number; durationMs: number; barColor?: string
  selected: TrendSelection | null; onSelect(point: TrendSelection | null): void
}
const scale = new Intl.NumberFormat('en', { notation: 'compact', maximumSignificantDigits: 3 })
const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
const available = (value: number | null): value is number => value !== null && Number.isFinite(value)
const sampleTime = (at: number) => new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3 })

/** A local reader of the original owner's bounded samples; it never collects history. */
export function PerformanceTrend({ points, color, label, unit, bins, linked, compact = false, live = false, emptyLabel = 'Collecting history' }: {
  points: Point[]; color: string; label: string; unit: '%' | 'KiB' | 'tok/s'; compact?: boolean; live?: boolean; emptyLabel?: string | undefined
  bins?: Bins; linked?: ReturnType<typeof useTrendCursor>
}) {
  const detailId = useId()
  const gradientId = useId().replace(/:/g, '')
  const chart = useRef<SVGSVGElement>(null)
  const local = useTrendCursor()
  const { selected, onSelect: setSelected } = bins ?? linked ?? local
  const { hover, onHover: setHover } = linked ?? local
  const reading = selected ?? hover
  const at = reading?.at ?? null
  const index = reading === null ? -1 : points.findIndex(point => point.id === reading.id)
  const point = points[index]
  const expired = selected !== null && !point
  const valid = points.filter(point => available(point.value))
  let latestIndex = -1
  for (let index = points.length - 1; index >= 0; index--) if (available(points[index]!.value)) { latestIndex = index; break }
  // Paired bars share the cursor and the bin centres, but have their own scale.
  const width = bins ? 216 : linked ? 240 : 320
  const barColor = bins?.barColor
  const barBase = 69, barSize = 16
  const baseline = barColor ? barBase : 43
  const reportMax = bins && points.some(point => point.reports !== undefined)
    ? Math.max(0, ...points.map(point => point.reports ?? 0)) : undefined
  const height = bins ? baseline + 10 : 48
  // A load history is ordered by observation, not divided into equal time bins.
  let peakIndex = bins?.peakIndex ?? -1
  if (linked && valid.length > 1) {
    for (let i = 0; i < points.length; i++) {
      const reading = points[i]!.value
      if (available(reading) && reading > 0 && reading >= (points[peakIndex]?.value ?? 0)) peakIndex = i
    }
  }
  const peak = points[peakIndex]
  const ceiling = Math.max(0, ...valid.map(point => point.value!))
  const levels = ceiling ? [ceiling, ceiling / 2, 0] : [0]
  const max = (ceiling || 1) * 1.12
  const step = width / Math.max(1, points.length)
  const barMax = barColor ? Math.max(0, ...points.map(point => point.bar ?? 0)) : 0
  const x = (index: number) => bins ? (index + .5) * step : points.length > 1 ? index / (points.length - 1) * width : width
  const y = (value: number) => 42 - value / max * 34
  const segments: { index: number; value: number }[][] = []
  let segment: { index: number; value: number }[] = []
  for (let index = 0; index < points.length; index++) {
    const value = points[index]!.value
    if (!available(value)) { if (segment.length) segments.push(segment); segment = []; continue }
    segment.push({ index, value })
  }
  if (segment.length) segments.push(segment)
  const line = (values: { index: number; value: number }[]) => values.map((point, index) => `${index ? 'L' : 'M'}${x(point.index).toFixed(2)},${y(point.value).toFixed(2)}`).join(' ')
  const area = (values: { index: number; value: number }[]) => `${line(values)} L${x(values.at(-1)!.index).toFixed(2)},43 L${x(values[0]!.index).toFixed(2)},43 Z`
  const drawable = segments.filter(values => values.length > 1)
  const pin = (index: number) => {
    const point = points[index]
    if (!point || point.id === selected?.id) return
    setSelected({ id: point.id, at: point.at })
    setHover(null)
  }
  const inspect = (index: number) => {
    chart.current?.focus({ preventScroll: true })
    pin(index)
  }
  const nearest = (event: React.PointerEvent<SVGSVGElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect()
    const position = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width))
    return bins ? Math.min(points.length - 1, Math.floor(position * points.length)) : Math.round(position * (points.length - 1))
  }
  const clear = () => {
    chart.current?.focus({ preventScroll: true })
    setSelected(null)
    setHover(null)
  }
  const detail = point ?? (bins && !expired ? points.at(-1) : undefined)
  const period = bins && detail && (point ? clock.format(detail.at - bins.durationMs) + '–' + clock.format(detail.at) :
    'Last ' + bins.durationMs / 1000 + 's')
  const value = point ? available(point.value) ? `${String(point.value)}${unit === '%' ? '%' : ' ' + unit}` : 'Unavailable' : expired ? 'Sample expired' : 'Explore samples'
  return <div className="performance-trend-reader" style={{ color }} data-compact={compact || undefined} data-live={live || undefined}
    data-toolkit-local-escape={selected || hover ? '' : undefined}
    onKeyDown={event => {
      if (event.key !== 'Escape' || (!selected && !hover) || event.nativeEvent.isComposing || event.keyCode === 229) return
      event.preventDefault()
      event.stopPropagation()
      clear()
    }}>
    <svg ref={chart} className="performance-trend" viewBox={`0 0 ${width} ${height}`} role="group" aria-roledescription="sample chart" tabIndex={points.length ? 0 : undefined}
      aria-label={`${label} history`} aria-describedby={detailId}
      onPointerMove={event => {
        if ((bins || linked) && event.currentTarget.hasPointerCapture(event.pointerId)) pin(nearest(event))
        else if (selected === null && event.pointerType !== 'touch') {
          const next = points[nearest(event)]
          if (next?.id !== hover?.id) setHover(next ?? null)
        }
      }}
      onPointerLeave={() => setHover(null)}
      onPointerDown={event => {
        if (event.button !== 0 || event.isPrimary === false) return
        if (bins || linked) event.currentTarget.setPointerCapture(event.pointerId)
        inspect(nearest(event))
      }}
      onFocus={() => { if (selected === null) setHover(points.at(-1) ?? null) }} onBlur={() => setHover(null)}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey) return
        if (!points.length || !['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter', ' '].includes(event.key)) return
        event.preventDefault(); event.stopPropagation()
        const current = index < 0 ? points.length - 1 : index
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? points.length - 1 : event.key === 'ArrowLeft' ? Math.max(0, current - 1) : event.key === 'ArrowRight' ? Math.min(points.length - 1, current + 1) : current
        pin(next)
      }}>
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="currentColor" stopOpacity={bins || linked ? .45 : .24} />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
        {barColor && <linearGradient id={gradientId + '-bars'} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={barColor} />
          <stop offset="1" stopColor={barColor} stopOpacity=".32" />
        </linearGradient>}
      </defs>
      <path className="performance-trend__grid" d={bins ? levels.map(n => `M0 ${y(n)}H${width}`).join(' ') :
        `M0 8H${width} M0 25H${width} M0 43H${width}`} />
      {linked && <path className="performance-trend__divisions" d="M60 1V43 M120 1V43 M180 1V43" />}
      {bins && <>
        {bins.ticks.slice(1, -1).map((tick, i) => <path key={tick} className="performance-trend__minutes"
          d={`M${width * (i + 1) / (bins.ticks.length - 1)} 2V${baseline}`} />)}
        {point && <rect x={step * index} width={step} height={height} rx="1" fill="currentColor" opacity=".1" />}
        <path className="performance-trend__reference" d={`M0 ${y(bins.reference)}H${width}`} />
      </>}
      {barColor && <g className="performance-trend__bars" fill={`url(#${gradientId}-bars)`} aria-hidden="true">{points.map(({ id, bar }, i) => {
        if (!bar) return null
        const barHeight = bar / barMax * barSize
        return <rect key={id} x={x(i) - step * .34} y={barBase - barHeight} width={step * .68} height={barHeight} rx=".9"
          fill={index === i ? barColor : undefined} opacity={index === i ? 1 : .78} />
      })}</g>}
      {reportMax !== undefined && <g className="performance-trend__reports" aria-hidden="true">
        {points.map(({ id, reports }, i) => <rect key={id} x={x(i) - step * .36} y={height - 5}
          width={step * .72} height="4" rx="1" fillOpacity={reports ? .28 + .72 * reports / reportMax : 0}
          stroke={index === i ? 'var(--text)' : reports ? 'none' : 'var(--line)'} vectorEffect="non-scaling-stroke" />)}
      </g>}
      {drawable.length ? drawable.map((values, segmentIndex) => {
        const d = line(values)
        return <g key={segmentIndex} className="performance-trend__series" aria-hidden="true"><path className="performance-trend__area" d={area(values)} fill={`url(#${gradientId})`} />
          <path className="performance-trend__line" d={d} /></g>
      }) : <text x="0" y="32">{emptyLabel}</text>}
      {live && latestIndex >= 0 ? <g key={points[latestIndex]!.id} className="performance-trend__latest" aria-hidden="true">
        <circle className="performance-trend__latest-halo" cx={x(latestIndex)} cy={y(points[latestIndex]!.value!)} r="5" />
        <circle cx={x(latestIndex)} cy={y(points[latestIndex]!.value!)} r="2" />
      </g> : null}
      {peak && available(peak.value) && <g className="performance-trend__peak" aria-hidden="true"
        transform={`translate(${x(peakIndex)} ${y(peak.value)})`}>
        <circle r="5" opacity=".14" />
        <path d="M0 -2.7 L2.7 0 0 2.7 -2.7 0 Z" />
      </g>}
      {point ? <g className="performance-trend__cursor" aria-hidden="true"><line x1={x(index)} x2={x(index)} y1="4" y2={bins ? height - 6 : 43} />
        {available(point.value) ? <circle cx={x(index)} cy={y(point.value)} r="2.5" /> : null}</g> : null}
    </svg>
    {bins && <div className="performance-trend-scales" aria-hidden="true">
      {reportMax !== undefined && <b style={{ top: (height - 3) / height * 100 + '%' }}>≤{scale.format(reportMax)}</b>}
      {levels.map(n =>
        <span key={n} style={{ top: y(n) / height * 100 + '%' }}>{scale.format(n)}</span>)}
      {barColor && (barMax ? [barMax, 0] : [0]).map(n =>
        <span key={'bar' + n} style={{ top: (n ? barBase - barSize : barBase) / height * 100 + '%', color: barColor }}>{scale.format(n)}</span>)}
    </div>}
    {bins && <div className="performance-trend-ticks" aria-hidden="true">{bins.ticks.map(tick => <span key={tick}>{tick}</span>)}</div>}
    <div className="performance-trend-detail" id={detailId} data-sample-state={expired ? 'expired' : selected !== null ? 'selected' : point ? 'preview' : 'idle'} aria-live={selected !== null ? 'polite' : 'off'}>
      {linked && !reading
        ? <span>{valid.length} {valid.length === 1 ? 'reading' : 'readings'}</span>
        : <>
          <span>{detail?.detail ?? value}</span>
          <small>{period ?? (at === null ? 'Hover or use ← → to inspect' :
            linked && !selected ? sampleTime(at) :
            `${selected === null ? 'Preview' : expired ? 'Left retained history' : 'Selected'} · ${sampleTime(at)}`)}
            {detail?.reports !== undefined && <> · {detail.reports ? detail.reports.toLocaleString() + (detail.reports === 1 ? ' report' : ' reports') : 'No reports'}</>}</small>
        </>}
      {linked && !selected && peak && <button type="button" className="performance-sample-peak"
        aria-label={`Inspect ${label} peak`} onClick={() => inspect(peakIndex)}>
        High {unit === '%' ? performanceCPU(peak.value) : performanceMemory(peak.value)}
      </button>}
      {selected === null && bins && peak && <button type="button" className="performance-trend-inspect" onClick={() => inspect(peakIndex)}>Inspect peak</button>}
      {bins && selected && point && <div className="performance-trend-steps">
        <button type="button" aria-label="Previous sample" disabled={index === 0} onClick={() => inspect(index - 1)}><Previous size={14} /></button>
        <button type="button" aria-label="Next sample" disabled={index === points.length - 1} onClick={() => inspect(index + 1)}><Next size={14} /></button>
      </div>}
      {selected !== null ? <button type="button" aria-label={bins ? `Latest ${label} readings` : `Clear ${label} sample selection`} onClick={clear}>{bins ? 'Latest' : 'Clear'}</button> : null}
    </div>
  </div>
}
