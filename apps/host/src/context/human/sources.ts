import { CheckProgress, interval, progressSchema, type CheckPosition } from './check-progress.js'
import type { ContextChanges } from '../changes.js'
import { personalDisplay, preview, savedTime } from './signals.js'
import { markdownCaption } from '@agentmux/client-ui/agent-markdown'
import { hash } from 'node:crypto'
import { isConversationName } from '@agentmux/core/context-discovery'
import type { DatabaseSync } from 'node:sqlite'
import { AgentMuxError, parseContextSource, type ContextRange, type ContextSignal, type ContextMessagePart, type ContextSource, type HumanSource, type UserContextParamsMap, type UserContextChannel } from '@agentmux/core'

// A malformed legacy key cannot block creation or use of the optional wake-up index.
const channelKey = "CASE WHEN json_valid(source) THEN json_extract(source,'$.channelId') END"

/** Same canonical channel, different collection authority. A replay never advances the live cursor. */
export const personalSchema = `
  CREATE TABLE IF NOT EXISTS personal_sources (
    source TEXT PRIMARY KEY REFERENCES channels(source), enabled INTEGER NOT NULL, retention TEXT NOT NULL,
    generation INTEGER NOT NULL DEFAULT 1, cursor TEXT, collected INTEGER, more INTEGER NOT NULL DEFAULT 0, issue TEXT,
    range_start INTEGER, range_end INTEGER, replay_cursor TEXT,
    requires_confirmation INTEGER NOT NULL DEFAULT 0, display_name TEXT);
  CREATE TABLE IF NOT EXISTS personal_conversation_profiles (
    source TEXT PRIMARY KEY REFERENCES personal_sources(source) ON DELETE CASCADE,
    name TEXT, retry INTEGER NOT NULL DEFAULT 0, delay INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS personal_topic_pages (
    source TEXT NOT NULL REFERENCES personal_sources(source), topic TEXT NOT NULL,
    generation TEXT NOT NULL, cursor TEXT, PRIMARY KEY(source,topic)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS personal_checks (
    source TEXT PRIMARY KEY REFERENCES personal_sources(source), due INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS personal_check_periods (
    source TEXT PRIMARY KEY REFERENCES personal_checks(source) ON DELETE CASCADE,
    generation INTEGER NOT NULL, period INTEGER NOT NULL, since INTEGER
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS by_due_check ON personal_checks(due);
  CREATE INDEX IF NOT EXISTS by_check_channel ON personal_checks(${channelKey});
  ${progressSchema}
`

export function sourceKey(source: ContextSource) {
  return JSON.stringify(parseContextSource(source))
}

export type Collection = { source: ContextSource } & (
  { subscriptionId: string; deliveryRevision?: number } | { generation: number; retention: HumanSource['retention']; check?: CheckPosition }
)
export function sourceConflict(): never {
  throw new AgentMuxError('Check the original source, collection setting and outstanding page before retrying.', 'INVALID_CONTROL_REQUEST')
}

function sourceChanged(): never {
  throw new AgentMuxError('Refresh personal sources. The source, its policy or its page has changed.', 'INVALID_CONTROL_REQUEST')
}

type SourceRow = {
  continuous:number; source: string; enabled: number; retention: HumanSource['retention']; generation: number
  cursor: string | null; collected: number | null; more: number; issue: string | null
  range_start: number | null; range_end: number | null; replay_cursor: string | null
  requires_confirmation: number; display_name: string | null
}

// The private row includes both cursors and the generation bumped on cancel.
// An equality check survives a Host restart without exporting either cursor.
function revision(row: SourceRow) {
  // Existing unnamed sources keep their pre-migration revision.
  return hash('sha256', JSON.stringify({ ...row, display_name: row.display_name ?? undefined }), 'hex')
}

