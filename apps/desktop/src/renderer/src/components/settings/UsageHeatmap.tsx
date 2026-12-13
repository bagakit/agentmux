import { Fragment, useState, type KeyboardEvent } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { UsageCalendar, UsageCell } from './executor-usage-calendar'

const Previous = semanticIconComponent('navigation.back')
const Next = semanticIconComponent('navigation.forward')
const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })
const number = new Intl.NumberFormat()
const tileValue = (tokens: number) => tokens < 10_000 ? String(tokens) : compact.format(tokens)
const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const levels = [1, 2, 3, 4, 5]
const twoDigits = (n: number) => String(n).padStart(2, '0')
function reading(cell: UsageCell, highlighted: boolean) {
  if (cell.skipped) return 'Clock skipped'
  if (cell.future) return 'After sample'
  return cell.responses.length ? number.format(cell.tokens) + ' tok' + (highlighted ? ' · All models' : '') : 'No report'
}

type Props = {
  calendar: UsageCalendar
  selected: number | undefined
  model: string | null | undefined
  onSelect(index: number | undefined): void
  onNavigate(at: number): void
}

export function UsageHeatmap({ calendar, selected, model, onSelect, onNavigate }: Props) {
  const { cells, unit, title, previous, next, columns, offset, peak, zone, untimed } = calendar
  const [hover, setHover] = useState<number>()
  const [focus, setFocus] = useState<number>()
  const preview = cells[hover ?? focus ?? -1]
  const weekly = unit === 'week'
  const first = cells.findIndex(cell => cell.responses.length)
  const tabStop = focus ?? selected ?? Math.max(first, 0)

  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    if (event.key === 'Escape' && selected !== undefined) {
      event.preventDefault()
      event.stopPropagation()
      onSelect(undefined)
      return
    }
    const to = { ArrowLeft: index - 1, ArrowRight: index + 1, ArrowUp: index - columns,
      ArrowDown: index + columns, Home: 0, End: cells.length - 1 }[event.key]
    if (to === undefined) return
    event.preventDefault()
    event.stopPropagation()
    setHover(undefined)
    event.currentTarget.parentElement?.querySelector<HTMLButtonElement>('[data-cell="' + to + '"]')?.focus()
  }

  return <figure className="usage-map">
    <div className="usage-map__nav">
      <button type="button" className="icon-button" aria-label={'Previous sampled ' + unit}
        disabled={previous === undefined} onClick={() => previous !== undefined && onNavigate(previous)}><Previous size={13} /></button>
      <strong>{title}</strong>
      <button type="button" className="icon-button" aria-label={'Next sampled ' + unit}
        disabled={next === undefined} onClick={() => next !== undefined && onNavigate(next)}><Next size={13} /></button>
      <span>{zone}</span>
    </div>
    <div className="usage-map__grid" data-period={unit} role="group" aria-label={'Output by ' + (unit === 'month' ? 'date' : 'hour')}
      onPointerLeave={() => setHover(undefined)}>
      {weekly && <><span />{Array.from({ length: 8 }, (_, i) => <span aria-hidden="true" key={i}>{twoDigits(i * 3)}</span>)}</>}
      {unit === 'month' && weekdays.map(day => <span aria-hidden="true" key={day}>{day}</span>)}
      {offset > 0 && <i style={{ gridColumn: 'span ' + offset }} />}
      {cells.map((cell, index) => {
        const known = cell.responses.length > 0
        const level = cell.tokens > 0 ? Math.ceil(levels.length * Math.sqrt(cell.tokens / peak)) : known ? 0 : undefined
        const label = cell.label + ' · ' + reading(cell, model !== undefined)
        return <Fragment key={index}>
          {weekly && index % columns === 0 && <span aria-hidden="true">{weekdays[index / columns]}</span>}
          <button type="button" data-cell={index} data-level={level} data-future={cell.future || undefined}
            data-dim={model !== undefined && known && !cell.responses.some(r => (r.model ?? null) === model) || undefined}
            tabIndex={index === tabStop ? 0 : -1} aria-pressed={selected === index} aria-disabled={!known}
            aria-label={label} onFocus={() => setFocus(index)} onBlur={() => setFocus(undefined)}
            onPointerEnter={() => setHover(index)} onKeyDown={event => navigate(event, index)}
            onClick={() => { if (known) onSelect(index === selected ? undefined : index) }}>
            {!weekly && <><b>{unit === 'month' ? cell.date.day : twoDigits(cell.hour!) + ':00'}</b>
              <span>{known ? tileValue(cell.tokens) : cell.skipped ? '×' : cell.future ? '' : '·'}</span></>}
          </button>
        </Fragment>
      })}
    </div>
    <figcaption>
      <span className="usage-map__legend"><i />No report <i data-level="0" />0 <i data-future />Later</span>
      {peak > 0 && <span className="usage-map__scale">{model !== undefined && 'All models · '}Low {levels.map(level => <i key={level} data-level={level} />)} {number.format(peak)} tok</span>}
    </figcaption>
    <div className="usage-map__readout" aria-live="polite">
      {preview ? <>{preview.label} <strong>{reading(preview, model !== undefined)}</strong></> :
        selected === undefined ? 'Select a cell or use arrow keys to inspect' : 'Showing models for the selected ' + (unit === 'month' ? 'day' : 'hour')}
      {selected !== undefined && <button type="button" onClick={() => onSelect(undefined)}>Clear</button>}
    </div>
    {untimed > 0 && <small>{untimed} without a timestamp · Included in Recent only</small>}
  </figure>
}
