import { AgentMuxError, parseContextRange, type ContextRange, type ContextSignal, type ContextSource } from '@agentmux/core'

// Keep the native whole-second window across restarts, including the exact
// millisecond cut for a backfill or the start of a live watch. An absent page means exhausted.
type Window = { start: number; end: number; range?: ContextRange; liveFrom?: number; newestFirst?: true; review?: number }
const reviewSeconds = 120
const reviewItems = 10
type Progress = { page?: string | null; probe?: string; count?: number }
type Cursor = Window & Progress
const encode = ({ accountId, channelId }: ContextSource, window: Cursor) =>
  JSON.stringify({ accountId, channelId, ...window })
const validToken = (value: unknown): value is string =>
  typeof value === 'string' && !!value.trim() && value.length <= 16384 && !/[\0-\x1f\x7f]/u.test(value)
function invalid(source: ContextSource): never {
  throw new AgentMuxError('The message page is unconfirmed. Retry the original window.', source.adapterId.toUpperCase() + '_CONTEXT_PAGE_INVALID')
}

function backfill(input: ContextRange) {
  const range = parseContextRange(input, 'INVALID_CONTROL_REQUEST')
  return { start: Math.floor(range.from / 1000), end: Math.ceil(range.to / 1000), range }
}

function restore(source: ContextSource, cursor: string | null, preferLatest = false): Cursor {
  const now = Math.floor(Date.now() / 1000)
  if (cursor === null) return { start: now - 7 * 86400, end: now }
  let saved: Cursor & Pick<ContextSource, 'accountId' | 'channelId'>
  try { saved = JSON.parse(cursor) } catch { return invalid(source) }
  if (saved?.accountId !== source.accountId || saved.channelId !== source.channelId) return invalid(source)
  const { start, end, page, probe = page, count = 1 } = saved
  const bounds: Window = saved.range === undefined ? { start, end } : backfill(saved.range)
  if (saved.liveFrom !== undefined) {
    if (saved.range !== undefined || !Number.isSafeInteger(saved.liveFrom) ||
        Math.floor(saved.liveFrom / 1000) !== start) return invalid(source)
    bounds.liveFrom = saved.liveFrom
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= end ||
      start !== bounds.start || end !== bounds.end) return invalid(source)
  if (saved.newestFirst !== undefined) {
    if (saved.newestFirst !== true || saved.range) return invalid(source)
    bounds.newestFirst = true
  }
  if (saved.review !== undefined) {
    if (!bounds.newestFirst || !Number.isSafeInteger(saved.review) ||
        saved.review < Math.max(start, end - reviewSeconds) || saved.review >= end) return invalid(source)
    bounds.review = saved.review
  }
  if (page === null) return bounds
  if (page !== undefined) {
    if (!validToken(page) || !validToken(probe) || !Number.isSafeInteger(count) || count < 1) return invalid(source)
    return { ...bounds, page, probe, count }
  }
  // A backfill must never turn into a live read. For live reads revisit
  // the boundary second; the store deduplicates by source and native ID.
  if (saved.range) return invalid(source)
  // A watch opened during its first second may still be within that second.
  // Revisit it with the original millisecond cut, even on immediate retries.
  if (bounds.liveFrom !== undefined && end === start + 1 && now >= start)
    return { start, end: Math.max(now, end), liveFrom: bounds.liveFrom }
  if (now < end) return invalid(source)
  const from = preferLatest && bounds.review !== undefined ? bounds.review : end - 1
  return { start: from, end: now, ...(from === start && bounds.liveFrom !== undefined && { liveFrom: bounds.liveFrom }) }
}

export function openLiveWindow(source: ContextSource, from: number) {
  const now = Date.now()
  if (!Number.isSafeInteger(from) || from < 0 || from > now) return invalid(source)
  const start = Math.floor(from / 1000)
  return encode(source, { start, end: Math.max(start + 1, Math.floor(now / 1000)), liveFrom: from, page: null })
}

