import { scheduleOriginalAt, schedulePromptRevisions, type SchedulePromptSelection } from './continuous-progress-definition.js'
import { AgentMuxError } from './errors.js'
import { DateTime } from 'luxon'
import { latestIntervalOccurrence, nextIntervalOccurrence } from '@agentmux/cadence'
import { isAgentSchedule, type ContinuousProgressLoop } from './continuous-progress-scheduler.js'
import { parseAgentScheduleCalendar, type AgentScheduleCalendar } from './agent-schedule.js'

/** The sole civil-time calculator. Luxon handles IANA offsets; round-trip guards its gap normalization. */
function occurrence(rule: AgentScheduleCalendar, date: DateTime): number | null {
  if (!date.isValid) return null
  const [hour, minute] = rule.time.split(':').map(Number)
  const civil = DateTime.fromObject({ year: date.year, month: date.month, day: date.day, hour, minute }, { zone: rule.timezone })
  if (!civil.isValid || civil.year !== date.year || civil.month !== date.month || civil.day !== date.day || civil.hour !== hour || civil.minute !== minute) return null
  const offsets = civil.getPossibleOffsets().sort((a, b) => a.toMillis() - b.toMillis())
  return (rule.policies.fold === 'earlier' ? offsets[0]! : offsets.at(-1)!).toMillis()
}
const periods = {
  daily: ['day', 'days'], weekly: ['week', 'weeks'], monthly: ['month', 'months'], yearly: ['year', 'years']
} as const

function localDate(at: number, zone: string) {
  const wall = DateTime.fromMillis(at, { zone })
  return wall.isValid ? DateTime.utc(wall.year, wall.month, wall.day) : wall
}

/** Iterate civil dates without normalizing away a date that the target zone skipped. */
function* civilDates(rule: AgentScheduleCalendar & { kind: Exclude<AgentScheduleCalendar['kind'], 'once'> }, start: DateTime, direction: 1 | -1) {
  const [unit, step] = periods[rule.kind]
  for (let period = start.startOf(unit); period.isValid; period = period.plus({ [step]: direction })) {
    if (rule.kind === 'weekly') yield period.plus({ days: rule.weekday! - 1 })
    else if (rule.kind === 'monthly' || rule.kind === 'yearly') {
      const month = rule.kind === 'yearly' ? period.set({ month: rule.month! }) : period
      yield month.set({ day: Math.min(rule.day!, month.daysInMonth!) })
    } else yield period
  }
}

/** At most one latest overdue occurrence is handled; successful sends advance from current civil time. */
export function nextCalendarOccurrence(input: AgentScheduleCalendar, after: number): number | null {
  return calendarOccurrencesAfter(input, after).next().value ?? null
}

/** The scheduler takes the first instant. A projection walks the same civil dates
 * without revalidating the timezone and restarting the rule at every instant. */
function* calendarOccurrencesAfter(input: AgentScheduleCalendar, after: number) {
  const rule = parseAgentScheduleCalendar(input)
  if (rule.kind === 'once') {
    const due = occurrence(rule, DateTime.fromISO(rule.date!, { zone: 'UTC' }))
    if (due !== null && due > after) yield due
    return
  }
  for (const date of civilDates({ ...rule, kind: rule.kind }, localDate(after, rule.timezone), 1)) {
    const due = occurrence(rule, date)
    if (due !== null && due > after) yield due
  }
}

export function latestCalendarOccurrence(input: AgentScheduleCalendar, due: number, now: number): number {
  const rule = parseAgentScheduleCalendar(input)
  if (rule.kind === 'once' || due > now) return due
  const earliest = localDate(due, rule.timezone).toMillis()
  for (const date of civilDates({ ...rule, kind: rule.kind }, localDate(now, rule.timezone), -1)) {
    if (date.toMillis() < earliest) break
    const value = occurrence(rule, date)
    if (value !== null && value <= now) return Math.max(due, value)
  }
  return due
}

export { latestIntervalOccurrence, nextIntervalOccurrence } from '@agentmux/cadence'

export function supportsScheduleOccurrenceOverrides(record: Readonly<ContinuousProgressLoop>): boolean {
  return (record.everyMs !== undefined || record.calendar !== undefined && record.calendar.kind !== 'once') &&
    !record.managedSource && !record.checkIn
}

