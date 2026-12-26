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

type Progress = {
  regular_due: number | null; recent_due: number | null; recent_cursor: string | null
  success: number | null; received: number | null; written: number | null; more: number | null; issue: string | null
}

export type CheckPosition = {
  startedAt: number
  recent: boolean
  supportsRecent: boolean
  // Transient receipt populated by the archive in this page's transaction.
  activity?: { latest?: number }
  cursor: string | null
}
type Page = { received: number; written: number; more: boolean; cursor: string }

/** One indexed row per automatic source. Only the automatic runner writes it. */
export class CheckProgress {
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

  plan(key: string, source: ContextSource, channel: UserContextChannel,
    state: { cursor: string | null; replay: boolean; more: boolean; issue: string | null }) {
    const startedAt = Date.now()
    const row = this.read(key)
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
          if (!state.replay) return { startedAt, recent: false, supportsRecent: false, cursor: null }
          cursor = state.cursor ?? channel.openWindow?.(source, null) ?? null
        }
      } else if (channel.openLiveWindow && channel.openWindow) cursor = channel.openWindow(source, null)
      else cursor = state.cursor ?? channel.openWindow?.(source, null) ?? null
      this.db.prepare(`INSERT INTO personal_check_progress(source,recent_cursor) VALUES (?,?)
        ON CONFLICT(source) DO UPDATE SET recent_cursor=excluded.recent_cursor`).run(key, cursor)
    }
    return { startedAt, recent, supportsRecent, cursor, ...(adaptive && { activity: {} }) }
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
    const partial = !success || outcome.more
    const recent = check.recent ? next : check.supportsRecent && partial ? row?.recent_due ?? check.startedAt + interval : null
    const cursor = check.recent && success ? outcome.cursor : recent != null ? row?.recent_cursor : null
    const replay = this.db.prepare('SELECT replay_cursor IS NOT NULL AS active FROM personal_sources WHERE source=?').get(key)?.active
    const due = replay ? next : Math.min(regular ?? now, recent ?? Infinity)
    // A provider retry deadline applies to this source, across both positions.
    this.db.prepare('UPDATE personal_checks SET due=? WHERE source=?')
      .run(success ? due : Math.max(due, outcome.retryAt ?? 0), key)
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