export function openHistoryWindow(source: ContextSource, cursor: string | null, input?: ContextRange) {
  const { start, end, range, liveFrom, newestFirst }: Window = input === undefined ? restore(source, cursor) : backfill(input)
  return encode(source, { start, end, ...(range && { range }), ...(liveFrom !== undefined && { liveFrom }),
    ...(newestFirst && { newestFirst }), page: null })
}

// One checkpoint per doubling interval detects long token cycles with
// bounded metadata, including after reopening the Host.
function advance(source: ContextSource, { page, probe, count = 0 }: Progress, next: string) {
  if (!validToken(next) || next === page || next === probe) return invalid(source)
  return { page: next, count: count + 1, probe: !probe || (count & (count + 1)) === 0 ? next : probe }
}

/** Topics have no native date filter. A topic cursor cannot open a chat
 * window, another account's copy of this thread or a different topic. */
export function topicHistory(source: ContextSource, threadId: string, cursor: string | null) {
  const { adapterId, accountId, channelId } = source
  const scope = { adapterId, accountId, channelId, threadId }
  let progress: Progress = {}
  if (cursor !== null) {
    let saved: typeof scope & Progress
    try { saved = JSON.parse(cursor) } catch { return invalid(source) }
    if (saved?.adapterId !== adapterId || saved.accountId !== accountId || saved.channelId !== channelId ||
        saved.threadId !== threadId || !validToken(saved.page) || !validToken(saved.probe) ||
        typeof saved.count !== 'number' || !Number.isSafeInteger(saved.count) || saved.count < 1) return invalid(source)
    progress = saved
  }
  return {
    page: progress.page,
    result(events: ContextSignal[], next: string | undefined) {
      const checkpoint = next === undefined ? scope : { ...scope, ...advance(source, progress, next) }
      return { events, cursor: JSON.stringify(checkpoint), more: next !== undefined }
    }
  }
}

// Use only the newest page to bound the next overlap. A whole second is the smallest
// portable unit. Exclude ties at the budget boundary rather than replaying a busy page.
function reviewStart(end: number, events: ContextSignal[], more: boolean) {
  const seconds = events.map(event => Math.floor(event.at / 1000)).sort((a, b) => b - a)
  if (!seconds.length) return
  // The last second of an incomplete page may continue on every following page.
  const floor = seconds.at(-1)! + Number(more)
  const from = Math.max(end - reviewSeconds, floor, seconds.length > reviewItems ? seconds[reviewItems]! + 1 : 0)
  if (from < end - 1 && seconds[0]! >= from) return from
}

export function historyWindow(source: ContextSource, cursor: string | null, end: 'inclusive-second' | 'exclusive', preferLatest = false) {
  const progress = restore(source, cursor, preferLatest)
  const { page, probe: _, count: __, ...window } = progress
  // Older tokens used the original ordering. Never change it while following a page.
  if (!page && !window.range && preferLatest) window.newestFirst = true
  return {
    ...window, page,
    result(items: ContextSignal[], next: string | undefined) {
      const range = window.range
      // Live checkpoints advance only after every item matches the frozen
      // native window. A manual backfill trims the requested millisecond cut.
      const until = (window.end + Number(end === 'inclusive-second')) * 1000
      if (!range && items.some(({ at }) => at < window.start * 1000 || at >= until)) return invalid(source)
      const events = range ? items.filter(({ at }) => at >= range.from && at < range.to) :
        window.liveFrom === undefined ? items : items.filter(({ at }) => at >= window.liveFrom!)
      if (window.newestFirst && !page) {
        const review = reviewStart(window.end, events, next !== undefined)
        if (review !== undefined) window.review = review
      }
      if (next === undefined) return { events, cursor: encode(source, window), more: false }
      const saved = { ...window, ...advance(source, progress, next) }
      return { events, cursor: encode(source, saved), more: true }
    }
  }
}
