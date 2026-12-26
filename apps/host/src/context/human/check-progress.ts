import type { DatabaseSync } from 'node:sqlite'
import type { ContextSource, HumanCheckStatus, UserContextChannel } from '@agentmux/core'
import { savedTime } from './signals.js'

export const interval = 60_000
export const pageDelay = 1_000

// The primary cursor always owns complete coverage. While it traverses history
// or the user owns a dated page, a second cursor can make recent events visible.
// Its position must never become evidence that the primary history was covered.
export const progressSchema = `
  CREATE TABLE IF NOT EXISTS personal_check_progress (
    source TEXT PRIMARY KEY REFERENCES personal_checks(source) ON DELETE CASCADE,
    regular_due INTEGER, recent_due INTEGER, recent_cursor TEXT,
    success INTEGER, received INTEGER, written INTEGER, more INTEGER, issue TEXT
  ) WITHOUT ROWID;
`

// Run once in the Context schema transaction. Older Hosts kept the only
// evidence of a manual retry deadline in due, even after clearing the issue.
export function prepareCheckBackoff(db: DatabaseSync) {
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='personal_check_backoff'").get()) return
  db.exec(`CREATE TABLE personal_check_backoff (
      source TEXT PRIMARY KEY REFERENCES personal_sources(source) ON DELETE CASCADE,
      retry_at INTEGER NOT NULL
    ) WITHOUT ROWID;
    CREATE INDEX by_check_retry ON personal_check_backoff(retry_at);`)
  db.prepare(`INSERT INTO personal_check_backoff(source,retry_at)
    SELECT c.source,c.due FROM personal_checks c INDEXED BY by_due_check
    JOIN personal_sources s USING(source) WHERE c.due>?`).run(Date.now())
}

type Progress = {
  regular_due: number | null; recent_due: number | null; recent_cursor: string | null
  success: number | null; received: number | null; written: number | null; more: number | null; issue: string | null
}

export type CheckPosition = {
  startedAt: number
  recent: boolean
  supportsRecent: boolean
  backlog: boolean
  // Transient receipt populated by the archive in this page's transaction.
  activity?: { latest?: number }
  cursor: string | null
}
type Page = { received: number; written: number; more: boolean; cursor: string }

/** Only a committed automatic check advances progress. Manual reads can impose a deadline. */
export class CheckProgress {
  private nextExpiry = 0

  constructor(private readonly db: DatabaseSync) {}

  statuses(keys: string[], started: (key: string) => number | undefined) {
    const statuses = new Map<string, HumanCheckStatus>()
    if (!keys.length) return statuses
    // A single point lookup batch scoped to the requested page (at most 50).
    // Never read a connector cursor or walk another source's history here.
    const rows = this.db.prepare(`SELECT c.source,c.due,p.success,p.received,p.written,p.more,p.issue
      FROM personal_checks c LEFT JOIN personal_check_progress p USING(source)
      WHERE c.source IN (SELECT value FROM json_each(?))`).all(JSON.stringify(keys))
    for (const row of rows as (Progress & { source: string; due: number })[]) {
      const startedAt = started(row.source)
      statuses.set(row.source, {
        ...(startedAt !== undefined ? { startedAt } : row.due > 0 && { nextAt: row.due }),
        ...(row.success !== null && { lastSuccessAt: row.success, received: row.received!, written: row.written!, more: !!row.more }),
        ...(row.issue && { issue: row.issue })
      })
    }
    return statuses
  }

  private read(key: string) {
    return this.db.prepare('SELECT * FROM personal_check_progress WHERE source=?').get(key) as Progress | undefined
  }

  // A manual read and both automatic positions share the same provider
  // deadline. Updating one receipt must not clear another reader's limit.
  defer(key: string, retryAt: number) {
    this.db.prepare(`INSERT INTO personal_check_backoff(source,retry_at)
      VALUES (?,?) ON CONFLICT(source) DO UPDATE SET retry_at=MAX(retry_at,excluded.retry_at)`).run(key, retryAt)
    this.db.prepare('UPDATE personal_checks SET due=MAX(due,?) WHERE source=?').run(retryAt, key)
    this.nextExpiry = Math.min(this.nextExpiry, retryAt)
  }

