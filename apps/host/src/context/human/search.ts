import { createHash, hash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { readContextContent } from '@agentmux/client-ui/agent-markdown'
import { AgentMuxError, parseContextSignal, parseUserContextResult, type ContextMessagePart, type ContextSignal, type ContextSource,
  type UserContextParamsMap, type UserContextResultMap } from '@agentmux/core'
import { personalDisplay, personalSignal, savedTime, visibility } from './signals.js'
import { sourceKey } from './sources.js'

type Search = UserContextParamsMap['context.search']
type Result = UserContextResultMap['context.search']
type Hit = Result['items'][number]
type Project = (adapterId: string, event: ContextSignal) => ContextMessagePart[] | undefined
type Position = Pick<NonNullable<Search['cursor']>, 'at' | 'sequence'>
type Channel = { source: string; display_name: string | null }
type Candidate = Position & { channel: Channel }

const scanLimit = 100
const snippetLimit = 512
const projectionVersion = 2

export const searchSchema = `
  CREATE TABLE IF NOT EXISTS personal_search_epoch AS SELECT randomblob(16) AS token;
  CREATE TABLE IF NOT EXISTS personal_search_updates (
    source TEXT PRIMARY KEY REFERENCES personal_sources(source) ON DELETE CASCADE,
    version BLOB NOT NULL) WITHOUT ROWID;
  ${['signals','personal_signals'].map(table => `
    CREATE TRIGGER IF NOT EXISTS search_${table}_completion AFTER UPDATE OF data ON ${table}
    WHEN OLD.seq=NEW.seq AND OLD.data<>NEW.data BEGIN
      INSERT INTO personal_search_updates(source,version)
        SELECT source,randomblob(16) FROM personal_sources WHERE source=NEW.source
        ON CONFLICT(source) DO UPDATE SET version=excluded.version;
    END;`).join('')}
  CREATE TRIGGER IF NOT EXISTS search_personal_hints AFTER INSERT ON personal_signal_hints BEGIN
    INSERT INTO personal_search_updates(source,version)
      SELECT source,randomblob(16) FROM signals JOIN personal_sources USING(source) WHERE signals.seq=NEW.seq
      ON CONFLICT(source) DO UPDATE SET version=excluded.version;
  END;
`

function literal(text: string) {
  return new RegExp(text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), 'iu')
}

function highlight(expression: RegExp, field: Hit['field'], value: string) {
  const match = expression.exec(value)
  if (!match) return
  const length = match[0].length
  const centered = match.index - Math.floor((snippetLimit - length) / 2)
  let start = Math.max(0, Math.min(centered, value.length - snippetLimit))
  let end = start + snippetLimit
  if (/[\uDC00-\uDFFF]/u.test(value.charAt(start))) start++
  if (/[\uDC00-\uDFFF]/u.test(value.charAt(end))) end--
  return { field, snippet: value.slice(start,end), start: match.index - start, length }
}

function matcher(input: Search, project: Project) {
  const text = literal(input.text)
  const sender = input.sender ? literal(input.sender) : undefined
  return ({ channel, sequence }: Candidate, event: ContextSignal): Omit<Hit,'version'> | null | undefined => {
    const { at, kind, senderId, senderName } = event
    if (event.deleted || event.retained || kind === 'document') return
    if (input.senderId !== undefined && senderId !== input.senderId) return
    if (sender && !sender.test(senderId) && !(senderName && sender.test(senderName))) return
    const source: ContextSource = JSON.parse(channel.source)
    if (sourceKey(source) !== channel.source) return null
    let content: ReturnType<typeof readContextContent>
    try { content = readContextContent(event,project(source.adapterId,event)) }
    catch { content = undefined }
    if (input.media) {
      if (!content) return null
      if (input.media === 'link' ? !content.links.length : !content.media.some(item => item.kind === input.media)) return
    }
    let match = content && highlight(text,'body',content.text)
    for (const link of content?.links ?? []) {
      if (match) break
      match = highlight(text,'link',link)
    }
    if (!match && senderName) match = highlight(text,'sender',senderName)
    match ??= highlight(text,'sender',senderId)
    if (!match) return content ? undefined : null
    return { ref: { source,sequence }, at, kind, senderId, ...(senderName && { senderName }),
      ...(channel.display_name && { displayName: channel.display_name }), ...match, mediaCount: content?.media.length ?? 0 }
  }
}