function describe(row: SourceRow): HumanSource {
  // A frozen backfill survives a restart even before its first page. Older rows
  // can retain the last finished range after a later live page failed.
  const pendingBackfill = row.replay_cursor !== null
  const issue = row.requires_confirmation ? 'Recovered Context requires current user confirmation before collection.' : row.issue
  const partial = pendingBackfill || !!row.more || issue !== null
  return {
    ...(row.continuous ? {continuous:true} : {}), source: JSON.parse(row.source), revision: revision(row), enabled: !!row.enabled, retention: row.retention,
    ...(row.display_name !== null ? { displayName: row.display_name } : {}),
    collectedAt: row.collected, issue, more: !!row.more,
    range: row.range_start !== null && (pendingBackfill || !partial) ? { from: row.range_start, to: row.range_end! } : null,
    coverage: partial ? 'partial' : 'unknown'
  }
}

// Order inside the compound query so SQLite can merge the two source/sequence
// indexes and stop at the first row, without sorting or scanning either archive.
function latestVersion(order?: 'sent') {
  const time = order === 'sent' ? `,${savedTime} AS at` : ''
  return `, (SELECT CASE WHEN json_valid(data) THEN json_array(seq,data) END FROM (
    SELECT seq,data${time} FROM signals WHERE source=p.source
    UNION ALL SELECT seq,data${time} FROM personal_signals WHERE source=p.source
    ORDER BY ${time ? 'at DESC,' : ''}seq DESC LIMIT 1
  )) AS latest`
}
// Backfills and edits can move the latest sequence in either time direction.
// Both endpoints merge two covering index seeks over current versions only.
const boundary = (order: 'ASC' | 'DESC') => `(
    SELECT ${savedTime} AS at FROM signals WHERE source=p.source
    UNION ALL SELECT ${savedTime} AS at FROM personal_signals WHERE source=p.source
    ORDER BY at ${order} LIMIT 1
  )`
const personalRow = 'SELECT p.*, EXISTS(SELECT 1 FROM personal_checks c WHERE c.source=p.source) AS continuous'
function selectPersonal(previews = false, order?: 'sent') {
  return `${personalRow}, (SELECT name FROM personal_conversation_profiles WHERE source=p.source) AS observedName,
    ${boundary('ASC')} AS earliestAt, ${boundary('DESC')} AS latestAt
    ${previews ? latestVersion(order) : ''} FROM personal_sources p`
}

type SourceEntry = SourceRow & { earliestAt: number | null; latestAt: number | null; latest?: string | null; observedName: string | null }

type Project = (adapterId: string, event: ContextSignal, rich: 'styled') => ContextMessagePart[] | undefined

// Keep short previews cheap while respecting the same column boundaries as full reads.
function captionText(parts: ContextMessagePart[]) {
  const breaks = new Set<number>()
  return parts.map((part, index) => {
    if (part.kind === 'columns') {
      let next = index + 1
      for (const size of part.sizes) {
        next += size
        breaks.add(next)
      }
      return ' '
    }
    return (breaks.has(index) ? ' ' : '') + captionPart(part)
  }).join('').replace(/\s+/gu, ' ').trim()
}

function captionPart(part: Exclude<ContextMessagePart, {kind:'columns'}>) {
  if (part.kind === 'table') return ` ${part.header.join(' ')} `
  if (!('text' in part)) return ` ${part.name ?? ''} `
  if (part.kind === 'text' && part.format === 'markdown') return ` ${markdownCaption(part.text)} `
  return part.text
}

// Use the latest version already selected by the directory query. Keep heavy
// content on the explicit history path (at most 50 small previews per page).
function directoryPreview(adapterId: string, event: ContextSignal, project?: Project) {
  if (project && !event.deleted && !event.retained && event.kind !== 'document' && event.text.length <= 8192) {
    const parts = project(adapterId, event, 'styled')
    const caption = parts && captionText(parts)
    if (caption) return { ...preview({ ...event, text:caption }, 'full'), projected:true as const }
  }
  return preview(event, 'full')
}

function entry(db: DatabaseSync, { earliestAt, latestAt, latest, observedName, ...row }: SourceEntry, project?: Project) {
  // Shared writes can change both projections without changing the collection revision.
  const saved = describe(row)
  if (!saved.displayName && isConversationName(observedName)) saved.displayName = observedName
  if (earliestAt === null || latestAt === null) saved.savedSpan = null
  else if (earliestAt >= 0 && Number.isSafeInteger(earliestAt) && Number.isSafeInteger(latestAt))
    saved.savedSpan = { earliestAt, latestAt }
  if (!latest) return saved
  const [sequence, data] = JSON.parse(latest) as [number, string]
  const event = JSON.parse(data) as ContextSignal
  const current = project ? personalDisplay(db, sequence, event) : event
  const { resources: _, mentions: __, ...item } = directoryPreview(saved.source.adapterId, current, project)
  return { ...saved, latest: { ...item, sequence } }
}