  // No timer or active subscription belongs to this metadata. Retire even
  // disabled sources' old limits in bounded batches on existing transactions.
  expire(now: number) {
    if (now < this.nextExpiry) return
    this.db.prepare(`DELETE FROM personal_check_backoff WHERE source IN (
      SELECT source FROM personal_check_backoff WHERE retry_at<=? ORDER BY retry_at LIMIT 8
    )`).run(now)
    const next = this.db.prepare('SELECT retry_at FROM personal_check_backoff ORDER BY retry_at LIMIT 1').get()
    // This hint only defers housekeeping. Enforcement always reads the persisted deadline.
    this.nextExpiry = Math.min(now + interval, Number(next?.retry_at ?? Infinity))
  }

  request(key: string, due: number) {
    // Only accelerate a known successful, healthy schedule. A later due
    // than the active clocks can also be a cooldown for an occupied cursor.
    return !!this.db.prepare(`UPDATE personal_checks AS c SET due=MAX(:due,p.success+2000,COALESCE(b.retry_at,0))
      FROM personal_check_progress p JOIN personal_sources s USING(source)
      LEFT JOIN personal_check_backoff b USING(source)
      WHERE c.source=:key AND p.source=c.source AND s.enabled=1 AND s.requires_confirmation=0
        AND p.success IS NOT NULL AND p.issue IS NULL AND s.issue IS NULL
        AND (s.replay_cursor IS NOT NULL OR p.regular_due IS NULL OR c.due<=p.regular_due)
        AND (p.recent_due IS NULL OR c.due<=p.recent_due)
        AND c.due>MAX(:due,p.success+2000,COALESCE(b.retry_at,0))`).run({ key, due }).changes
  }

  plan(key: string, source: ContextSource, channel: UserContextChannel,
    state: { cursor: string | null; replay: boolean; more: boolean; issue: string | null }) {
    const startedAt = Date.now()
    const row = this.read(key)
    // A preconfigured initial import already has a cursor. An interrupted
    // incremental check can also have one after begin(), even before success.
    const backlog = state.more || state.cursor !== null && row?.regular_due == null
    const supportsRecent = !!channel.openLiveWindow
    const adaptive = supportsRecent && !!channel.capabilities?.includes('history')
    const recentDue = row?.recent_due
    // Before opening the first recent window its nominal due time also
    // anchors the pre-sleep lower bound. Keep that exact start, but let a
    // successful long import yield after two page intervals.
    const ready = adaptive && state.more && !state.issue && !row?.recent_cursor && recentDue != null
      ? recentDue - interval + 2 * pageDelay : recentDue
    // Choose the older due time when both pages need more work. A fast
    // continuation must not starve either the full import or the latest page.
    const recent = state.replay || supportsRecent && (!!state.issue || state.more) &&
      ready != null && ready <= startedAt && ready <= (row?.regular_due ?? startedAt)
    let cursor = row?.recent_cursor ?? null
    if (recent && cursor === null) {
      // Keep the pre-sleep lower bound. Starting at wall-clock now would
      // silently skip messages that arrived while this Host was offline.
      const due = recentDue ?? row?.regular_due
      if (due != null && channel.openLiveWindow) {
        try {
          cursor = channel.openLiveWindow(source, Math.max(0, Math.min(startedAt, due - interval)))
        } catch {
          // Constructing the optional recent window cannot disable the
          // original continuation. Try the independent window next cycle.
          if (!state.replay) return { startedAt, recent: false, supportsRecent: false, backlog, cursor: null }
          cursor = state.cursor ?? channel.openWindow?.(source, null) ?? null
        }
      } else if (channel.openLiveWindow && channel.openWindow) cursor = channel.openWindow(source, null)
      else cursor = state.cursor ?? channel.openWindow?.(source, null) ?? null
      this.db.prepare(`INSERT INTO personal_check_progress(source,recent_cursor) VALUES (?,?)
        ON CONFLICT(source) DO UPDATE SET recent_cursor=excluded.recent_cursor`).run(key, cursor)
    }
    return { startedAt, recent, supportsRecent, backlog, cursor, ...(adaptive && { activity: {} }) }
  }