function candidates(db: DatabaseSync, input: Search) {
  function seek(where: string, order: string) {
    const selects = ['signals INDEXED BY by_channel_at','personal_signals INDEXED BY by_personal_at']
      .map(table => `SELECT seq,${savedTime} AS at FROM ${table} WHERE source=:source AND ${where}`)
    return db.prepare(`${selects.join(' UNION ALL ')} ORDER BY ${order} LIMIT 1`)
  }
  const tied = seek(`${savedTime}=:at AND seq<=:sequence`, 'seq DESC')
  const earlier = seek(`${savedTime}>=:start AND ${savedTime}<:end`, 'at DESC,seq DESC')
  const heads: Candidate[] = []
  const headLimit = scanLimit + 1 + (input.cursor ? 1 : 0)
  function advance(channel: Channel, before?: Position) {
    const { source } = channel
    const atStart = before?.at === (input.range?.from ?? 0)
    let row = before && tied.get({ source, at: before.at, sequence: before.sequence })
    if (!row && !atStart) row = earlier.get({ source, start: input.range?.from ?? -1,
      end: before?.at ?? input.range?.to ?? Number.MAX_SAFE_INTEGER + 1 })
    if (!input.range && (atStart || row?.at === 0)) {
      const undated = tied.get({ source, at: -1, sequence: before?.at === 0 ? before.sequence : Number.MAX_SAFE_INTEGER })
      if (undated && (!row || Number(undated.seq) > Number(row.seq))) row = undated
    }
    if (!row) return
    const at = row.at === -1 ? 0 : Number(row.at), sequence = Number(row.seq)
    const tail = heads[headLimit - 1]
    if (tail && (at < tail.at || at === tail.at && sequence <= tail.sequence)) return
    const index = heads.findIndex(head => head.at < at || head.at === at && head.sequence < sequence)
    heads.splice(index < 0 ? heads.length : index,0,{ channel,at,sequence })
    if (heads.length > headLimit) heads.pop()
  }
  function take() {
    const head = heads.shift()!
    advance(head.channel,{ at: head.at, sequence: head.sequence - 1 })
    return head
  }
  const { sources, text, sender, senderId, range, media, limit = 10, cursor } = input
  const keys = sources === 'all' ? [] : sources.map(sourceKey)
  const scope = sources === 'all' ? '' : `WHERE p.source IN (${keys.map(() => '?').join(',')})`
  const channels = db.prepare(`SELECT p.source,p.display_name,p.generation,hex(v.version) AS version,
      (SELECT max(seq) FROM signals WHERE source=p.source) AS shared,
      (SELECT max(seq) FROM personal_signals WHERE source=p.source) AS personal
    FROM personal_sources p LEFT JOIN personal_search_updates v ON v.source=p.source
    ${scope} ORDER BY p.source`).iterate(...keys)
  const version = archiveVersion(db)
  const digest = createHash('sha256').update(version).update(JSON.stringify([projectionVersion,
    sources === 'all',text,sender,senderId,range?.from,range?.to,media,limit]))
  let sourceCount = 0
  for (const row of channels) {
    sourceCount++
    digest.update(JSON.stringify(row))
    if (row.shared !== null || row.personal !== null) advance(row as Channel,cursor)
  }
  const snapshot = digest.digest('hex')
  function revision({ at, sequence }: Position) {
    const position = hash('sha256',JSON.stringify([snapshot,at,sequence]),'hex')
    return snapshot.slice(0,32) + position.slice(0,32)
  }
  if (sources !== 'all' && sourceCount !== keys.length ||
      cursor && (cursor.revision !== revision(cursor) || cursor.at !== heads[0]?.at || cursor.sequence !== heads[0]?.sequence))
    throw new AgentMuxError('Refresh the search. Check the selected sources, query and saved versions.', 'INVALID_CONTROL_REQUEST')
  if (cursor) take()
  return { heads, take, sourceCount, revision, version }
}