export class PersonalSources {
  readonly progress: CheckProgress

  constructor(private readonly db: DatabaseSync, private readonly transaction: <T>(work: (db: DatabaseSync) => T) => T,
    private readonly changes: ContextChanges) { this.progress = new CheckProgress(db) }

  list(after?: ContextSource, previews = false, order?: 'sent', project?: Project) {
    const rows = this.db.prepare(selectPersonal(previews, order)+' WHERE p.source>? ORDER BY p.source LIMIT 51')
      .all(after ? sourceKey(after) : '') as SourceEntry[]
    const sources = rows.slice(0,50).map(row => entry(this.db, row, project))
    return { sources, next: rows.length > 50 ? sources.at(-1)!.source : null }
  }

  configure(input: UserContextParamsMap['context.source'], prepareWrite?: () => string | undefined,
    origin?: UserContextParamsMap['context.background-source']): HumanSource & { existing?: true } {
    const { source, enabled, retention, cancelRange } = input
    const key = sourceKey(source)
    const saved = this.transaction(db => {
      // The originating page can change during either account probe. Check it in the target transaction.
      if (origin) this.row(origin.source, origin)
      if (input.createOnly) {
        const original = this.find(source)
        if (original) return { ...original, existing: true as const }
      }
      // A duplicate add only reads the original. Check collection capability
      // for an actual change, in the same transaction and before any writes.
      const initialCursor = prepareWrite?.()
      if (input.initialHistory && !initialCursor) sourceConflict()
      if (input.expectedRevision || input.expectedPolicy) this.row(source, input)
      // An interrupted backfill invalidates its cursor, not continuous collection.
      // Older stores use the original generation until a policy actually changes.
      const previous = db.prepare(`SELECT p.generation,coalesce(t.period,p.generation) AS period,t.since
        FROM personal_sources p JOIN personal_checks c USING(source)
        LEFT JOIN personal_check_periods t ON t.source=p.source AND t.generation=p.generation
        WHERE p.source=? AND p.enabled=1 AND p.retention='full' AND p.requires_confirmation=0`).get(key)
      if (cancelRange) {
        const cancelled = db.prepare(`UPDATE personal_sources SET replay_cursor=NULL,range_start=NULL,range_end=NULL,
          generation=generation+1,issue=NULL,more=0 WHERE source=? AND range_start=? AND range_end=? AND replay_cursor IS NOT NULL`)
          .run(key,cancelRange.from,cancelRange.to)
        if (!cancelled.changes) sourceConflict()
      }
      db.prepare('INSERT OR IGNORE INTO channels(source) VALUES (?)').run(key)
      db.prepare(`INSERT INTO personal_sources(source,enabled,retention,display_name,requires_confirmation,cursor) VALUES (?,?,?,?,0,?)
        ON CONFLICT(source) DO UPDATE SET
          enabled=excluded.enabled,retention=excluded.retention,display_name=COALESCE(excluded.display_name,display_name),
          generation=generation+CASE WHEN enabled<>excluded.enabled OR retention<>excluded.retention THEN 1 ELSE 0 END,
          requires_confirmation=0`).run(key,Number(enabled),retention,input.displayName ?? null,initialCursor ?? null)
      if (input.displayName) db.prepare('UPDATE personal_conversation_profiles SET name=NULL WHERE source=? AND name IS NOT NULL').run(key)
      if (input.continuous!==undefined || !enabled) {
        const now = Date.now()
        this.progress.expire(now)
        const changed = enabled && input.continuous
          ? db.prepare(`INSERT OR IGNORE INTO personal_checks VALUES (?,COALESCE((
              SELECT retry_at FROM personal_check_backoff WHERE source=? AND retry_at>?
            ),0))`).run(key,key,now)
          : db.prepare('DELETE FROM personal_checks WHERE source=?').run(key)
        if (changed.changes) db.prepare('UPDATE personal_sources SET generation=generation+1 WHERE source=?').run(key)
      }
      if (enabled && retention === 'full') {
        const generation = db.prepare(`SELECT generation FROM personal_sources JOIN personal_checks USING(source)
          WHERE source=?`).get(key)?.generation
        if (generation && previous?.generation !== generation) {
          db.prepare('INSERT OR REPLACE INTO personal_check_periods VALUES (?,?,?,?)')
            .run(key,generation,previous?.period ?? generation,previous ? previous.since! : Date.now())
        }
      }
      return this.info(source)
    })
    if (!('existing' in saved)) this.changes.publish({ kind: 'source', source })
    return saved
  }