  unavailable(key: string, issue: string) {
    // A missing adapter or interrupted probe cannot change either cursor.
    this.db.prepare(`INSERT INTO personal_check_progress(source,issue) VALUES (?,?)
      ON CONFLICT(source) DO UPDATE SET issue=excluded.issue`).run(key, issue)
  }

  matches(key: string, cursor: string | null) {
    return this.read(key)?.recent_cursor === cursor
  }

  // Only new writes on a recent page can start a burst. An overlap or an
  // empty page cools against the original send time, even after a restart
  // or a shared observation moves the current version between archives.
  private activityDelay(key: string, now: number, writtenAt?: number) {
    const since = now - interval
    if (writtenAt !== undefined && writtenAt > since && writtenAt <= now) return 5_000
    // One bounded time-index seek per archive. Ignore future timestamps.
    const latest = this.db.prepare(`SELECT ${savedTime} AS sent FROM personal_signals
      WHERE source=:key AND ${savedTime}>:since AND ${savedTime}<=:now
      UNION ALL SELECT ${savedTime} AS sent FROM signals
      WHERE source=:key AND ${savedTime}>:since AND ${savedTime}<=:now
      ORDER BY sent DESC LIMIT 1`).get({ key, since, now })?.sent
    if (typeof latest !== 'number') return interval
    return now - latest < 30_000 ? 15_000 : 30_000
  }

  // Runs inside the page transaction, including quota admission. A failure
  // retains the exact automatic cursor and the last committed page counts.
  finish(key: string, check: CheckPosition, outcome: Page | { issue: string; retryAt?: number }) {
    const row = this.read(key)
    const now = Date.now()
    const success = 'cursor' in outcome
    const next = !success ? check.startedAt + interval : outcome.more ? now + pageDelay :
      check.activity ? now + this.activityDelay(key, now, check.activity.latest) : check.startedAt + interval
    const regular = check.recent ? row?.regular_due : next
    // Do not invent a new window for a failed incremental read. Retry the
    // original cursor first. Actual history continuations keep both paths.
    const partial = success ? outcome.more : check.backlog || row?.recent_due != null
    const recent = check.recent ? next : check.supportsRecent && partial ? row?.recent_due ?? check.startedAt + interval : null
    const cursor = check.recent && success ? outcome.cursor : recent != null ? row?.recent_cursor : null
    const replay = this.db.prepare('SELECT replay_cursor IS NOT NULL AS active FROM personal_sources WHERE source=?').get(key)?.active
    const due = replay ? next : Math.min(regular ?? now, recent ?? Infinity)
    // A provider retry deadline applies to this source, across both positions.
    this.expire(now)
    if (!success && outcome.retryAt) this.defer(key, outcome.retryAt)
    this.db.prepare('UPDATE personal_checks SET due=MAX(due,?) WHERE source=?').run(due, key)
    this.db.prepare(`INSERT INTO personal_check_progress
        (source, regular_due, recent_due, recent_cursor, success, received, written, more, issue)
      VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(source) DO UPDATE SET regular_due=excluded.regular_due,
        recent_due=excluded.recent_due, recent_cursor=excluded.recent_cursor, success=excluded.success,
        received=excluded.received, written=excluded.written, more=excluded.more, issue=excluded.issue`)
      .run(key, regular ?? null, recent, cursor ?? null, success ? now : row?.success ?? null,
        success ? outcome.received : row?.received ?? null, success ? outcome.written : row?.written ?? null,
        success ? Number(outcome.more) : row?.more ?? null, success ? null : outcome.issue)
  }
}
