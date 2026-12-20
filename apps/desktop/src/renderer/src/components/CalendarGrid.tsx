import { useLayoutEffect, useMemo, useRef, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { DateTime } from 'luxon'
import { calendarHourWindows, dayStart } from '../lib/calendar-windows'

export type CalendarGridMode = 'day' | 'three-days' | 'week' | 'month'
const hoursOfDay = Array.from({ length: 24 }, (_, hour) => hour)
export const hourLabel = (hour: number) => String(hour).padStart(2, '0') + ':00'

/** The projection and its grid must use the same civil intervals, including DST folds and gaps. */
export function useCalendarRange(mode: CalendarGridMode, period: DateTime) {
  const timed = mode !== 'month'
  const monthStart = period.startOf('month')
  const gridStart = mode === 'week' ? period.startOf('week') : timed ? period.startOf('day') : monthStart.startOf('week')
  const cellCount = mode === 'week' ? 7 : mode === 'three-days' ? 3 : mode === 'day' ? 1 : Math.ceil((monthStart.weekday - 1 + monthStart.daysInMonth!) / 7) * 7
  const windowFrom = dayStart(gridStart), windowTo = dayStart(gridStart.plus({ days: cellCount }))
  const zone = period.zone
  const visibleDates = useMemo(() => {
    const first = DateTime.fromMillis(windowFrom, { zone })
    return Array.from({ length: cellCount }, (_, index) => first.plus({ days: index }).startOf('day'))
  }, [windowFrom, cellCount, zone])
  const hourWindows = useMemo(() => new Map(timed ? visibleDates.flatMap(date => [...calendarHourWindows(date)].map(([hour, window]) =>
    [date.toISODate()! + ':' + hour, window] as const)) : []), [timed, visibleDates])
  const title = mode === 'month' ? monthStart.toFormat('LLLL yyyy') : mode === 'day' ? gridStart.toFormat('ccc, LLL d')
    : gridStart.toFormat('LLL d') + ' – ' + gridStart.plus({ days: cellCount - 1 }).toFormat('LLL d, yyyy')
  return { mode, timed, title, monthStart, gridStart, cellCount, visibleDates, windowFrom, windowTo, hourWindows }
}

type CalendarDay = { date: DateTime; key: string; selected: boolean }
type CalendarHour = CalendarDay & { hour: number; slotKey: string; window: { from: number; to: number } | undefined }
type CellPresentation = {
  description?: string
  content?: ReactNode
  attributes?: Record<`data-${string}`, string | number>
}
export type CalendarViewport = { period: number; top: number }
type CalendarGridProps = {
  range: ReturnType<typeof useCalendarRange>
  prefix: string
  selected: string
  selectedHour: number
  today: string
  active?: boolean
  hoursLabel?: string
  hoursReady?: boolean
  scrollHour?: number
  viewport?: RefObject<CalendarViewport | undefined>
  onSelect: (date: DateTime, hour?: number) => void
  onOpenDate?: (date: DateTime, button: HTMLButtonElement) => void
  onOpenHour?: (date: DateTime, hour: number, button: HTMLButtonElement) => void
  onEmptyDate?: (date: DateTime, anchor: HTMLElement) => void
  renderDay: (cell: CalendarDay) => CellPresentation & { summary?: ReactNode }
  renderHour: (cell: CalendarHour) => CellPresentation & { action?: ReactNode; details?: string | undefined }
  children?: ReactNode
}

export function CalendarGrid({ range, prefix, selected, selectedHour, today, active = true, hoursLabel = 'Hours', hoursReady = true,
  scrollHour = selectedHour - 2, viewport, onSelect, onOpenDate, onOpenHour, onEmptyDate, renderDay, renderHour, children }: CalendarGridProps) {
  const { mode, timed, title, monthStart, visibleDates, windowFrom, hourWindows } = range
  const columns = timed ? visibleDates.length : 7
  const grid = useRef<HTMLDivElement>(null), weekScroll = useRef<HTMLDivElement>(null)
  const previousRange = useRef(windowFrom)
  const localViewport = useRef<CalendarViewport | undefined>(undefined)
  const weekViewport = viewport ?? localViewport
  const pendingFocus = useRef<string | undefined>(undefined)
  const days = useMemo(() => visibleDates.map(date => ({
    date, key: date.toISODate()!, label: date.toFormat('cccc, LLLL d')
  })), [visibleDates])

  useLayoutEffect(() => {
    const direction = Math.sign(windowFrom - previousRange.current)
    previousRange.current = windowFrom
    const board = grid.current
    if (!active || !board || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    const animation = board.animate?.([{ opacity: .62, transform: `translateX(${direction * 12}px)` }, { opacity: 1, transform: 'translateX(0)' }],
      { duration: 190, easing: 'cubic-bezier(.2,.72,.18,1)' })
    void animation?.finished.catch(() => {})
    return () => animation?.cancel()
  }, [active, mode, windowFrom])
  // Restore only on re-entry or range change so clock ticks and new records never move the reader.
  useLayoutEffect(() => {
    if (!active || !timed || !hoursReady || !weekScroll.current) return
    const scroller = weekScroll.current, previous = weekViewport.current
    if (previous?.period === windowFrom) scroller.scrollTop = previous.top
    else {
      const hours = scroller.querySelectorAll<HTMLElement>('.' + prefix + '__hour')
      scroller.scrollTop = (hours[Math.max(0, scrollHour)]?.offsetTop ?? 0) - (hours[0]?.offsetTop ?? 0)
    }
    weekViewport.current = { period: windowFrom, top: scroller.scrollTop }
  }, [active, timed, mode, windowFrom, hoursReady, weekViewport, prefix])
  useLayoutEffect(() => {
    if (active && pendingFocus.current) grid.current?.querySelector<HTMLButtonElement>(pendingFocus.current)?.focus()
    pendingFocus.current = undefined
  }, [active, mode, selected, selectedHour])

  function moveFocus(date: DateTime, hour?: number) {
    const key = date.toISODate()!
    const selector = hour === undefined ? `[data-calendar-date="${key}"]` : `[data-calendar-hour="${key}:${hour}"]`
    // Home and End can target the current selection without triggering a render.
    if (key === selected && (hour === undefined || hour === selectedHour)) grid.current?.querySelector<HTMLButtonElement>(selector)?.focus()
    else pendingFocus.current = selector
    onSelect(date, hour)
  }
  function dateKey(event: KeyboardEvent<HTMLButtonElement>, date: DateTime) {
    const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key]
    const next = delta !== undefined ? date.plus({ days: delta }) : event.key === 'Home' ? date.minus({ days: date.weekday - 1 })
      : event.key === 'End' ? date.plus({ days: 7 - date.weekday }) : event.key === 'PageUp' ? date.minus({ months: 1 }) : event.key === 'PageDown' ? date.plus({ months: 1 }) : null
    if (!next) return
    event.preventDefault()
    moveFocus(next)
  }
  function hourKey(event: KeyboardEvent<HTMLButtonElement>, date: DateTime, hour: number) {
    const offset = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: 0, ArrowRight: 0 }[event.key]
    if (offset === undefined) return
    const nextDate = date.plus({ days: event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0 })
    let nextHour = hour + offset
    const day = nextDate.toISODate()! + ':'
    while (offset && nextHour >= 0 && nextHour < 24 && !hourWindows.has(day + nextHour)) nextHour += offset
    if (!hourWindows.has(day + nextHour)) return
    event.preventDefault()
    moveFocus(nextDate, nextHour)
  }

  return <div className={prefix + '__canvas'} ref={grid} data-days={columns} style={{ ['--' + prefix + '-days']: columns } as CSSProperties}>
    {!timed ? <div className={prefix + '__weekdays'} aria-hidden="true">{visibleDates.slice(0, 7).map(date => <span key={date.weekday}>{date.toFormat('ccc')}</span>)}</div> : null}
    <div className={prefix + '__grid'} role="group" aria-label={title + ' dates'} data-view={mode}>
      {days.map(({ date, key }) => {
        const chosen = selected === key
        const cell = renderDay({ date, key, selected: chosen })
        return <div className={prefix + '__cell'} key={key} data-outside-month={!timed && date.month !== monthStart.month} data-selected={chosen} data-today={key === today}
          onClick={event => {
            if ((event.target as HTMLElement).closest('button')) return
            const button = event.currentTarget.querySelector('button')
            if (onEmptyDate) onEmptyDate(date, button ?? event.currentTarget)
            else button?.click()
          }}>
          <button type="button" className={prefix + '__date'} {...cell.attributes} data-calendar-date={key}
            aria-label={date.toFormat('cccc, LLLL d, yyyy') + (cell.description ? ', ' + cell.description : '')}
            aria-pressed={chosen} tabIndex={chosen ? 0 : -1}
            onClick={event => { onSelect(date); onOpenDate?.(date, event.currentTarget) }} onKeyDown={event => dateKey(event, date)}>
            <span>{date.day}</span>{timed ? <strong aria-hidden><span>{date.toFormat('ccc')}</span><abbr title={date.toFormat('cccc')}>{date.toFormat('ccccc')}</abbr></strong> : null}{cell.summary}
          </button>
          {!timed && cell.content}
        </div>
      })}
    </div>
    {timed ? <div ref={weekScroll} className={prefix + '__week-scroll'} aria-label={hoursLabel} onScroll={event => {
      if (active) weekViewport.current = { period: windowFrom, top: event.currentTarget.scrollTop }
    }}><div className={prefix + '__week-timeline'}>
      {hoursOfDay.map(hour => <div className={prefix + '__hour'} key={hour}><time>{hourLabel(hour)}</time><div className={prefix + '__hour-days'}>
        {days.map(({ date, key, label }) => {
          const slotKey = key + ':' + hour, window = hourWindows.get(slotKey)
          const chosen = key === selected && hour === selectedHour
          const slot = renderHour({ date, key, hour, slotKey, selected: chosen, window })
          return <div className={prefix + '__hour-day'} key={key}>
            <button type="button" className={prefix + '__bucket'} {...slot.attributes} data-calendar-hour={slotKey} disabled={!window || !active}
              aria-label={label + ' at ' + hourLabel(hour) + (!window ? ', skipped hour' : slot.description ? ', ' + slot.description : '')}
              aria-description={slot.details} aria-pressed={chosen} tabIndex={chosen ? 0 : -1}
              onClick={event => { onSelect(date, hour); onOpenHour?.(date, hour, event.currentTarget) }}
              onKeyDown={event => hourKey(event, date, hour)}>
              {window ? slot.content : <small>Skipped hour</small>}
            </button>
            {window && slot.action}
          </div>
        })}
      </div></div>)}
    </div></div> : null}
    {children}
  </div>
}
