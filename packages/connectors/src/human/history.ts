import { AgentMuxError, parseContextRange, type ContextRange, type ContextSignal, type ContextSource } from '@agentmux/core'

// Keep the native whole-second window across restarts, including the exact
// millisecond cut for an explicit backfill. An absent page means exhausted.
type Window = { start: number; end: number; range?: ContextRange }
type Cursor = Window & { page?: string | null; probe?: string; count?: number }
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

function restore(source: ContextSource, cursor: string | null): Cursor {
  const now = Math.floor(Date.now() / 1000)
  if (cursor === null) return { start: now - 86400, end: now }
  let saved: Cursor & Pick<ContextSource, 'accountId' | 'channelId'>
  try { saved = JSON.parse(cursor) } catch { return invalid(source) }
  if (saved?.accountId !== source.accountId || saved.channelId !== source.channelId) return invalid(source)
  const { start, end, page, probe = page, count = 1 } = saved
  const bounds = saved.range === undefined ? { start, end } : backfill(saved.range)
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= end ||
      start !== bounds.start || end !== bounds.end) return invalid(source)
  if (page === null) return bounds
  if (page !== undefined) {
    if (!validToken(page) || !validToken(probe) || !Number.isSafeInteger(count) || count < 1) return invalid(source)
    return { ...bounds, page, probe, count }
  }
  // A backfill must never turn into a live read. For live reads revisit
  // the boundary second; the store deduplicates by source and native ID.
  if (saved.range || now < end) return invalid(source)
  return { start: end - 1, end: now }
}

export function openHistoryWindow(source: ContextSource, cursor: string | null, input?: ContextRange) {
  const { start, end, range } = input === undefined ? restore(source, cursor) : backfill(input)
  return encode(source, { start, end, ...(range && { range }), page: null })
}

export function historyWindow(source: ContextSource, cursor: string | null, end: 'inclusive-second' | 'exclusive') {
  const { page, probe, count = 0, ...window } = restore(source, cursor)
  return {
    ...window, page,
    result(items: ContextSignal[], next: string | undefined) {
      const range = window.range
      // Live checkpoints advance only after every item matches the frozen
      // native window. A manual backfill trims the requested millisecond cut.
      const until = (window.end + Number(end === 'inclusive-second')) * 1000
      if (!range && items.some(({ at }) => at < window.start * 1000 || at >= until)) return invalid(source)
      const events = range ? items.filter(({ at }) => at >= range.from && at < range.to) : items
      if (next === undefined) return { events, cursor: encode(source, window), more: false }
      // One checkpoint per doubling interval detects long token cycles
      // with bounded metadata, including after reopening the Host.
      if (!validToken(next) || next === page || next === probe) return invalid(source)
      const saved = { ...window, page: next, count: count + 1,
        probe: !probe || (count & (count + 1)) === 0 ? next : probe }
      return { events, cursor: encode(source, saved), more: true }
    }
  }
}
