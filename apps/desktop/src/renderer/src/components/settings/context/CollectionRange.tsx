import type { HumanSource } from '@agentmux/core'
import { Button } from '@agentmux/client-ui/components/Button'
import { ContextRange, formatEndpoint, localDateTime, type RangeDraft } from './ContextRange'
import './collection-range.css'

const day = 86_400_000

export function recentDates(days: number) {
  const end = Date.now()
  return { from: localDateTime(end - days * day), to: localDateTime(end) }
}

export function CollectionRange({ value, onChange, children }: { value: RangeDraft; onChange(value: RangeDraft): void; children?: React.ReactNode }) {
  function preset(days: number) { onChange(recentDates(days)) }
  return <>
    <div className="context-actions" role="group" aria-label="Fill collection dates">
      <Button onClick={() => preset(7)}>Last 7 days</Button>
      <Button onClick={() => preset(30)}>Last 30 days</Button>
      {children}
    </div>
    <ContextRange value={value} onChange={onChange} />
  </>
}

type Span = HumanSource['savedSpan']

function duration(ms: number) {
  if (ms < 1000) return ms + 'ms'
  const parts: string[] = []
  for (const [unit, label] of [[day, 'd'], [3_600_000, 'h'], [60_000, 'm'], [1000, 's']] as const) {
    const count = Math.floor(ms / unit)
    if (count) parts.push(count + label)
    ms %= unit
    if (parts.length === 2) break
  }
  return (ms ? '≈' : '') + parts.join(' ')
}

const savedDate = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' })

export function savedSpanLabel(span: Span, compact = false): string {
  if (span === undefined) return 'Saved span unavailable'
  if (span === null) return 'No saved records'
  // Context timestamps can be safe integers beyond the Date range accepted by Intl.
  if (compact) {
    const start = new Date(span.earliestAt)
    const end = new Date(span.latestAt)
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return 'Saved span unavailable'
    return 'Saved ' + savedDate.formatRange(start, end)
  }
  const first = formatEndpoint(span.earliestAt)
  if (span.earliestAt === span.latestAt) return 'One timestamp · ' + first
  return duration(span.latestAt - span.earliestAt) + ' · Earliest ' + first
}

export function SavedSpan({ span }: { span: Span }) {
  if (!span) return <p className="source-saved-span">{savedSpanLabel(span)}</p>
  const same = span.earliestAt === span.latestAt
  return <div className="source-saved-span" role="group" aria-label="Saved records">
    <div><strong>{same ? 'One saved timestamp' : 'Saved span · ' + duration(span.latestAt - span.earliestAt)}</strong>
      {!same && ' · Gaps possible'}</div>
    <div className="source-saved-span__times">
      <span>{same ? 'Earliest and latest' : 'Earliest'} <time>{formatEndpoint(span.earliestAt)}</time></span>
      {!same && <span>Latest <time>{formatEndpoint(span.latestAt)}</time></span>}
    </div>
  </div>
}