function archiveVersion(db: DatabaseSync) {
  const archive = db.prepare(`SELECT incarnation,token FROM context_identity
    CROSS JOIN personal_search_epoch WHERE personal_search_epoch.rowid=1`).get()
  if (!archive || typeof archive.incarnation !== 'string' || !(archive.token instanceof Uint8Array) || archive.token.length !== 16)
    throw new AgentMuxError('Search archive identity unavailable. Refresh the original archive and retry.', 'CONTROL_UNAVAILABLE')
  return createHash('sha256').update(archive.token).update(archive.incarnation).digest()
}

// Unlike a page cursor, a hit survives unrelated appends. A restore can reuse
// the entire source/sequence pair, and enrichment can change a row in place.
function hitVersion(archive: Uint8Array, key: string, sequence: number, native: string, data: string) {
  return createHash('sha256').update(archive).update(JSON.stringify([projectionVersion,key,sequence,native])).update(data).digest('hex')
}

function searchOriginal(db: DatabaseSync, sequence: number, data: string) {
  const original = parseContextSignal(JSON.parse(data))
  const event = personalDisplay(db,sequence,original)
  return { event, data: event === original ? data : JSON.stringify(event) }
}

export function checkSearchHit(db: DatabaseSync, source: ContextSource, sequence: number, expected: string) {
  const key = sourceKey(source)
  const row = db.prepare(`SELECT native,data FROM ${visibility(undefined,true).table} WHERE source=? AND seq=?`).get(key,sequence)
  if (row && db.prepare("SELECT 1 FROM sqlite_schema WHERE name='personal_search_epoch'").get()) {
    const archive = archiveVersion(db)
    try {
      const { data } = searchOriginal(db, sequence, String(row.data))
      if (expected === hitVersion(archive,key,sequence,String(row.native),data)) return
    } catch { /* A damaged original cannot confirm this hit. */ }
  }
  throw new AgentMuxError('This saved message changed. Refresh the search results.', 'INVALID_CONTROL_REQUEST')
}

export function searchHistory(db: DatabaseSync, input: Search, project: Project): Result {
  const { heads, take, sourceCount, revision, version } = candidates(db,input)
  const current = db.prepare(`SELECT native,data FROM ${visibility(undefined,true).table} WHERE source=? AND seq=?`)
  const match = matcher(input,project)
  const items: Hit[] = []
  let checked = 0, skipped = 0, unpositioned = 0
  let last: Candidate | undefined
  while (heads.length && checked + unpositioned < scanLimit && items.length < (input.limit ?? 10)) {
    const candidate = take()
    const { channel, at, sequence } = candidate
    if (!Number.isSafeInteger(at) || at < 0 || !Number.isSafeInteger(sequence) || sequence < 1) {
      unpositioned++
      continue
    }
    last = candidate
    checked += unpositioned + 1
    skipped += unpositioned
    unpositioned = 0
    const row = current.get(channel.source,sequence)!
    try {
      const { event, data } = searchOriginal(db,sequence,String(row.data))
      const matched = event.id === row.native && event.at === at ? match(candidate,personalSignal(event)) : null
      if (matched) {
        const hit = { ...matched, version: hitVersion(version,channel.source,sequence,event.id,data) }
        parseUserContextResult('context.search',{ items: [hit], checked: 1, sourceCount, next: null },input)
        items.push(hit)
      } else if (matched === null) skipped++
    } catch { skipped++ }
  }
  if (!heads.length) {
    checked += unpositioned
    skipped += unpositioned
  } else if (!last) {
    throw new AgentMuxError('No valid search position on this page. Narrow the saved sources or sent range and retry.', 'CONTROL_UNAVAILABLE')
  }
  const next = heads.length && last ? { at: last.at, sequence: last.sequence, revision: revision(last) } : null
  return { items, checked, ...(skipped && { skipped }), sourceCount, next }
}
