import { useMemo, useState } from 'react'
import { SegmentedControl } from '@agentmux/client-ui/components/SegmentedControl'
import { UsageHeatmap } from './UsageHeatmap'
import { hasReportTime, usageCalendar, type Period, type UsageResponse } from './executor-usage-calendar'
import './executor-model-usage.css'

const number = new Intl.NumberFormat()
const colors = ['var(--green)', 'var(--blue)', 'var(--purple)', 'var(--amber)', 'var(--red)']

type View = Period | 'recent'
const views = ['recent', 'day', 'week', 'month'] as const

function summarize(responses: readonly UsageResponse[]) {
  const groups = new Map<string | null, { tokens: number; count: number }>()
  let sum = 0
  for (const { model, outputTokens } of responses) {
    const id = model ?? null
    const row = groups.get(id) ?? { tokens: 0, count: 0 }
    row.tokens += outputTokens
    row.count++
    groups.set(id, row)
    sum += outputTokens
  }
  const rows = [...groups].sort((a, b) => b[1].tokens - a[1].tokens)
  return { groups, sum, rows }
}

export function ModelUsageChart({ responses: sample, observedAt }: { responses: UsageResponse[]; observedAt: number }) {
  const dated = useMemo(() => sample.filter(hasReportTime).sort((a, b) => a.at - b.at), [sample])
  const [view, setView] = useState<View>('recent')
  const [anchor, setAnchor] = useState(dated.at(-1)?.at ?? observedAt)
  const [index, setIndex] = useState<number>()
  const [filter, select] = useState<string | null | undefined>()
  const calendar = useMemo(() => view === 'recent' ? undefined :
    usageCalendar(sample, view, anchor, observedAt, Intl.DateTimeFormat().resolvedOptions().timeZone),
  [sample, view, anchor, observedAt])
  const cell = index === undefined ? undefined : calendar?.cells[index]
  const responses = cell?.responses ?? calendar?.period ?? sample
  function navigate(at: number) {
    setAnchor(at)
    setIndex(undefined)
    select(undefined)
  }
  // Assign colour once per source sample. Changing period or selecting a cell can reorder the rows.
  const overall = useMemo(() => summarize(sample), [sample])
  const { groups, rows, sum } = useMemo(() => responses === sample ? overall : summarize(responses),
    [responses, sample, overall])
  const palette = new Map(overall.rows.map(([id], i) => [id, colors[i] ?? 'var(--text-3)']))
  const latest = dated.slice(-40)
  const peak = Math.max(0, ...latest.map(row => row.outputTokens))
  const selected = filter === undefined ? undefined : groups.get(filter)
  const count = selected?.count ?? responses.length
  return <>
    {dated.length > 0 && <SegmentedControl aria-label="Model usage period" value={view} className="model-usage__views"
      options={views.map(value => ({ value, label: value[0]!.toUpperCase() + value.slice(1) }))}
      onValueChange={value => {
        if (value === view) return
        navigate(cell?.responses[0]?.at ?? anchor)
        setView(value)
      }} />}
    <div className="model-usage__total">
      <strong>{number.format(selected?.tokens ?? sum)}</strong> output {(selected?.tokens ?? sum) === 1 ? 'token' : 'tokens'}
      {cell && <b className="model-usage__selection">{cell.label}</b>}
      {selected && <b>{filter ?? 'Unknown model'}</b>}
      <span>{number.format(count)} {count === 1 ? 'response' : 'responses'}</span>
    </div>
    {calendar ? <UsageHeatmap key={calendar.title} calendar={calendar} model={filter} selected={index}
      onSelect={i => { setIndex(i); select(undefined) }} onNavigate={navigate} /> :
      latest.length > 1 && <figure>
        <div className="model-usage__bars" aria-label="Output tokens per response">
          {latest.map(({ at, outputTokens, model }, i) =>
            <span key={i} data-dim={selected && (model ?? null) !== filter || undefined}
              title={new Date(at).toLocaleString() + ' · ' + (model ?? 'Unknown model') + ' · ' + number.format(outputTokens) + ' output tokens'}>
              <i style={{ height: outputTokens / (peak || 1) * 100 + '%', background: palette.get(model ?? null) }} />
            </span>)}
        </div>
        <figcaption>Last {latest.length} timed responses <span>Peak in chart {number.format(peak)} tok</span></figcaption>
      </figure>}
    <div className="model-usage__mix" aria-hidden="true">{rows.map(([id, row]) =>
      <i key={JSON.stringify(id)} style={{ flexGrow: row.tokens, background: palette.get(id) }} />)}</div>
    <div className="model-usage__rows" role="group" aria-label="Highlight a model">
      {rows.map(([id, row]) => <button key={JSON.stringify(id)} type="button" aria-pressed={filter === id}
        onClick={() => select(filter === id ? undefined : id)}>
        <i style={{ background: palette.get(id) }} /><span>{id ?? 'Unknown model'}</span>
        <span>{number.format(row.tokens)} tok</span><b>{sum ? (100 * row.tokens / sum).toFixed(1) + '%' : '—'}</b>
      </button>)}
    </div>
  </>
}
