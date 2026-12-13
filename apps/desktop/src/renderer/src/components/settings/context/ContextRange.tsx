import { TextInput } from '@agentmux/client-ui/input'
import type { ContextRange as Range } from '@agentmux/core'

export type RangeDraft = { from: string; to: string }

export function localDateTime(time: number) {
  return new Date(time - new Date(time).getTimezoneOffset() * 60000).toISOString().slice(0, -1)
}

// A datetime-local field can name a skipped clock time. Date.parse alone silently shifts it forward.
function endpoint(value: string) {
  const time = Date.parse(value)
  if (!Number.isFinite(time)) return NaN
  return localDateTime(time).startsWith(value) ? time : NaN
}

export function parseRange(value: RangeDraft): Range | undefined {
  const from = endpoint(value.from)
  const to = endpoint(value.to)
  return from >= 0 && to > from ? { from, to } : undefined
}

export function formatEndpoint(time: number) {
  return new Date(time).toLocaleString(undefined, {
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
    second: '2-digit', fractionalSecondDigits: 3,
    timeZoneName: 'shortOffset'
  })
}

export function RangeLabel({ range, editing = false }: { range: Range; editing?: boolean }) {
  return <><time>{formatEndpoint(range.from)}</time> until <time>{formatEndpoint(range.to)}</time>{!editing && ' (exclusive)'}</>
}

export function ContextRange({ value, onChange }: { value: RangeDraft; onChange(value: RangeDraft): void }) {
  const range = parseRange(value)
  const invalid = !!(value.from && value.to && !range)
  return <div className="context-range">
    <label>From<TextInput type="datetime-local" step="0.001" value={value.from}
      onChange={e => onChange({ ...value, from: e.target.value })} /></label>
    <label>Until (exclusive)<TextInput type="datetime-local" step="0.001" value={value.to} aria-invalid={invalid}
      onChange={e => onChange({ ...value, to: e.target.value })} /></label>
    <p>{Intl.DateTimeFormat().resolvedOptions().timeZone} · Local time to the millisecond. Includes the start.</p>
    {invalid ? <p role="alert">Choose valid local times on or after 1970, with the end after the start.</p>
      : range ? <p><RangeLabel range={range} editing /></p> : null}
  </div>
}
