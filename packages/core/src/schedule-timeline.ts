import { AgentMuxError } from './errors.js'
import { isNoteJournalDay } from './note-format-metadata.js'
import { rpcRecord } from './rpc-data.js'
import { MAX_TIMELINE_OBSERVATIONS, parseScheduleOccurrenceReference, parseTimelineObservation,
  type ScheduleOccurrenceReference, type TimelineObservation } from './schedule-result.js'

export type TimelineQuery = { scheduleId?: string; from?: string; to?: string; cursor?: string; limit?: number }
export type TimelineEntry = TimelineObservation & { reference: ScheduleOccurrenceReference; publishedAt: number; index: number }
export type TimelinePage = { entries: TimelineEntry[]; nextCursor?: string }
export const timelinePageSize = (query: TimelineQuery) => query.limit ?? 20

/** A position, never an access grant. Scope and snapshot are checked on each read. */
export function decodeTimelineCursor(value: unknown) {
  if (typeof value !== 'string') return
  const parts = /^([a-f0-9]{64}):(\d{4}-\d{2}-\d{2}):([1-9]\d{0,15}):([1-9]\d{0,15})$/u.exec(value)
  if (!parts || !isNoteJournalDay(parts[2])) return
  const after = Number(parts[3]), through = Number(parts[4])
  if (Number.isSafeInteger(after) && Number.isSafeInteger(through) && after <= through)
    return { scope: parts[1]!, day: parts[2], after, through }
}

export function parseTimelineQuery(value: unknown): TimelineQuery {
  const p = rpcRecord(value, ['scheduleId', 'from', 'to', 'cursor', 'limit'])
  if (p.scheduleId !== undefined && (typeof p.scheduleId !== 'string' || !p.scheduleId.trim() || p.scheduleId.includes('\0') || p.scheduleId.length > 4096) ||
      p.from !== undefined && !isNoteJournalDay(p.from) || p.to !== undefined && !isNoteJournalDay(p.to) ||
      typeof p.from === 'string' && typeof p.to === 'string' && p.from > p.to ||
      p.limit !== undefined && (!Number.isSafeInteger(p.limit) || Number(p.limit) < 1 || Number(p.limit) > 50) ||
      p.cursor !== undefined && !decodeTimelineCursor(p.cursor))
    throw new AgentMuxError('Choose an inclusive journal day range, limit 1–50 and the original timeline cursor.', 'INVALID_CONTROL_REQUEST')
  return p as TimelineQuery
}

export function parseTimelinePage(value: unknown, query?: TimelineQuery): TimelinePage {
  const code = 'CONTROL_PROTOCOL_ERROR'
  function invalid(): never { throw new AgentMuxError('The timeline page does not match the original query.', code) }
  const p = rpcRecord(value, ['entries', 'nextCursor'], code)
  if (!Array.isArray(p.entries) || p.entries.length > (query ? timelinePageSize(query) : 50)) invalid()
  const start = decodeTimelineCursor(query?.cursor)
  let prior = start?.day
  const seen = new Set<string>()
  const entries = p.entries.map((entry): TimelineEntry => {
    const { reference, publishedAt, index, ...observation } = rpcRecord(entry, undefined, code)
    const item = parseTimelineObservation(observation, code)
    const ref = parseScheduleOccurrenceReference(reference, code)
    const key = JSON.stringify([ref, index])
    if (query?.scheduleId && query.scheduleId !== ref.scheduleId || query?.from && item.day < query.from ||
        query?.to && item.day > query.to || prior && prior < item.day || seen.has(key) ||
        typeof publishedAt !== 'number' || !Number.isSafeInteger(publishedAt) || publishedAt < 0 || publishedAt >= 8_640_000_000_000_000 ||
        typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0 || index >= MAX_TIMELINE_OBSERVATIONS) invalid()
    prior = item.day
    seen.add(key)
    return { ...item, reference: ref, publishedAt, index }
  })
  if (p.nextCursor === undefined) return { entries }
  const next = decodeTimelineCursor(p.nextCursor)
  if (!entries.length || !next || next.day !== prior || start && (next.scope !== start.scope ||
      next.through !== start.through || next.day === start.day && next.after >= start.after)) invalid()
  return { entries, nextCursor: p.nextCursor as string }
}