  nextCheck(active: string[]) {
    // At most four running sources can precede the first eligible entry.
    if (!active.length) return this.db.prepare('SELECT due FROM personal_checks ORDER BY due LIMIT 1').get()?.due as number|undefined
    return this.db.prepare(`SELECT due FROM personal_checks
      WHERE source NOT IN (SELECT value FROM json_each(?)) ORDER BY due LIMIT 1`)
      .get(JSON.stringify(active))?.due as number|undefined
  }

  /** A channel alone carries no authority. Resolve the exact account namespace before waking. */
  activityTargets(channelId: string) {
    return this.db.prepare(`SELECT source FROM personal_checks WHERE ${channelKey}=?`).all(channelId)
      .flatMap(({ source: key }) => {
        try {
          const source = parseContextSource(JSON.parse(String(key)))
          if (source.channelId === channelId && sourceKey(source) === key) return [{ source, key }]
        } catch { /* Keep unconfirmed rows for the normal queue. */ }
        return []
      })
  }

  due(now:number, limit:number) {
    return this.db.prepare('SELECT source FROM personal_checks WHERE due<=? ORDER BY due LIMIT ?').all(now,limit)
      .flatMap(row => {
        try {
          const source = parseContextSource(JSON.parse(String(row.source)))
          if (sourceKey(source) === row.source) return [source]
        } catch { /* Keep an unreadable entry for repair without blocking the due queue. */ }
        this.db.prepare('UPDATE personal_checks SET due=? WHERE source=?').run(now + interval, row.source!)
        return []
      })
  }

  delay(source:ContextSource, when:number) {
    this.db.prepare('UPDATE personal_checks SET due=MAX(due,?) WHERE source=?').run(when,sourceKey(source))
  }

  private row(source: ContextSource, expected?: Pick<UserContextParamsMap['context.source'], 'expectedPolicy' | 'expectedRevision'>) {
    const row = this.db.prepare(personalRow+' FROM personal_sources p WHERE p.source=?').get(sourceKey(source)) as SourceRow | undefined
    const policy = expected?.expectedPolicy
    if ((policy && (!row || !!row.enabled !== policy.enabled || row.retention !== policy.retention)) ||
        (expected?.expectedRevision && (!row || revision(row) !== expected.expectedRevision)))
      sourceChanged()
    if (!row) sourceConflict()
    return row
  }

  find(source: ContextSource, previews = false, order?: 'sent', project?: Project) {
    const row = this.db.prepare(selectPersonal(previews, order)+' WHERE p.source=?').get(sourceKey(source)) as SourceEntry | undefined
    return row && entry(this.db, row, project)
  }

  info(source: ContextSource, expected?: { expectedRevision: string }) {
    const saved = this.find(source)
    if (expected && saved?.revision !== expected.expectedRevision) sourceChanged()
    if (!saved) sourceConflict()
    return saved
  }

  access(source: ContextSource, expected?: number, expectedRevision?: string) {
    const row = this.row(source, expectedRevision ? { expectedRevision } : undefined)
    if (!row.enabled || expected !== undefined && row.generation !== expected)
      throw new AgentMuxError('Check personal collection for this exact account and channel. Saved items remain available.', 'CONTROL_PERMISSION_DENIED')
    return { source, generation: row.generation, retention: row.retention }
  }

  // The page owns admission. A later profile response can survive ordinary
  // pagination but never a new policy. Serialize both checks with publication.
  writeCache<T>(source: ContextSource, expected: { revision: string } | { generation: number },
    write: (db: DatabaseSync, generation: number) => T) {
    return this.transaction(db => {
      const access = 'revision' in expected ? this.access(source, undefined, expected.revision) : this.access(source, expected.generation)
      return write(db, access.generation)
    })
  }

