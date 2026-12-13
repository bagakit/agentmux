import { isDeepStrictEqual } from 'node:util'
import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { parseContextSignal, type ContextReadScope, type ContextSignal, type UserContextParamsMap } from '@agentmux/core'
import type { Collection } from './sources.js'

// An unreadable legacy record must not block index creation for every source.
// Keep it in the index below valid times so its own span remains unknown.
export const savedTime = "coalesce(CASE WHEN json_valid(data) THEN json_extract(data,'$.at') END,-1)"

/** Keep shared lookups on the original index even when a personal archive grows by millions of items. */
export const signalSchema = `
  CREATE TABLE IF NOT EXISTS personal_signals (
    seq INTEGER PRIMARY KEY, source TEXT NOT NULL REFERENCES channels(source), native TEXT NOT NULL,
    data TEXT NOT NULL, UNIQUE(source,native));
  CREATE INDEX IF NOT EXISTS by_personal ON personal_signals(source,seq);
  CREATE INDEX IF NOT EXISTS by_personal_at ON personal_signals(source,${savedTime});
  CREATE INDEX IF NOT EXISTS by_channel_at ON signals(source,${savedTime});
  CREATE TABLE IF NOT EXISTS past_signals (seq INTEGER PRIMARY KEY, source TEXT NOT NULL, data TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS past_metadata_native ON past_signals(source,json_extract(data,'$.id'))
    WHERE json_extract(data,'$.retained')='metadata';`

function metadata(event: ContextSignal): ContextSignal {
  const { id, kind, at, senderId, updatedAt, updatedAtUs } = event
  return { id, kind, at, senderId, text: '', retained: 'metadata', ...(event.edited && {edited:true}),
    ...(updatedAt === undefined ? {} : { updatedAt }), ...(updatedAtUs === undefined ? {} : { updatedAtUs }) }
}

function revision(event: ContextSignal) {
  return event.updatedAtUs ?? (event.updatedAt ?? event.at) * 1000
}

// Same native version, same original payload. A fuller projection can supply
// missing attributes, never replace existing evidence or classify a live event.
const personalDetails = ['senderName','threadId','parentId','mentions','resources'] as const
const sharedDetails = ['mentions'] as const
function completeDetails(saved: ContextSignal, item: ContextSignal, personal: boolean) {
  // Shared rereads can only tighten summary handling for a missed mention.
  if (!personal && (saved.mentions !== undefined || item.mentions === undefined)) return
  if (saved.id !== item.id || saved.at !== item.at || saved.senderId !== item.senderId ||
      saved.kind !== item.kind || saved.text !== item.text) return
  const fields = personal ? personalDetails : sharedDetails
  const missing = fields.filter(field => saved[field] === undefined && item[field] !== undefined)
  if (!missing.length) return
  const combined = { ...saved, ...Object.fromEntries(missing.map(field => [field,item[field]])) }
  // Two individually valid projections can exceed the public record budget together.
  try { return parseContextSignal(combined) } catch { return }
}

/** One current version per native item. A change retires the old position in the same transaction. */
export function appendSignals(db: DatabaseSync, key: string, access: Collection, events: ContextSignal[]) {
  if (!events.length) return 0
  const personal = 'generation' in access
  // Every writer uses this exact source's ceiling in the write transaction. Grants only
  // narrow reading. Disabling personal checks does not lift a configured retention limit.
  const limited = personal ? access.retention==='metadata' :
    db.prepare('SELECT retention FROM personal_sources WHERE source=?').get(key)?.retention==='metadata'
  const current = db.prepare(`SELECT seq,data,0 AS personal FROM signals WHERE source=? AND native=?
    UNION ALL SELECT seq,data,1 AS personal FROM personal_signals WHERE source=? AND native=?`)
  const table = personal ? 'personal_signals' : 'signals'
  const insert = db.prepare(`INSERT INTO ${table}(seq,source,native,data) VALUES (?,?,?,?)`)
  const archive = db.prepare('INSERT INTO past_signals(seq,source,data) VALUES (?,?,?)')
  const remove = [db.prepare('DELETE FROM signals WHERE seq=?'), db.prepare('DELETE FROM personal_signals WHERE seq=?')]
  const head = db.prepare(`SELECT MAX(IFNULL((SELECT MAX(seq) FROM signals),0),
    IFNULL((SELECT MAX(seq) FROM personal_signals),0)) AS seq`).get()!
  const initial = Number(head.seq)
  let next = initial
  let completed = 0
  let update: StatementSync | undefined
  for (const item of events) {
    let event = limited && !item.deleted ? metadata(item) : item
    const prior = current.get(key,event.id,key,event.id)
    if (prior) {
      const saved: ContextSignal = JSON.parse(String(prior.data))
      // The first verified creation time is the immutable boundary of an archive grant.
      if (saved.at !== event.at) event = { ...event, at: saved.at }
      // Only the shared adapter's own observation may promote a private version.
      const share = !personal && prior.personal && !!saved.deleted === !!event.deleted
      // Relocating an unchanged, already retained original is not a new capture.
      if (share && limited && isDeepStrictEqual(saved,item)) event=saved
      if (saved.deleted) {
        if (!share) continue
      } else if (!event.deleted) {
        const delta = revision(event) - revision(saved)
        const restore = saved.retained === 'metadata' && !event.retained
        // A confirmed edit outranks the unedited original at equal precision.
        const hadEdit = !!saved.edited || saved.updatedAtUs !== undefined
        const hasEdit = !!event.edited || event.updatedAtUs !== undefined
        if (delta < 0 || delta === 0 && hadEdit && !hasEdit) continue
        if (delta === 0 && hadEdit === hasEdit && !share && !restore) {
          // A personal reread must not add private details to an ordinary subscription.
          if (personal !== !!prior.personal || limited || saved.retained || event.retained) continue
          const combined = completeDetails(saved,item,personal)
          if (!combined) continue
          update ??= db.prepare(`UPDATE ${table} SET data=? WHERE seq=?`)
          update.run(JSON.stringify(combined),prior.seq!)
          completed++
          continue
        }
      }
      if (prior.data !== JSON.stringify(event)) archive.run(prior.seq!,key,prior.data!)
      remove[Number(prior.personal)]!.run(prior.seq!)
    }
    insert.run(++next,key,event.id,JSON.stringify(event))
  }
  return next - initial + completed
}

