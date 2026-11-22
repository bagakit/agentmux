import type { ScheduleHistoryEntry, ScheduleHistoryGroup } from '@agentmux/core/schedule-rpc'
import type { ContinuousProgressLoop } from '@agentmux/core/continuous-progress-scheduler'
import { scheduleForecastCount, supportsScheduleOccurrenceOverrides, type ScheduleOccurrence, type ScheduleOccurrenceWindow } from '@agentmux/core/schedule-calendar'
import { DateTime } from 'luxon'

const deliveryLabels: Record<ScheduleHistoryEntry['delivery'], string> = {
  'terminal-confirmed': 'Sent to terminal', 'native-admitted': 'Input accepted', 'not-applied': 'Not sent', unconfirmed: 'Delivery unconfirmed',
}
const nativeLabels = { completed: 'Agent turn completed', failed: 'Agent turn failed', interrupted: 'Agent turn interrupted' } as const
export const deliveryLabel = (delivery: ScheduleHistoryEntry['delivery']) => deliveryLabels[delivery]
export const turnLabel = (state: ScheduleHistoryGroup['nativeState']) => state === 'unknown' || state === 'unsupported' ? undefined : nativeLabels[state]
export const needsAttention = (group: Pick<ScheduleHistoryGroup, 'nativeState' | 'delivery'>) =>
  group.nativeState === 'failed' || group.nativeState === 'interrupted' || group.delivery === 'not-applied' || group.delivery === 'unconfirmed'

export type CalendarSchedule = { record: ContinuousProgressLoop; discussion?: string | undefined }

export function calendarDayWindow(date: DateTime): ScheduleOccurrenceWindow {
  return { from: date.startOf('day').toMillis(), to: date.plus({ days: 1 }).startOf('day').toMillis() }
}

/** Civil hour boundaries use the browser's zone. A folded hour shares one bucket;
 * a skipped hour has no bucket. The interval counts still use absolute time. */
export function calendarHourWindows(date: DateTime): ReadonlyMap<number, ScheduleOccurrenceWindow> {
  const starts: { hour: number; at: number }[] = []
  for (let hour = 0; hour < 24; hour++) {
    const time = DateTime.fromObject({ year: date.year, month: date.month, day: date.day, hour }, { zone: date.zone })
    if (!time.isValid || time.hour !== hour) continue
    starts.push({ hour, at: Math.min(...time.getPossibleOffsets().map(candidate => candidate.toMillis())) })
  }
  const { to } = calendarDayWindow(date)
  return new Map(starts.map(({ hour, at }, index) => [hour, { from: at, to: starts[index + 1]?.at ?? to }]))
}

export function calendarScheduleGroups(items: readonly ScheduleOccurrence[], records: ReadonlyMap<string, CalendarSchedule>, now: number) {
  const groups = new Map<string, { record: ContinuousProgressLoop; firstPlannedAt?: number; planned: number; accepted?: ScheduleOccurrence; due?: ScheduleOccurrence; skipped?: ScheduleOccurrence }>()
  for (const item of items) {
    const saved = records.get(item.scheduleId)
    if (!saved) continue
    const group = groups.get(item.scheduleId) ?? { record: saved.record, planned: 0 }
    const forecast = scheduleForecastCount(item, saved.record, now)
    if (forecast && group.firstPlannedAt === undefined) group.firstPlannedAt = item.at
    group.planned += forecast
    if (item.kind === 'skipped') group.skipped ??= item
    if (item.kind === 'last-accepted') group.accepted = item
    if (item.kind === 'next-due') group.due = item
    groups.set(item.scheduleId, group)
  }
  return [...groups.values()]
}

export type CalendarCellLine = { record: ContinuousProgressLoop; at: number; text: string; attention?: boolean; recorded?: number; lastAt?: number; originalLabel?: string | null; planned?: number }

export function calendarPlanStatus(item: ScheduleOccurrence, due: string | undefined, planned = 'Planned'): string {
  if (item.kind === 'last-accepted') return 'Input accepted'
  if (item.kind === 'skipped') return 'Skipped this time'
  const state = due && due !== 'Active' ? due : undefined
  if (item.originalAt !== undefined) return state ? state + ' · Rescheduled' : 'Rescheduled'
  return state ?? planned
}

export function editableCalendarOccurrence(item: ScheduleOccurrence | undefined, record: ContinuousProgressLoop, now: number): number | undefined {
  if (!item || record.status === 'stopped' || !record.revision || !supportsScheduleOccurrenceOverrides(record) ||
      item.at <= now || item.kind === 'last-accepted' || (item.repeat?.count ?? 1) > 1 ||
      record.pendingCompletion && item.at === record.nextCheckAt) return undefined
  return item.originalAt ?? item.at
}

export type CalendarForecastGroup = ReturnType<typeof calendarScheduleGroups>[number]
export type CalendarReceiptRow = {
  buckets: ReadonlyMap<number, ScheduleHistoryGroup[]>
  publications: ReadonlyMap<number, { count: number; firstAt: number; lastAt: number }>
}

export function calendarCellContribution(record: ContinuousProgressLoop, at: number, receipt: CalendarReceiptRow | undefined,
  forecast: CalendarForecastGroup | undefined, dueLabel: (record: ContinuousProgressLoop) => string): CalendarCellLine[] {
  const lines: CalendarCellLine[] = []
  const publication = receipt?.publications.get(at)
  if (publication)
    lines.push({ record, at: publication.firstAt, lastAt: publication.lastAt, recorded: publication.count, text: 'Assignment published' })
  const byStatus = new Map<string, CalendarCellLine>()
  for (const group of receipt?.buckets.get(at) ?? []) {
    const text = turnLabel(group.nativeState) ?? deliveryLabel(group.delivery)
    const existing = byStatus.get(text)
    if (existing) {
      if (existing.originalLabel !== group.originalLabel) existing.originalLabel = null
      existing.recorded = existing.recorded! + group.count
      existing.at = Math.min(existing.at, group.firstAt)
      existing.lastAt = Math.max(existing.lastAt!, group.lastAt)
    } else byStatus.set(text, { record, at: group.firstAt, lastAt: group.lastAt, originalLabel: group.originalLabel,
      recorded: group.count, attention: needsAttention(group), text })
  }
  lines.push(...byStatus.values())
  if (!forecast) return lines
  const { accepted, planned, due, firstPlannedAt, skipped } = forecast
  if (skipped) lines.push({ record, at: skipped.at, text: 'Skipped this time' })
  const hasReceipt = Boolean(publication || byStatus.size)
  if (accepted && !hasReceipt) lines.push({ record, at: accepted.at,
    text: record.lastMotePublication?.occurrenceAt === accepted.at ? 'Assignment published' : 'Input accepted', recorded: 1 })
  if (planned && firstPlannedAt !== undefined) lines.push({ record, at: firstPlannedAt, text: 'planned', planned })
  else if (!accepted && due && !hasReceipt) lines.push({ record, at: due.at, text: dueLabel(record) })
  return lines
}

export function compareCalendarLines(a: CalendarCellLine, b: CalendarCellLine) {
  return Number(!!b.attention) - Number(!!a.attention) || a.at - b.at || a.record.loopId.localeCompare(b.record.loopId)
}
