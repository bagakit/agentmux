import { DateTime } from 'luxon'
import { calendarHourWindows } from '../../lib/calendar-windows'
import type { AgentModelUsage } from '@agentmux/core'

export type UsageResponse = AgentModelUsage['responses'][number]
export type Period = 'day' | 'week' | 'month'
export type UsageCell = {
  label: string
  date: DateTime
  hour?: number
  responses: UsageResponse[]
  tokens: number
  future: boolean
  skipped?: boolean
}

export function hasReportTime(response: UsageResponse): response is UsageResponse & { at: number } {
  return response.at !== undefined && Number.isFinite(new Date(response.at).getTime())
}

// Resolve each civil boundary independently. A skipped midnight can shift to 01:00,
// and a repeated midnight starts at its first occurrence regardless of the anchor.
function dayStart(date: DateTime): number {
  return Math.min(...date.startOf('day').getPossibleOffsets().map(time => time.toMillis()))
}

/** Calendar positions are civil dates and local clock hours, not elapsed-hour offsets.
 * Repeated hours share a cell. A clock skipped by the timezone never acquires a count. */
export function usageCalendar(responses: readonly UsageResponse[], unit: Period, anchor: number, observedAt: number, zone: string) {
  const start = DateTime.fromMillis(anchor, { zone }).startOf(unit)
  const end = start.plus({ [unit]: 1 })
  const from = dayStart(start), to = dayStart(end)
  const columns = unit === 'week' ? 24 : unit === 'month' ? 7 : 6
  const days = unit === 'week' ? 7 : unit === 'day' ? 1 : start.daysInMonth!
  const cells: UsageCell[] = []
  for (let index = 0; index < days; index++) {
    const date = start.plus({ days: index })
    const label = date.toFormat('ccc, LLL d')
    if (unit === 'month') {
      cells.push({ label, date, tokens: 0, responses: [], future: dayStart(date) > observedAt })
      continue
    }
    const windows = calendarHourWindows(date)
    for (let hour = 0; hour < 24; hour++) {
      const window = windows.get(hour)
      cells.push({ label: label + ' · ' + String(hour).padStart(2, '0') + ':00', date, hour,
        tokens: 0, responses: [], future: !!window && window.from > observedAt, skipped: !window })
    }
  }
  const period: UsageResponse[] = []
  let previous: number | undefined, next: number | undefined
  let untimed = 0
  for (const response of responses) {
    if (!hasReportTime(response)) { untimed++; continue }
    const { at } = response
    // Step directly between periods represented in this sample, even across long gaps.
    if (at < from) { previous = Math.max(previous ?? at, at); continue }
    if (at >= to) { next = Math.min(next ?? at, at); continue }
    const date = DateTime.fromMillis(at, { zone })
    const index = unit === 'month' ? date.day - 1 : unit === 'week' ? (date.weekday - 1) * 24 + date.hour : date.hour
    const cell = cells[index]!
    cell.responses.push(response)
    cell.tokens += response.outputTokens
    cell.future = false
    period.push(response)
  }
  const title = unit === 'month' ? start.toFormat('LLLL yyyy') : unit === 'day' ? start.toFormat('ccc, LLL d, yyyy')
    : start.toFormat('LLL d') + ' – ' + end.minus({ days: 1 }).toFormat('LLL d, yyyy')
  return { cells, period, title, previous, next, untimed, columns, offset: unit === 'month' ? start.weekday - 1 : 0,
    peak: Math.max(...cells.map(c => c.tokens)), unit, zone }
}

export type UsageCalendar = ReturnType<typeof usageCalendar>
