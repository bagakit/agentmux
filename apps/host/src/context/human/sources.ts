import type { DatabaseSync } from 'node:sqlite'
import { AgentMuxError, parseContextSource, type ContextRange, type ContextSource, type HumanSource, type UserContextParamsMap } from '@agentmux/core'

/** Same canonical channel, different collection authority. A replay never advances the live cursor. */
export const personalSchema = `
  CREATE TABLE IF NOT EXISTS personal_sources (
    source TEXT PRIMARY KEY REFERENCES channels(source), enabled INTEGER NOT NULL, retention TEXT NOT NULL,
    generation INTEGER NOT NULL DEFAULT 1, cursor TEXT, collected INTEGER, more INTEGER NOT NULL DEFAULT 0, issue TEXT,
    range_start INTEGER, range_end INTEGER, replay_cursor TEXT);
`

export function sourceKey(source: ContextSource) {
  return JSON.stringify(parseContextSource(source))
}

export type Collection = { source: ContextSource } & (
  { subscriptionId: string } | { generation: number; retention: HumanSource['retention'] }
)
export function sourceConflict(): never {
  throw new AgentMuxError('Check the original source, collection setting and outstanding page before retrying.', 'INVALID_CONTROL_REQUEST')
}

type SourceRow = {
  source: string; enabled: number; retention: HumanSource['retention']; generation: number
  cursor: string | null; collected: number | null; more: number; issue: string | null
  range_start: number | null; range_end: number | null; replay_cursor: string | null
}

function describe(row: SourceRow): HumanSource {
  // A frozen backfill survives a restart even before its first page. Older rows
  // can retain the last finished range after a later live page failed.
  const pendingBackfill = row.replay_cursor !== null
  const partial = pendingBackfill || !!row.more || row.issue !== null
  return {
    source: JSON.parse(row.source), enabled: !!row.enabled, retention: row.retention,
    collectedAt: row.collected, issue: row.issue, more: !!row.more,
    range: row.range_start !== null && (pendingBackfill || !partial) ? { from: row.range_start, to: row.range_end! } : null,
    coverage: partial ? 'partial' : 'unknown'
  }
}

export class PersonalSources {
  constructor(private readonly db: DatabaseSync, private readonly transaction: <T>(work: (db: DatabaseSync) => T) => T) {}

  list(after?: ContextSource) {
    const rows = this.db.prepare('SELECT * FROM personal_sources WHERE source>? ORDER BY source LIMIT 51')
      .all(after ? sourceKey(after) : '') as SourceRow[]
    const sources = rows.slice(0,50).map(describe)
    return { sources, next: rows.length > 50 ? sources.at(-1)!.source : null }
  }

  configure({ source, enabled, retention, expectedPolicy, cancelRange }: UserContextParamsMap['context.source']) {
    const key = sourceKey(source)
    return this.transaction(db => {
      if (expectedPolicy && !db.prepare('SELECT 1 FROM personal_sources WHERE source=? AND enabled=? AND retention=?')
        .get(key, Number(expectedPolicy.enabled), expectedPolicy.retention))
        throw new AgentMuxError('Refresh personal sources. The original source is missing or its policy has changed.', 'INVALID_CONTROL_REQUEST')
      if (cancelRange) {
        const cancelled = db.prepare(`UPDATE personal_sources SET replay_cursor=NULL,range_start=NULL,range_end=NULL,
          generation=generation+1,issue=NULL,more=0 WHERE source=? AND range_start=? AND range_end=? AND replay_cursor IS NOT NULL`)
          .run(key,cancelRange.from,cancelRange.to)
        if (!cancelled.changes) sourceConflict()
      }
      db.prepare('INSERT OR IGNORE INTO channels(source) VALUES (?)').run(key)
      db.prepare(`INSERT INTO personal_sources(source,enabled,retention) VALUES (?,?,?)
        ON CONFLICT(source) DO UPDATE SET enabled=excluded.enabled,retention=excluded.retention,generation=generation+1
        WHERE enabled<>excluded.enabled OR retention<>excluded.retention`).run(key,Number(enabled),retention)
      return this.info(source)
    })
  }

  private row(source: ContextSource): SourceRow {
    const row = this.db.prepare('SELECT * FROM personal_sources WHERE source=?').get(sourceKey(source))
    if (!row) sourceConflict()
    return row as SourceRow
  }
  info(source: ContextSource) { return describe(this.row(source)) }

  access(source: ContextSource, expected?: number) {
    const row = this.row(source)
    if (!row.enabled || expected !== undefined && row.generation !== expected)
      throw new AgentMuxError('Check personal collection for this exact account and channel. Saved items remain available.', 'CONTROL_PERMISSION_DENIED')
    return { source, generation: row.generation, retention: row.retention }
  }

  checkpoint(source: ContextSource) {
    const row = this.row(source)
    return { ...describe(row), cursor: row.replay_cursor ?? row.cursor, replay: row.replay_cursor !== null }
  }

  begin(source: ContextSource, start: string, range?: ContextRange) {
    const key = sourceKey(source)
    if (range) {
      if (!this.db.prepare(`UPDATE personal_sources SET range_start=?,range_end=?,replay_cursor=?
        WHERE source=? AND enabled=1 AND replay_cursor IS NULL AND more=0 AND issue IS NULL`)
        .run(range.from,range.to,start,key).changes) sourceConflict()
    } else if (!this.db.prepare(`UPDATE personal_sources SET cursor=?,range_start=NULL,range_end=NULL
      WHERE source=? AND enabled=1 AND cursor IS NULL AND replay_cursor IS NULL`).run(start,key).changes) sourceConflict()
  }

  commit(source: ContextSource, prior: string | null, page?: { cursor: string; more: boolean }, issue?: string) {
    const key = sourceKey(source)
    const { cursor, replay } = this.checkpoint(source)
    if (cursor !== prior) sourceConflict()
    if (!page) {
      this.db.prepare(`UPDATE personal_sources SET issue=? WHERE source=?`)
        .run(issue ?? 'Unconfirmed page. Verify the account and channel permissions, then retry context collect.',key)
    } else {
      const columns = replay ? 'replay_cursor=?' : 'cursor=?,range_start=NULL,range_end=NULL'
      this.db.prepare(`UPDATE personal_sources SET ${columns},collected=?,more=?,issue=NULL WHERE source=?`)
        .run(replay && !page.more ? null : page.cursor,Date.now(),Number(page.more),key)
    }
  }
}
