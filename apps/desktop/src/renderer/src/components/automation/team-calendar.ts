import { automationRuleKey, type Row } from '@agentmux/automation'
import { sliceScheduleOccurrences, type ScheduleOccurrence } from '@agentmux/core/schedule-calendar'
import type { DateTime } from 'luxon'
import { calendarDayWindow } from '../../lib/calendar-windows'

type Window = { from: number; to: number }
type Bucket = Window & { key: string }
export type TeamItem = { row: Row; slot: ScheduleOccurrence; key: string }
export type CalendarBucket = { items: TeamItem[]; planned: number }
export type Layers = { mote: boolean; agent: boolean; original: boolean; heartbeat: boolean }

function visible(row: Row, layers: Layers) {
  if (row.origin === 'heartbeat') return layers.heartbeat && layers.mote
  return row.target.kind === 'mote' ? layers.mote : row.target.kind === 'agent' ? layers.agent : layers.original
}

function firstBucket(buckets: readonly Bucket[], at: number) {
  let low = 0, high = buckets.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (buckets[mid]!.to <= at) low = mid + 1
    else high = mid
  }
  return low
}

/** Visit only intersecting civil buckets. A one-minute rule stays one range per bucket. */
function distribute(buckets: readonly Bucket[], rows: readonly Row[], now: number) {
  const result = new Map<string, CalendarBucket>()
  for (const row of rows) {
    const id = automationRuleKey(row.ref)
    for (const item of row.occurrences ?? []) {
      if (item.kind === 'next-due' && row.state !== 'active' && !row.inputUnconfirmed) continue
      if (item.kind === 'skipped' && row.state === 'stopped' && item.at > now) continue
      // A stale estimate is never a receipt or an observed deadline. Trim a
      // compact series as the display clock ticks, without expanding its past.
      const earliest = item.kind === 'projected' ? Math.max(now, item.at) : item.at
      const end = item.at + (item.repeat ? item.repeat.everyMs * (item.repeat.count - 1) : 0)
      if (earliest > end) continue
      for (let i = firstBucket(buckets, earliest); i < buckets.length; i++) {
        const bucket = buckets[i]!
        if (bucket.from > end) break
        const slot = item.repeat ? sliceScheduleOccurrences([item], { from: Math.max(bucket.from, earliest), to: bucket.to })[0] : item
        if (!slot) continue
        const group = result.get(bucket.key) ?? { items: [], planned: 0 }
        group.items.push({ row, slot, key: JSON.stringify([id, slot.at, slot.kind]) })
        if (slot.kind === 'projected' || (slot.kind === 'next-due' && !row.forecastBlocked && slot.at >= now))
          group.planned += slot.repeat?.count ?? 1
        result.set(bucket.key, group)
      }
    }
  }
  for (const group of result.values()) group.items.sort((a, b) => a.slot.at - b.slot.at)
  return result
}

export function teamCalendar(rows: readonly Row[], dates: readonly DateTime[], hours: ReadonlyMap<string, Window>,
  layers: Layers, now: number, explicitHeartbeat = false) {
  const schedules: Row[] = [], missing = new Set<string>()
  const checks: Row[] = []
  let events = 0, heartbeats = 0, hidden = 0
  for (const row of rows) {
    if (row.ref.kind === 'event') {
      events++
    } else if (row.ref.kind === 'schedule') {
      if (row.origin === 'heartbeat') heartbeats++
      if (!(explicitHeartbeat && row.origin === 'heartbeat') && !visible(row, layers)) { hidden++; continue }
      if (!row.occurrences) missing.add(row.ref.hostId)
      else schedules.push(row)
    } else if ((row.ref.kind === 'progress' || row.ref.kind === 'legacy') && row.state === 'active' &&
        row.nextEligibleAt !== undefined && visible(row, layers)) checks.push(row)
  }
  checks.sort((a, b) => a.nextEligibleAt! - b.nextEligibleAt!)
  const days = distribute(dates.map(date => ({ key: date.toISODate()!, ...calendarDayWindow(date) })), schedules, now)
  const hourly = hours.size ? distribute(Array.from(hours, ([key, range]) => ({ key, ...range })), schedules, now) : new Map<string, CalendarBucket>()
  return { days, hourly, missing, checks, events, heartbeats, hidden }
}

export function occurrenceStatus({ row, slot }: Pick<TeamItem, 'row' | 'slot'>, now: number) {
  if (slot.kind === 'last-accepted' && row.assignment)
    return row.assignment.publishedAt === slot.at ? 'Assignment published' : 'Publication unconfirmed'
  if (slot.kind === 'last-accepted') return 'Input accepted'
  if (slot.kind === 'skipped') return 'Skipped'
  if (row.forecastBlocked) return 'Unconfirmed'
  if (slot.at < now) return 'Due · check receipt'
  if (slot.originalAt !== undefined) return 'Moved'
  return slot.kind === 'next-due' ? 'Next due' : 'Planned'
}