function regularScheduleAt(record: Readonly<ContinuousProgressLoop>, boundary: number, direction: 1 | -1): number | null {
  const anchor = record.occurrenceOverrides?.anchorAt ?? record.nextCheckAt
  if (direction < 0 && boundary < anchor) return null
  if (record.everyMs !== undefined) {
    const position = (Math.max(anchor, boundary) - anchor) / record.everyMs
    const delta = direction > 0 ? Math.ceil(position) : Math.floor(position)
    const result = anchor + delta * record.everyMs
    return Number.isSafeInteger(result) && Number.isFinite(new Date(result).getTime()) ? result : null
  }
  const calendar = record.calendar!
  return direction > 0 ? nextCalendarOccurrence(calendar, Math.max(anchor, boundary) - 1)
    : latestCalendarOccurrence(calendar, anchor, boundary)
}

export function nextRegularScheduleOccurrence(record: Readonly<ContinuousProgressLoop>, boundary: number): number | null {
  return regularScheduleAt(record, boundary, 1)
}

export function isRegularScheduleOccurrence(record: Readonly<ContinuousProgressLoop>, at: number): boolean {
  return regularScheduleAt(record, at, 1) === at
}

export type SchedulePromptTarget = { scope?: SchedulePromptSelection['scope']; originalAt?: number }

/** Capture the implicit slot before asynchronous work, without changing the caller's operation digest. */
export function pinSchedulePromptTarget(record: ContinuousProgressLoop, request: SchedulePromptTarget): SchedulePromptTarget {
  if (request.scope === 'future' || request.scope === 'all' || request.originalAt !== undefined) return request
  return { scope: 'single', originalAt: scheduleOriginalAt(record, record.nextCheckAt) }
}

/** Validate at preparation and again at publication against the current clock and claim. */
export function schedulePromptSelection(record: ContinuousProgressLoop, request: SchedulePromptTarget, now: number): SchedulePromptSelection {
  const { scope = 'single' } = request
  const cutoff = Math.max(now, record.lastOccurrenceAt ?? -1)
  const edits = record.occurrenceOverrides?.entries
  const originalAt = request.originalAt ?? scheduleOriginalAt(record, record.nextCheckAt)
  const moved = edits?.find(edit => edit.originalAt === originalAt)
  const effective = moved ? moved.at : originalAt
  const repeating = supportsScheduleOccurrenceOverrides(record)
  const needsSlot = scope === 'single' || request.originalAt !== undefined || !repeating
  if (needsSlot && (effective === null || effective <= cutoff || effective < record.nextCheckAt ||
      record.pendingCompletion && effective === record.nextCheckAt ||
      !moved && (repeating ? !isRegularScheduleOccurrence(record, originalAt) ||
        scheduleOccurrenceTimeReserved(record, originalAt, originalAt) : originalAt !== record.nextCheckAt)))
    throw new AgentMuxError('Choose an unclaimed future occurrence by its original time. Due occurrences are read-only.', 'SCHEDULE_OCCURRENCE_UNAVAILABLE')
  if (scope === 'single') return { scope, originalAt }
  if (scope === 'all') return { scope }
  const day = DateTime.fromMillis(request.originalAt === undefined ? now : effective!, { zone: record.calendar?.timezone ?? 'UTC' })
  return { scope, from: Math.max(0, day.startOf('day').toMillis()) }
}

/** A changed occurrence keeps both its identity and any new effective time. */
export function scheduleOccurrenceTimeReserved(record: Readonly<ContinuousProgressLoop>, originalAt: number, at: number): boolean {
  return record.occurrenceOverrides?.entries.some(edit => edit.originalAt !== originalAt && (edit.originalAt === at || edit.at === at)) ?? false
}

function reservedTimes(entries: NonNullable<ContinuousProgressLoop['occurrenceOverrides']>['entries']): Set<number> {
  const times = new Set<number>()
  for (const { originalAt, at } of entries) {
    times.add(originalAt)
    if (at !== null) times.add(at)
  }
  return times
}

/** The occurrence cursor and any calendar forecast use the same sparse edits. */
export function editedScheduleOccurrence(record: Readonly<ContinuousProgressLoop>, boundary: number, direction: 1 | -1): number | null {
  const entries = record.occurrenceOverrides!.entries
  const adjusted = reservedTimes(entries)
  let regular = regularScheduleAt(record, boundary, direction)
  while (regular !== null && adjusted.has(regular)) regular = regularScheduleAt(record, regular + direction, direction)
  for (const { at } of entries) {
    if (at !== null && (at - boundary) * direction >= 0 && (regular === null || (regular - at) * direction > 0)) regular = at
  }
  return regular
}