  // A late profile fill changes local history without advancing collection or the source revision.
  profilesChanged(source: ContextSource) {
    this.changes.publish({ kind: 'collection', source })
  }

  automatic(source: ContextSource, channel: UserContextChannel, expected?: string) {
    const row = this.row(source, expected ? { expectedRevision: expected } : undefined)
    if (!row.continuous || !row.enabled) sourceConflict()
    return this.progress.plan(sourceKey(source), source, channel,
      { cursor: row.cursor, replay: row.replay_cursor !== null, more: !!row.more, issue: row.issue })
  }

  checkFailed(source: ContextSource, generation: number, check: CheckPosition, prior: string | null, issue?: string, retryAt?: number) {
    const message = issue ?? 'Collection unconfirmed. No new page was saved. Check the connection and retry.'
    this.transaction(() => {
      this.access(source, generation)
      if (check.recent) {
        if (!this.progress.matches(sourceKey(source), prior)) sourceConflict()
      } else this.issue(source, prior, message)
      this.progress.finish(sourceKey(source), check, { issue: message, ...(retryAt && { retryAt }) })
    })
  }

  checkpoint(source: ContextSource, expected?: Pick<UserContextParamsMap['context.collect'], 'expectedRevision'> & { trigger?: 'manual' | 'scheduled' }) {
    const row = this.row(source, expected)
    const replay = row.replay_cursor !== null
    if (expected?.trigger === 'scheduled' && (!row.continuous || replay)) sourceConflict()
    return { cursor: row.replay_cursor ?? row.cursor, more: !!row.more, issue: row.issue, replay,
      range: replay ? { from: row.range_start!, to: row.range_end! } : null }
  }

  begin(source: ContextSource, start: string, range?: ContextRange) {
    const key = sourceKey(source)
    if (range) {
      if (!this.db.prepare(`UPDATE personal_sources SET range_start=?,range_end=?,replay_cursor=?,issue=NULL
        WHERE source=? AND enabled=1 AND replay_cursor IS NULL AND more=0`)
        .run(range.from,range.to,start,key).changes) sourceConflict()
    } else if (!this.db.prepare(`UPDATE personal_sources SET cursor=?,range_start=NULL,range_end=NULL
      WHERE source=? AND enabled=1 AND cursor IS NULL AND replay_cursor IS NULL`).run(start,key).changes) sourceConflict()
    // This checkpoint is durable even if the first channel read never returns.
    this.changes.publish({ kind: 'collection', source })
  }

  commit(source: ContextSource, prior: string | null, page?: { cursor: string; more: boolean }, issue?: string, retryAt?: number) {
    const key = sourceKey(source)
    const { cursor, replay } = this.checkpoint(source)
    if (cursor !== prior) sourceConflict()
    if (!page) {
      // A rate-limited manual page and its automatic check share this source.
      const message = issue ?? 'Collection unconfirmed. No new page was saved. Check the connection and retry.'
      const changed = this.transaction(db => {
        if (retryAt) this.progress.defer(key, retryAt)
        return db.prepare('UPDATE personal_sources SET issue=? WHERE source=? AND issue IS NOT ?').run(message,key,message).changes
      })
      if (changed) this.changes.publish({ kind: 'collection', source })
    } else {
      const columns = replay ? 'replay_cursor=?' : 'cursor=?,range_start=NULL,range_end=NULL'
      this.db.prepare(`UPDATE personal_sources SET ${columns},collected=?,more=?,issue=NULL WHERE source=?`)
        .run(replay && !page.more ? null : page.cursor,Date.now(),Number(page.more),key)
    }
  }

  issue(source: ContextSource, cursor: string | null, message: string) {
    const key = sourceKey(source)
    const changed = this.db.prepare(`UPDATE personal_sources SET issue=? WHERE source=? AND
      ((replay_cursor IS NOT NULL AND replay_cursor IS ?) OR (replay_cursor IS NULL AND cursor IS ?))`)
      .run(message,key,cursor,cursor).changes
    if (!changed) sourceConflict()
  }
}
