import type { DatabaseSync } from 'node:sqlite'
import { AgentMuxError, continuousProgressRequestDigest, decodeTimelineCursor, isPersonalTrajectory,
  parseScheduleResultRecord, timelinePageSize, type ScheduleResultRecord, type TimelinePage, type TimelineQuery } from '@agentmux/core'

/** Each row points back to a single immutable report. Never copy the text into a separate journal. */
export function indexTimeline(db: DatabaseSync, key: string, saved: ScheduleResultRecord) {
  if (saved.result.kind !== 'summary' || !saved.result.observations) return
  if (!isPersonalTrajectory(saved.definition)) throw invalidLedger()
  db.exec(`
    CREATE TABLE IF NOT EXISTS timeline_entries (
      seq INTEGER PRIMARY KEY, day TEXT NOT NULL, schedule TEXT NOT NULL, report TEXT NOT NULL,
      ordinal INTEGER NOT NULL, UNIQUE (report, ordinal)
    );
    CREATE INDEX IF NOT EXISTS timeline_day ON timeline_entries(day, seq);
    CREATE INDEX IF NOT EXISTS timeline_schedule ON timeline_entries(schedule, day, seq);
  `)
  const add = db.prepare('INSERT INTO timeline_entries(day,schedule,report,ordinal) VALUES(?,?,?,?)')
  saved.result.observations.forEach(({ day }, index) => add.run(day, saved.reference.scheduleId, key, index))
}

function invalidLedger() {
  return new AgentMuxError('The timeline index disagrees with the saved report. Original records are retained.', 'SCHEDULE_RESULT_STORAGE_INVALID')
}

/** Keyset paging by journal date. Freeze the arrival ceiling so backfills cannot split a page sequence. */
export function readTimeline(db: DatabaseSync | undefined, query: TimelineQuery): TimelinePage {
  const { scheduleId, from, to } = query
  const cursor = decodeTimelineCursor(query.cursor)
  const scope = continuousProgressRequestDigest({ scheduleId, from, to })
  const changed = () => new AgentMuxError('Refresh the original timeline range to continue.', 'SCHEDULE_LIST_SCOPE_CHANGED')
  if (cursor && cursor.scope !== scope) throw changed()
  if (!db?.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='timeline_entries'").get()) {
    if (cursor) throw changed()
    return { entries: [] }
  }
  const newest = Number(db.prepare('SELECT MAX(seq) AS newest FROM timeline_entries').get()?.newest)
  if (cursor && cursor.through > newest) throw changed()
  const through = cursor?.through ?? newest
  const size = timelinePageSize(query)
  const rows = db.prepare(`SELECT seq, day, schedule, report, ordinal FROM timeline_entries
    WHERE ${scheduleId ? 'schedule = ? AND' : ''} day BETWEEN ? AND ? AND seq <= ?
      ${cursor ? 'AND (day,seq) < (?,?)' : ''}
    ORDER BY day DESC, seq DESC LIMIT ?`).all(...(scheduleId ? [scheduleId] : []), from ?? '0000-01-01', to ?? '9999-12-31',
      through, ...(cursor ? [cursor.day, cursor.after] : []), size + 1)
  // Fetch only reports touched by the requested page, even for a large or sparse archive.
  const reports = new Map<string, ScheduleResultRecord>()
  const load = db.prepare('SELECT body FROM occurrence_results WHERE key = ?')
  const entries = rows.slice(0, size).map(row => {
    const key = String(row.report), index = Number(row.ordinal)
    let saved = reports.get(key)
    if (!saved) {
      const body = load.get(key)?.body
      if (typeof body !== 'string') throw invalidLedger()
      saved = parseScheduleResultRecord(JSON.parse(body), 'SCHEDULE_RESULT_STORAGE_INVALID')
      if (!isPersonalTrajectory(saved.definition) || continuousProgressRequestDigest(saved.reference) !== key) throw invalidLedger()
      reports.set(key, saved)
    }
    const item = saved.result.kind === 'summary' && saved.result.observations?.[index]
    if (!item || item.day !== row.day || saved.reference.scheduleId !== row.schedule) throw invalidLedger()
    return { ...item, reference: saved.reference, publishedAt: saved.publishedAt, index }
  })
  if (rows.length <= size) return { entries }
  const last = rows[size - 1]!
  return { entries, nextCursor: [scope, last.day, last.seq, through].join(':') }
}