/** The scheduler and interval edits must agree on the single eligible overdue occurrence. */
export function latestScheduleOccurrence(record: ContinuousProgressLoop, now: number): number {
  const due = record.nextCheckAt
  if (record.occurrenceOverrides) return Math.max(due, editedScheduleOccurrence(record, now, -1) ?? due)
  if (record.calendar) return latestCalendarOccurrence(record.calendar, due, now)
  return record.everyMs === undefined ? due : latestIntervalOccurrence(due, now, record.everyMs)
}

export function nextScheduleOccurrence(record: ContinuousProgressLoop, occurrenceAt: number, now: number): number | null {
  if (record.occurrenceOverrides) return editedScheduleOccurrence(record, Math.max(occurrenceAt, now) + 1, 1)
  if (record.calendar) return nextCalendarOccurrence(record.calendar, Math.max(occurrenceAt, now))
  return record.everyMs === undefined ? null : nextIntervalOccurrence(occurrenceAt, now, record.everyMs)
}

/** Change only the cadence. Keep prior moves, skips, due work and individually edited slots. */
export function scheduleIntervalChange(record: ContinuousProgressLoop, everyMs: number, now: number):
  Pick<ContinuousProgressLoop, 'everyMs' | 'occurrenceOverrides'> {
  if (record.everyMs === undefined) throw new AgentMuxError('Only an interval arrangement can change interval.', 'SCHEDULE_CANCELLED')
  const overrides = record.occurrenceOverrides
  if (everyMs === record.everyMs || !supportsScheduleOccurrenceOverrides(record)) return { everyMs }
  const cutoff = Math.max(now, record.lastOccurrenceAt ?? -1)
  let anchorAt = overrides ? nextRegularScheduleOccurrence(record, record.nextCheckAt) ?? overrides.anchorAt : record.nextCheckAt
  const entries = [...(overrides?.entries ?? [])]
  const reserved = reservedTimes(entries)
  function retain(at: number) {
    if (reserved.has(at)) return
    entries.push({ originalAt: at, at })
    reserved.add(at)
  }
  if (anchorAt <= cutoff) {
    const next = nextIntervalOccurrence(anchorAt, cutoff, everyMs)
    if (next === null) throw new AgentMuxError('The new interval has no representable future time.', 'SCHEDULE_NO_FUTURE_OCCURRENCE')
    anchorAt = next
    retain(record.nextCheckAt)
    retain(latestScheduleOccurrence(record, cutoff))
  }
  for (const { originalAt } of schedulePromptRevisions(record)) {
    if (originalAt !== undefined && originalAt > cutoff &&
        (originalAt < anchorAt || (originalAt - anchorAt) % everyMs !== 0)) retain(originalAt)
  }
  return entries.length || overrides ? { everyMs, occurrenceOverrides: { entries, anchorAt } } : { everyMs }
}

export type ScheduleOccurrenceWindow = Readonly<{ from: number; to: number }>
/** A display reference to the original record, never an input claim or mutation receipt. */
export type ScheduleOccurrence = Readonly<{
  scheduleId: string
  revision?: number
  at: number
  kind: 'next-due' | 'projected' | 'last-accepted' | 'skipped'
  /** Original rule slot retained when this particular occurrence is moved. */
  originalAt?: number
  /** For a projected interval, at is the first time and count includes it. */
  repeat?: Readonly<{ everyMs: number; count: number }>
}>

function assertOccurrenceWindow(window: ScheduleOccurrenceWindow, now = window.from) {
  if (![window.from, window.to, now].every(value => Number.isSafeInteger(value) && Number.isFinite(new Date(value).getTime())) || window.to < window.from) {
    throw new RangeError('Schedule projection requires a finite half-open UTC window and an explicit clock.')
  }
}

/** Intersect compact recurrences with a visible subrange without allocating each occurrence. */
export function sliceScheduleOccurrences(items: readonly ScheduleOccurrence[], window: ScheduleOccurrenceWindow): ScheduleOccurrence[] {
  assertOccurrenceWindow(window)
  const result: ScheduleOccurrence[] = []
  for (const item of items) {
    if (!item.repeat) {
      if (item.at >= window.from && item.at < window.to) result.push(item)
      continue
    }
    const { everyMs, count } = item.repeat
    const start = Math.max(0, Math.ceil((window.from - item.at) / everyMs))
    const end = Math.min(count, Math.ceil((window.to - item.at) / everyMs))
    if (start < end) result.push({ ...item, at: item.at + start * everyMs, repeat: { everyMs, count: end - start } })
  }
  return result.sort(compareOccurrences)
}

