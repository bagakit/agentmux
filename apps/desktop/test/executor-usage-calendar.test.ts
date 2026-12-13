import { DateTime } from 'luxon'
import { expect, it } from 'vitest'
import { fixtureEpoch } from '../../../test/fixture-values.mjs'
import { usageCalendar } from '../src/renderer/src/components/settings/executor-usage-calendar'
import { calendarDayWindow, calendarHourWindows } from '../src/renderer/src/lib/calendar-windows'

const zone = 'America/New_York'
const anchor = fixtureEpoch(21983, 43200)
const local = DateTime.fromMillis(anchor, { zone })
const response = (date: DateTime, outputTokens: number) => ({ at: date.toMillis(), outputTokens })
const skippedMidnight = DateTime.fromMillis(fixtureEpoch(19631, 43200), { zone: 'America/Asuncion' })
const repeatedMidnight = DateTime.fromMillis(fixtureEpoch(20758, 43200), { zone: 'America/Havana' })

it('keeps missing and repeated civil hours distinct from a reported zero', () => {
  const spring = usageCalendar([response(local.set({ hour: 3 }), 0)], 'day', anchor, anchor, zone)
  expect(spring.cells).toHaveLength(24)
  expect(spring.cells[2]?.skipped).toBe(true)
  expect(spring.cells[3]?.responses).toHaveLength(1)
  expect(spring.cells[3]?.tokens).toBe(0)
  expect(spring.cells[4]?.responses).toHaveLength(0)
  expect(spring.cells[23]?.future).toBe(true)
  expect(spring.peak).toBe(0)
  const fall = fixtureEpoch(22221, 43200)
  const twice = DateTime.fromMillis(fall, { zone }).set({ hour: 1 }).getPossibleOffsets()
  const folded = usageCalendar(twice.map((time, i) => response(time, i + 1)), 'day', fall, fall, zone)
  expect(folded.cells[1]?.responses).toHaveLength(2)
  expect(folded.cells[1]?.tokens).toBe(3)
  expect(folded.peak).toBe(3)
})

it.each([[skippedMidnight, 23], [repeatedMidnight, 25]] as const)(
  'partitions the entire local day at a midnight transition in %s', (date, hours) => {
    const day = calendarDayWindow(date)
    const windows = [...calendarHourWindows(date).values()]
    expect(windows[0]?.from).toBe(day.from)
    expect(windows.at(-1)?.to).toBe(day.to)
    expect(windows.slice(1).map(w => w.from)).toEqual(windows.slice(0, -1).map(w => w.to))
    expect(day.to - day.from).toBe(hours * 3_600_000)
    expect(calendarDayWindow(date.minus({ days: 1 })).to).toBe(day.from)
    expect(calendarDayWindow(date.plus({ days: 1 })).from).toBe(day.to)
  })

it('ends a day and month at their own next midnight after a clock skips the first hour', () => {
  const first = skippedMidnight, zone = first.zoneName!
  const tomorrow = first.plus({ days: 1 }).startOf('day').plus({ minutes: 15 })
  const nextMonth = first.plus({ months: 1 }).startOf('month').plus({ minutes: 15 })
  const rows = [response(first, 25), response(tomorrow, 33), response(nextMonth, 44)]
  const day = usageCalendar(rows, 'day', first.toMillis(), nextMonth.toMillis(), zone)
  expect(day.cells[0]).toMatchObject({ skipped: true, responses: [] })
  expect(day.period).toEqual(rows.slice(0, 1))
  expect(day.next).toBe(tomorrow.toMillis())
  const month = usageCalendar(rows, 'month', first.toMillis(), nextMonth.toMillis(), zone)
  expect(month.period).toEqual(rows.slice(0, 2))
  expect(month.next).toBe(nextMonth.toMillis())
  const partial = usageCalendar(rows.slice(0, 1), 'month', first.toMillis(), tomorrow.toMillis(), zone)
  expect(partial.cells[1]?.future).toBe(false)
})

it('keeps both occurrences of midnight in one day and month regardless of the anchor offset', () => {
  const first = repeatedMidnight, zone = first.zoneName!
  const twice = first.set({ hour: 0, minute: 15 }).getPossibleOffsets()
  expect(twice).toHaveLength(2)
  const rows = twice.map((time, i) => response(time, i + 1))
  for (const unit of ['day', 'month'] as const) {
    for (const time of twice) {
      const period = usageCalendar(rows, unit, time.toMillis(), first.toMillis(), zone)
      expect(period.cells[0]?.tokens).toBe(3)
      expect(period.previous).toBeUndefined()
    }
  }
})

it('indexes the local Monday through Sunday by clock hour and skips gaps between sampled periods', () => {
  const monday = local.startOf('week')
  const previous = monday.minus({ weeks: 4 }), next = monday.plus({ weeks: 5 })
  const week = usageCalendar([response(next.plus({ days: 2 }), 3), response(previous, 1),
    response(monday, 7), response(next, 5), response(monday.endOf('week'), 11), response(previous.minus({ weeks: 2 }), 2),
    { outputTokens: 4 }, { at: NaN, outputTokens: 2 }], 'week', anchor, next.toMillis(), zone)
  expect(week.cells).toHaveLength(168)
  expect(week.cells[0]?.tokens).toBe(7)
  expect(week.cells.at(-1)?.tokens).toBe(11)
  expect(week.cells[6 * 24 + 2]?.skipped).toBe(true)
  expect(week.period).toHaveLength(2)
  expect(week.untimed).toBe(2)
  expect(week.previous).toBe(previous.toMillis())
  expect(week.next).toBe(next.toMillis())
})

it('uses local month boundaries and reconciles the exact timed subtotal', () => {
  const start = local.startOf('month'), end = start.plus({ months: 1 })
  const month = usageCalendar([response(start.minus(1), 1), response(start, 3), response(end.minus(1), 5),
    response(end, 7)], 'month', anchor, end.toMillis(), zone)
  expect(month.cells).toHaveLength(start.daysInMonth!)
  expect(month.offset).toBe(start.weekday - 1)
  expect(month.cells[0]?.tokens).toBe(3)
  expect(month.cells.at(-1)?.tokens).toBe(5)
  expect(month.cells.reduce((n, c) => n + c.tokens, 0)).toBe(8)
  expect(month.period).toHaveLength(2)
  expect(month.previous).toBe(start.toMillis() - 1)
  expect(month.next).toBe(end.toMillis())
})