const allSignals = '(SELECT source,seq,native,data FROM signals UNION ALL SELECT source,seq,native,data FROM personal_signals)'

/** A bounded archive grant explicitly includes personal history. Live grants never touch that table. */
export function visibility(scope?: ContextReadScope, personal = false) {
  const range = scope?.range
  const table = personal || range ? allSignals : 'signals'
  return { table, condition: range ? " AND json_extract(data,'$.at')>=? AND json_extract(data,'$.at')<?" : '',
    args: range ? [range.from,range.to] : [] }
}

type PersonalHistory = UserContextParamsMap['context.history']

// seq is the rowid suffix of both (source, savedTime) indexes. SQLite does not
// seek a tuple bound on an expression index. Seek the remaining ties by rowid
// first, then seek earlier times only if the page still needs more records.
function sentRows(db: DatabaseSync, key: string, { after, beforeAt, range }: PersonalHistory, count: number) {
  function read(where: string, values: number[], take: number, ties = false) {
    return db.prepare(`SELECT seq,data,${savedTime} AS at FROM signals WHERE source=?${where}
      UNION ALL SELECT seq,data,${savedTime} AS at FROM personal_signals WHERE source=?${where}
      ORDER BY ${ties ? '' : 'at DESC,'}seq DESC LIMIT ?`)
      .all(key,...values,key,...values,take)
  }
  const rows = beforeAt !== undefined && after !== undefined && (!range || beforeAt >= range.from && beforeAt < range.to)
    ? read(` AND ${savedTime}=? AND seq<?`, [beforeAt, after], count, true) : []
  if (rows.length === count) return rows
  const end = range && (beforeAt === undefined || range.to < beforeAt) ? range.to : beforeAt
  const lower = range ? ` AND ${savedTime}>=?` : ''
  const upper = end === undefined ? '' : ` AND ${savedTime}<?`
  return rows.concat(read(lower+upper, [...(range ? [range.from] : []), ...(end === undefined ? [] : [end])], count-rows.length))
}

export function historyPage(db: DatabaseSync, key: string, after: number | undefined, limit: number, scope?: ContextReadScope,
  personal?: PersonalHistory) {
  const { table,condition,args } = visibility(scope,!!personal)
  const cursor = after === undefined ? '' : personal?.recent ? ' AND seq<?' : ' AND seq>?'
  const rows = personal?.order === 'sent' ? sentRows(db,key,personal,limit+1) :
    db.prepare(`SELECT seq,data FROM ${table} WHERE source=?${cursor}${condition}
      ORDER BY seq ${personal?.recent ? 'DESC' : 'ASC'} LIMIT ?`)
      .all(key,...(after === undefined ? [] : [after]),...args,limit+1)
  let remaining = 512 * 1024
  const events = rows.slice(0,limit).map(row => {
    const event = JSON.parse(String(row.data)) as ContextSignal
    if (personal?.recent && personal.bodies && (remaining -= Buffer.byteLength(String(row.data))) >= 0)
      return { ...publicSignal(event), truncated: false, sequence: Number(row.seq) }
    return { ...preview(event,scope?.read ?? 'full'), sequence:Number(row.seq) }
  })
  return { events, next: rows.length > limit ? events.at(-1)!.sequence : null }
}

// Channel-only evidence must not change the strict public history/read shape.
export function publicSignal({edited:_,automationEvent:__,...signal}:ContextSignal) { return signal }

// An empty mentions list records native mentions without a resolved recipient.
// Only an absent field allows text to pass through a summary grant.
export function allowsSummaryText(event: ContextSignal) {
  return event.kind === 'text' && event.mentions === undefined && !event.resources?.length
}

export function preview(event:ContextSignal, read:ContextReadScope['read']) {
  if (read === 'full') return { ...publicSignal(event), text:event.text.slice(0,240), truncated:event.text.length > 240 }
  const plain = read === 'summary' && allowsSummaryText(event)
  const { id, kind, at, senderId } = event
  return { id, kind, at, senderId, text: plain ? event.text.slice(0,240) : '',
    truncated: plain && event.text.length > 240, ...(event.deleted && { deleted:true as const }), ...(event.retained && { retained:event.retained }) }
}