const compareOccurrences = (a: ScheduleOccurrence, b: ScheduleOccurrence) => a.at - b.at || a.scheduleId.localeCompare(b.scheduleId)
export const canForecastSchedule = (record: Readonly<ContinuousProgressLoop>) => record.status === 'active' && record.lastOutcome !== 'unknown' && !record.pendingCompletion

/** Dates already due or accepted are displayed separately from future estimates. */
export function scheduleForecastCount(item: ScheduleOccurrence, record: Readonly<ContinuousProgressLoop>, now: number): number {
  return item.kind === 'projected' ? item.repeat?.count ?? 1
    : item.kind === 'next-due' && item.at >= now && canForecastSchedule(record) ? 1 : 0
}

/** Read-only visible-window projection. Actual deadlines and accepted occurrences keep
 * their original timestamps; future rule estimates never change schedule eligibility. */
export function projectScheduleOccurrences(records: readonly Readonly<ContinuousProgressLoop>[], window: ScheduleOccurrenceWindow, now: number): readonly ScheduleOccurrence[] {
  assertOccurrenceWindow(window, now)
  const projected = new Map<string, ScheduleOccurrence>()
  const add = (record: Readonly<ContinuousProgressLoop>, at: number, kind: ScheduleOccurrence['kind'], repeat?: ScheduleOccurrence['repeat'], originalAt?: number) => {
    if (at < window.from || at >= window.to) return
    const key = JSON.stringify([record.loopId, at]), previous = projected.get(key)
    if (previous?.kind === 'last-accepted' || previous && kind === 'projected') return
    projected.set(key, { scheduleId: record.loopId, ...(record.revision === undefined ? {} : { revision: record.revision }), at, kind, ...(repeat ? { repeat } : {}), ...(originalAt === undefined ? {} : { originalAt }) })
  }
  for (const record of records) {
    if (!isAgentSchedule(record)) continue
    const edits = record.occurrenceOverrides?.entries ?? []
    const original = scheduleOriginalAt(record, record.nextCheckAt)
    add(record, record.nextCheckAt, 'next-due', undefined, original === record.nextCheckAt ? undefined : original)
    for (const edit of edits) if (edit.at === null) add(record, edit.originalAt, 'skipped')
    // This is the plan's timestamp of the last Host-accepted input, not its actual
    // delivery wall clock, a completed Agent task or a replay of all past occurrences.
    if (record.lastOccurrenceAt !== undefined) {
      const at = record.lastOccurrenceAt, originalAt = scheduleOriginalAt(record, at)
      add(record, at, 'last-accepted', undefined, originalAt === at ? undefined : originalAt)
    }
    if (!canForecastSchedule(record)) continue
    const after = Math.max(now, record.nextCheckAt + 1, window.from)
    const originalSlots = reservedTimes(edits)
    for (const edit of edits) if (edit.at !== null && edit.at >= after)
      add(record, edit.at, 'projected', undefined, edit.originalAt === edit.at ? undefined : edit.originalAt)
    if (record.everyMs !== undefined) {
      const everyMs = record.everyMs
      let first = regularScheduleAt(record, Math.max(after, (record.lastOccurrenceAt ?? -Infinity) + 1), 1)
      if (first === null || first >= window.to) continue
      const removed = [...originalSlots].filter(at => at >= first! && at < window.to && (at - first!) % everyMs === 0).sort((a, b) => a - b)
      for (const at of [...removed, window.to]) {
        const count = Math.ceil((at - first) / everyMs)
        if (count > 0) add(record, first, 'projected', { everyMs, count })
        first = at + everyMs
      }
      continue
    }
    if (!record.calendar || record.calendar.kind === 'once') continue
    const cursor = Math.max(now, record.nextCheckAt, window.from - 1, (record.occurrenceOverrides?.anchorAt ?? -Infinity) - 1)
    if (cursor >= window.to) continue
    for (const next of calendarOccurrencesAfter(record.calendar, cursor)) {
      if (next >= window.to) break
      if (!originalSlots.has(next)) add(record, next, 'projected')
    }
  }
  return [...projected.values()].sort(compareOccurrences)
}
