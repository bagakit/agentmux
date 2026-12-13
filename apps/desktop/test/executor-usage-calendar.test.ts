import { DateTime } from 'luxon'
import { expect, it } from 'vitest'
import { fixtureEpoch } from '../../../test/fixture-values.mjs'
import { usageCalendar } from '../src/renderer/src/components/settings/executor-usage-calendar'

const zone = 'America/New_York'
const anchor = fixtureEpoch(21983, 43200)
const local = DateTime.fromMillis(anchor, { zone })
const response = (date: DateTime, outputTokens: number) => ({ at: date.toMillis(), outputTokens })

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
