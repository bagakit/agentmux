import { isDeepStrictEqual } from 'node:util'
import type { DatabaseSync, SQLOutputValue, StatementSync } from 'node:sqlite'
import { AgentMuxError, parseContextSignal, type ContextReadScope, type ContextSignal, type UserContextChannel, type UserContextParamsMap } from '@agentmux/core'
import { bindMentions, mentionBindingsSchema, unboundSignal, withMentionBindings } from './mention-bindings.js'
import { noteArchivedVersion } from './message-versions-index.js'
import type { Collection } from './sources.js'

// An unreadable legacy record must not block index creation for every source.
// Keep it in the index below valid times so its own span remains unknown.
export const savedTime = "coalesce(CASE WHEN json_valid(data) THEN json_extract(data,'$.at') END,-1)"

// Standalone messages already have a unique (source,native) lookup. Only
// index actual relationships, and never infer a root from message text.
export const topic = "CASE WHEN json_valid(data) THEN coalesce(json_extract(data,'$.threadId'),json_extract(data,'$.parentId')) END"
export const parentId = "CASE WHEN json_valid(data) THEN json_extract(data,'$.parentId') END"

const replyIndexes = [
  { table: 'signals', name: 'by_channel_parent', time: 'by_channel_at' },
  { table: 'personal_signals', name: 'by_personal_parent', time: 'by_personal_at' }
] as const

export function replyTables(db: DatabaseSync, includePersonal: boolean) {
  return replyIndexes.slice(0, includePersonal ? 2 : 1).map(index => ({
    ...index, indexed: db.prepare(`PRAGMA index_list(${index.table})`).all().some(row => row.name === index.name)
  }))
}

export function prepareReplyIndexes(db: DatabaseSync, key: string, withinQuota: () => boolean) {
  if (db.isTransaction) return
  try {
    const missing = replyTables(db, true).filter(index => !index.indexed)
    if (!missing.length) return
    const grant = db.prepare(`SELECT MAX(json_type(s.grant_json,'$.scope.range') IS NOT NULL) AS archive
      FROM subscriptions s LEFT JOIN context_delivery d ON d.subscription=s.id
      WHERE s.source=? AND s.active=1 AND coalesce(d.receiving,1)=1
        AND coalesce(json_extract(s.grant_json,'$.scope.read'),'full')='full'`).get(key)
    if (grant?.archive == null) return
    for (const { table, name } of missing) {
      if (table === 'personal_signals' && !grant.archive) continue
      if (!withinQuota()) return
      db.exec('BEGIN IMMEDIATE')
      db.exec(`CREATE INDEX IF NOT EXISTS ${name} ON ${table}(source,${parentId},${savedTime}) WHERE ${parentId} IS NOT NULL`)
      db.exec(withinQuota() ? 'COMMIT' : 'ROLLBACK')
    }
  } catch {
    if (db.isTransaction) db.exec('ROLLBACK')
  }
}

/** Keep shared lookups on the original index even when a personal archive grows by millions of items. */
export const signalSchema = `
  CREATE TABLE IF NOT EXISTS personal_signals (
    seq INTEGER PRIMARY KEY, source TEXT NOT NULL REFERENCES channels(source), native TEXT NOT NULL,
    data TEXT NOT NULL, UNIQUE(source,native));
  CREATE INDEX IF NOT EXISTS by_personal ON personal_signals(source,seq);
  CREATE INDEX IF NOT EXISTS by_personal_at ON personal_signals(source,${savedTime});
  CREATE INDEX IF NOT EXISTS by_channel_at ON signals(source,${savedTime});
  CREATE INDEX IF NOT EXISTS by_personal_topic ON personal_signals(source,${topic},${savedTime}) WHERE ${topic} IS NOT NULL;
  CREATE INDEX IF NOT EXISTS by_channel_topic ON signals(source,${topic},${savedTime}) WHERE ${topic} IS NOT NULL;
  CREATE TABLE IF NOT EXISTS personal_signal_hints (
    seq INTEGER PRIMARY KEY REFERENCES signals(seq) ON DELETE CASCADE, hints TEXT NOT NULL);
  ${mentionBindingsSchema}
  CREATE TABLE IF NOT EXISTS signal_summary_limits (seq INTEGER PRIMARY KEY);
  CREATE TABLE IF NOT EXISTS past_signals (seq INTEGER PRIMARY KEY, source TEXT NOT NULL, data TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS past_metadata_native ON past_signals(source,json_extract(data,'$.id'))
    WHERE json_extract(data,'$.retained')='metadata';`

function metadata(event: ContextSignal): ContextSignal {
  const { id, kind, at, senderId, updatedAt, updatedAtUs } = event
  const status = event.deleted ? { deleted: true as const } : { retained: 'metadata' as const }
  return { id, kind, at, senderId, text: '', ...status, ...(event.edited && {edited:true}),
    ...(updatedAt === undefined ? {} : { updatedAt }), ...(updatedAtUs === undefined ? {} : { updatedAtUs }) }
}

export function revision(event: ContextSignal) {
  return event.updatedAtUs ?? (event.updatedAt ?? event.at) * 1000
}

export function personalSignal(event: ContextSignal) {
  if (!event.automationEvent) return event
  const { automationEvent:_, automationKey:_key, ...signal } = event
  return signal
}

function summaryRestrictions(db: DatabaseSync, key: string) {
  let lookup: StatementSync | undefined
  let hooks = false
  return (sequence: number) => {
    if (!lookup) {
      hooks = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='hook_hits'").get()
      lookup = db.prepare(`SELECT 1 FROM signal_summary_limits WHERE seq=?${hooks ? `
          UNION ALL SELECT 1 FROM hook_hits AS hits INDEXED BY hook_versions
            JOIN hook_batches AS batch ON batch.id=hits.batch AND batch.event='mention'
            JOIN context_ready AS receipt ON receipt.id=hits.batch AND receipt.subscription=hits.subscription
            JOIN subscriptions AS grant_row ON grant_row.id=hits.subscription AND grant_row.source=?
            WHERE hits.seq=?` : ''} LIMIT 1`)
    }
    return !!(hooks ? lookup.get(sequence,key,sequence) : lookup.get(sequence))
  }
}

export function restrictExistingSummaries(db: DatabaseSync, key: string, events: ContextSignal[]) {
  if (!events.length) return 0
  const current = db.prepare(`SELECT seq,data FROM signals WHERE source=? AND native=?
    UNION ALL SELECT seq,data FROM personal_signals WHERE source=? AND native=?`)
  const restrict = db.prepare('INSERT INTO signal_summary_limits(seq) VALUES (?) ON CONFLICT DO NOTHING')
  let changed = 0
  for (const event of events) {
    const row = current.get(key,event.id,key,event.id)
    if (!row) continue
    const saved: ContextSignal = JSON.parse(String(row.data))
    if (saved.deleted || saved.at !== event.at || saved.kind !== event.kind || saved.senderId !== event.senderId ||
        revision(saved) !== revision(event) || !!saved.edited !== !!event.edited || !allowsSummaryText(saved)) continue
    changed += Number(restrict.run(row.seq!).changes)
  }
  return changed
}

// Same native version, same original payload. A fuller projection can supply
// missing attributes, never replace existing evidence or classify a live event.
const personalDetails = ['senderName','threadId','parentId','mentions','nativeType'] as const
const sharedDetails = ['mentions'] as const
type ResourceKeys = UserContextChannel['resourceKeys']
function refreshedResources(saved: ContextSignal, item: ContextSignal, resourceKeys: ResourceKeys,
  mentionLabels: ContextSignal['mentionLabels']) {
  if (!item.resources && !saved.resources) return
  const previous = new Set(saved.resources)
  const confirmed = new Set(item.resources)
  if ([...previous].every(key => confirmed.has(key))) return confirmed.size > previous.size ? [...confirmed] : undefined
  if (!resourceKeys) return
  try {
    const keys = resourceKeys({ kind:saved.kind, text:saved.text, ...(mentionLabels && {mentionLabels}) })
    if (keys && isDeepStrictEqual(new Set(keys),confirmed)) return [...confirmed]
  } catch {}
}

function completeDetails(saved: ContextSignal, item: ContextSignal, personal: boolean, resourceKeys: ResourceKeys) {
  // Shared rereads can only tighten summary handling for a missed mention.
  if (!personal && (saved.mentions !== undefined || item.mentions === undefined)) return
  if (saved.id !== item.id || saved.at !== item.at || saved.senderId !== item.senderId ||
      saved.kind !== item.kind || saved.text !== item.text) return
  const fields = personal ? personalDetails : sharedDetails
  const missing = fields.filter(field => saved[field] === undefined && item[field] !== undefined)
  const mentionLabels = personal ? richerLabels(saved,item) : undefined
  const resources = personal && refreshedResources(saved,item,resourceKeys,mentionLabels ?? saved.mentionLabels)
  if (!missing.length && !resources && !mentionLabels) return
  const combined = { ...saved, ...Object.fromEntries(missing.map(field => [field,item[field]])),
    ...(mentionLabels && {mentionLabels}), ...(resources && { resources }) }
  if (resources && !resources.length) delete combined.resources
  // Two individually valid projections can exceed the public record budget together.
  try { return parseContextSignal(combined) } catch { return }
}

// A shared row can be the sole current copy of an original. Its personal
// display evidence is private and lives only as long as that exact sequence.
type Hints = Pick<ContextSignal, 'senderName' | 'nativeType' | 'mentionLabels' | 'mentions'>
const hintReaders = new WeakMap<DatabaseSync, StatementSync>()

// Only a fresh, complete set can add a second spelling for a native
// mention. Never join independently observed lists or change a saved name.
function richerLabels(base: Hints, extra: Hints) {
  const labels = extra.mentionLabels
  if (!labels || !extra.mentions || labels.length <= (base.mentionLabels?.length ?? 0)) return
  if (base.mentions && !isDeepStrictEqual(base.mentions,extra.mentions)) return
  if (!base.mentionLabels) return labels
  const names = new Map(labels.map(({key,name}) => [key,name]))
  if (base.mentionLabels.every(({key,name}) => names.get(key) === name)) return labels
}

function displayHints(base: ContextSignal, extra: Hints): Hints {
  const hints: Hints = {}
  if (!base.senderName && extra.senderName) hints.senderName = extra.senderName
  if (!base.nativeType && extra.nativeType) hints.nativeType = extra.nativeType
  const labels = richerLabels(base,extra)
  if (labels && extra.mentions) {
    hints.mentionLabels = labels
    hints.mentions = extra.mentions
  }
  return hints
}

export function personalDisplay(db: DatabaseSync, sequence: number, event: ContextSignal, identified = false): ContextSignal {
  if (event.retained || event.deleted || event.kind === 'document') return event
  let reader = hintReaders.get(db)
  if (!reader) {
    reader = db.prepare('SELECT hints FROM personal_signal_hints WHERE seq=?')
    hintReaders.set(db,reader)
  }
  const saved = reader.get(sequence)
  const display = withPersonalHints(event, saved && String(saved.hints))
  return identified ? withMentionBindings(db,sequence,display) : display
}

export function withPersonalHints(event: ContextSignal, encoded?: string): ContextSignal {
  if (!encoded) return event
  try {
    const hints = displayHints(event, JSON.parse(encoded))
    return parseContextSignal({ ...event, ...hints })
  } catch { return event }
}

function rememberDisplay(db: DatabaseSync, sequence: number, base: ContextSignal, personal: ContextSignal) {
  if (base.retained || base.deleted || personal.retained || personal.deleted ||
      !(personal.senderName || personal.nativeType || personal.mentionLabels)) return false
  const current = personalDisplay(db,sequence,base)
  const addition = displayHints(current,personal)
  if (!Object.keys(addition).length) return false
  // Preserve the first confirmed label, even when a later profile differs.
  const hints = displayHints(base,{ ...current, ...addition })
  try { parseContextSignal({ ...base, ...hints }) } catch { return false }
  db.prepare('INSERT OR REPLACE INTO personal_signal_hints(seq,hints) VALUES (?,?)').run(sequence,JSON.stringify(hints))
  return true
}

export type AddedTopic = { sequence: number; threadId: string; at: number }

/** One current version per native item. A change retires the old position in the same transaction. */
export function appendSignals(db: DatabaseSync, key: string, access: Collection | 'existing', events: ContextSignal[],
  resourceKeys?: ResourceKeys, addedTopics?: AddedTopic[]) {
  if (!events.length) return 0
  const personal = access !== 'existing' && 'generation' in access
  const activity = personal ? access.check?.activity : undefined
  // Every writer uses this exact source's ceiling in the write transaction. Grants only
  // narrow reading. Disabling personal checks does not lift a configured retention limit.
  const limited = personal ? access.retention==='metadata' :
    db.prepare('SELECT retention FROM personal_sources WHERE source=?').get(key)?.retention==='metadata'
  const current = db.prepare(`SELECT seq,data,0 AS personal FROM signals WHERE source=? AND native=?
    UNION ALL SELECT seq,data,1 AS personal FROM personal_signals WHERE source=? AND native=?`)
  const table = personal ? 'personal_signals' : 'signals'
  const insert = db.prepare(`INSERT INTO ${table}(seq,source,native,data) VALUES (?,?,?,?)`)
  let privateInsert: StatementSync | undefined
  const archive = db.prepare('INSERT INTO past_signals(seq,source,data) VALUES (?,?,?)')
  const remove = [db.prepare('DELETE FROM signals WHERE seq=?'), db.prepare('DELETE FROM personal_signals WHERE seq=?')]
  const head = db.prepare(`SELECT MAX(IFNULL((SELECT MAX(seq) FROM signals),0),
    IFNULL((SELECT MAX(seq) FROM personal_signals),0)) AS seq`).get()!
  const initial = Number(head.seq)
  const restricted = summaryRestrictions(db,key)
  const withhold = db.prepare('INSERT INTO signal_summary_limits(seq) VALUES (?) ON CONFLICT DO NOTHING')
  const forget = db.prepare('DELETE FROM signal_summary_limits WHERE seq=?')
  let next = initial
  let completed = 0
  let update: StatementSync | undefined
  let moveExtras: StatementSync[] | undefined
  let moveMedia: StatementSync | null | undefined
  for (const original of events) {
    let withheld = !allowsSummaryText(original)
    const item = unboundSignal(personalSignal(original))
    let event = limited ? metadata(item) : personal ? item : withoutLabels(item)
    const prior = current.get(key,event.id,key,event.id)
    let promoted: ContextSignal | undefined
    // Corrections must retire an existing version in its own archive. Only
    // a subsequently admitted shared page can make a private item live.
    if (access === 'existing' && !prior) continue
    if (prior) {
      const saved: ContextSignal = JSON.parse(String(prior.data))
      // The first verified creation time is the immutable boundary of an archive grant.
      if (saved.at !== event.at) event = { ...event, at: saved.at }
      // Only the shared adapter's own observation may promote a private version.
      const share = access !== 'existing' && !personal && prior.personal && !!saved.deleted === !!event.deleted
      // Relocating an unchanged, already retained original is not a new capture.
      if (share && limited && isDeepStrictEqual(withoutLabels(saved),withoutLabels(item))) event=withoutLabels(saved)
      if (saved.deleted) {
        if (!share) continue
      } else if (!event.deleted) {
        const delta = revision(event) - revision(saved)
        const restore = saved.retained === 'metadata' && !event.retained
        // A confirmed edit outranks the unedited original at equal precision.
        const hadEdit = !!saved.edited || saved.updatedAtUs !== undefined
        const hasEdit = !!event.edited || event.updatedAtUs !== undefined
        if (delta < 0 || delta === 0 && hadEdit && !hasEdit) continue
        if (delta === 0 && hadEdit === hasEdit) {
          const same = saved.id === item.id && saved.at === item.at && saved.senderId === item.senderId && saved.kind === item.kind
          if (!share && !restore) {
            if (!same) continue
            const enriched = personal && !prior.personal && !limited && saved.text === item.text &&
              rememberDisplay(db,Number(prior.seq),saved,item)
            // A personal reread must not add private details to an ordinary subscription.
            const combined = personal === !!prior.personal && !limited && !saved.retained && !event.retained
              ? completeDetails(saved,item,personal,resourceKeys) : undefined
            if (combined) {
              update ??= db.prepare(`UPDATE ${table} SET data=? WHERE seq=?`)
              update.run(JSON.stringify(combined),prior.seq!)
              if (!saved.threadId && combined.threadId && combined.kind !== 'document')
                addedTopics?.push({ sequence: Number(prior.seq), threadId: combined.threadId, at: combined.at })
            }
            const bound = personal && !limited && saved.text === item.text && original.mentionLabels?.some(label => label.senderId) &&
              bindMentions(db,key,Number(prior.seq),personalDisplay(db,Number(prior.seq),combined ?? saved,true),original)
            if (combined || enriched || bound) completed++
            if (withheld && allowsSummaryText(saved)) {
              if (combined && !allowsSummaryText(combined)) forget.run(prior.seq!)
              else withhold.run(prior.seq!)
            }
            continue
          }
          if (share && same && saved.text === event.text)
            promoted = saved.mentionLabels ? personalDisplay(db,Number(prior.seq),saved,true) : saved
          if (same && allowsSummaryText(event)) withheld ||= !allowsSummaryText(saved) || restricted(Number(prior.seq))
        }
      }
      if (prior.data !== JSON.stringify(event)) {
        archive.run(prior.seq!,key,prior.data!)
        noteArchivedVersion(db,Number(prior.seq))
      }
      if (allowsSummaryText(saved)) forget.run(prior.seq!)
      // A shared reread can move the same original between tables. Carry
      // only committed private hints, never a pending lookup or a new version.
      if (promoted && !event.retained && !event.deleted) {
        moveExtras ??= ['personal_reactions', 'personal_message_details'].flatMap(name =>
          db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name)
            ? [db.prepare(`UPDATE ${name} SET seq=?,claim=NULL WHERE seq=? AND data IS NOT NULL`)] : [])
        for (const move of moveExtras) move.run(next + 1, prior.seq!)
        // Preserve the private files still declared by this exact revision.
        // Deleting the previous row below retires all other file references.
        if (promoted.resources?.length && event.resources?.length) {
          if (moveMedia === undefined) {
            moveMedia = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='personal_media_files'").get()
              ? db.prepare(`UPDATE personal_media_files SET seq=? WHERE source=? AND seq=?
                  AND resource IN (SELECT value FROM json_each(?))`)
              : null
          }
          moveMedia?.run(next + 1, key, prior.seq!, JSON.stringify(event.resources))
        }
      }
      remove[Number(prior.personal)]!.run(prior.seq!)
    }
    const writer = access === 'existing' && prior?.personal
      ? privateInsert ??= db.prepare('INSERT INTO personal_signals(seq,source,native,data) VALUES (?,?,?,?)')
      : insert
    writer.run(++next,key,event.id,JSON.stringify(event))
    // Only an inserted version counts. Its immutable send time excludes old
    // edits and an overlap that only supplied extra display details.
    if (activity && event.at <= Date.now() && event.at > (activity.latest ?? -1)) activity.latest = event.at
    if (promoted) {
      rememberDisplay(db,next,event,unboundSignal(promoted))
      if (promoted.mentionLabels?.some(label => label.senderId))
        bindMentions(db,key,next,personalDisplay(db,next,event),promoted)
    } else if (personal && !limited) bindMentions(db,key,next,event,original)
    if (withheld && !event.deleted && allowsSummaryText(event)) withhold.run(next)
  }
  return next - initial + completed
}

const allSignals = '(SELECT source,seq,native,data FROM signals UNION ALL SELECT source,seq,native,data FROM personal_signals)'
const datedSignals = `(SELECT source,seq,data FROM signals INDEXED BY by_channel_at
  UNION ALL SELECT source,seq,data FROM personal_signals INDEXED BY by_personal_at)`

/** A bounded archive grant explicitly includes personal history. Live grants never touch that table. */
export function visibility(scope?: ContextReadScope, personal = false) {
  const range = scope?.range
  const table = personal || range ? allSignals : 'signals'
  return { table, condition: range ? ` AND ${savedTime}>=? AND ${savedTime}<?` : '',
    args: range ? [range.from,range.to] : [] }
}

type PersonalHistory = UserContextParamsMap['context.history']

function arrivalQuery(db: DatabaseSync, key: string, after: number | undefined, scope?: ContextReadScope, personal?: PersonalHistory) {
  const visible = visibility(scope,!!personal)
  const cursor = after === undefined ? '' : personal?.recent ? ' AND seq<?' : ' AND seq>?'
  const where = `WHERE source=?${cursor}`
  const values = after === undefined ? [key] : [key,after]
  const range = scope?.range
  if (!range) return { table:visible.table, where, values }
  if (after && !db.prepare(`SELECT 1 FROM ${allSignals} ${where} LIMIT 1`).get(...values)) return
  const outside = `SELECT seq FROM ${datedSignals} WHERE source=? AND ${savedTime}<?
    UNION ALL SELECT seq FROM ${datedSignals} WHERE source=? AND ${savedTime}>=?`
  const args = [key,range.from,key,range.to]
  const probe = db.prepare(`SELECT
    EXISTS(SELECT seq FROM ${datedSignals} WHERE source=?${visible.condition} LIMIT 1 OFFSET ?) AS inside,
    EXISTS(${outside} LIMIT 1 OFFSET ?) AS outside`)
  for (let offset = 1; ; offset *= 2) {
    const size = probe.get(key,...visible.args,offset,...args,offset)!
    if (!size.inside) return { table:datedSignals, where:where+visible.condition, values:[...values,...visible.args] }
    if (!size.outside) return { table:allSignals, where:`${where} AND seq NOT IN (${outside})`, values:[...values,...args] }
  }
}

export function visibleSequence(db: DatabaseSync, key: string, scope?: ContextReadScope, reviewed?: number) {
  if (reviewed === 0 && scope?.range) {
    const { condition,args } = visibility(scope)
    const first = db.prepare(`SELECT seq FROM ${datedSignals} WHERE source=? AND seq>0${condition} LIMIT 1`).get(key,...args)
    return Number(first?.seq ?? 0)
  }
  const query = arrivalQuery(db,key,reviewed,scope)
  if (!query) return 0
  const order = reviewed === undefined ? ' ORDER BY seq DESC' : ''
  const row = db.prepare(`SELECT seq FROM ${query.table} AS available ${query.where}${order} LIMIT 1`).get(...query.values)
  return Number(row?.seq ?? 0)
}

function referenceRows(db: DatabaseSync, key: string, sequence: number) {
  const rows = db.prepare(`WITH current AS MATERIALIZED (
    SELECT seq,data,${savedTime} AS at FROM ${allSignals} WHERE source=? AND seq=?
  ), links AS (
    SELECT json_extract(data,'$.parentId') AS parent,json_extract(data,'$.threadId') AS root FROM current
    WHERE json_extract(data,'$.deleted') IS NULL AND json_extract(data,'$.retained') IS NULL
      AND json_extract(data,'$.kind')!='document'
  ), related AS MATERIALIZED (
    SELECT seq,data,at FROM current
    UNION ALL
    SELECT seq,data,${savedTime} AS at FROM ${allSignals}
      WHERE source=? AND native IN (SELECT parent FROM links UNION ALL SELECT root FROM links)
      AND seq!=? AND (native=(SELECT parent FROM links) OR coalesce(json_extract(data,'$.threadId'),native)=native)
  )
  SELECT seq,data,at FROM related ORDER BY at DESC,seq DESC`).all(key,sequence,key,sequence)
  if (!rows.length) throw new AgentMuxError('This version is no longer in the chat. Refresh messages.', 'INVALID_CONTROL_REQUEST')
  return rows
}

export function sentRows(db: DatabaseSync, key: string, request: PersonalHistory, count: number) {
  return sentPage(db,key,request,count).rows
}

// seq is the rowid suffix of both (source, savedTime) indexes. SQLite does not
// seek a tuple bound on an expression index. Seek the remaining ties by rowid
// first, then seek earlier times only if the page still needs more records.
function sentPage(db: DatabaseSync, key: string, { after, beforeAt, range, topicId, anchor, referencesOf, newer }: PersonalHistory, count: number) {
  if (referencesOf !== undefined) return { rows: referenceRows(db,key,referencesOf) }
  function read(where: string, values: number[], take: number, ties = false, order: 'ASC' | 'DESC' = 'DESC') {
    const select = ['signals','personal_signals'].flatMap(table => {
      const base = `SELECT seq,data,${savedTime} AS at FROM ${table} WHERE source=?`
      return topicId ? [base + ` AND ${topic}=?`, base + ` AND native=? AND ${topic} IS NULL`] : [base]
    })
    const args = select.flatMap(() => topicId ? [key,topicId,...values] : [key,...values])
    return db.prepare(select.map(sql => sql + where).join(' UNION ALL ') +
      ` ORDER BY ${ties ? '' : 'at ' + order + ','}seq ${order} LIMIT ?`).all(...args,take)
  }
  if (anchor !== undefined) {
    const target = db.prepare(`SELECT ${savedTime} AS at FROM ${allSignals} WHERE source=? AND seq=?`).get(key,anchor)
    if (!target) throw new AgentMuxError('This version is no longer in the chat. Refresh the results.', 'INVALID_CONTROL_REQUEST')
    beforeAt = Number(target.at)
    after = anchor
    if (newer && newer !== true) {
      const {at,sequence} = newer
      if (at < beforeAt || at === beforeAt && sequence < anchor || sequence === anchor && at !== beforeAt)
        throw new AgentMuxError('Choose a newer cursor from this saved chat.', 'INVALID_CONTROL_REQUEST')
      // Fetch the closest neighbors, then restore descending wire order. The
      // lookahead belongs to the next request and must never displace a tie.
      const rows = adjacent(at, sequence, count, 'ASC')
      const more = rows.length === count
      if (more) rows.pop()
      return {rows: rows.reverse(), newer: more ? edge(rows[0]!) : null}
    }
  }
  function edge(row: Record<string,SQLOutputValue>) {
    return {at:Number(row.at), sequence:Number(row.seq)}
  }
  // Center and both half-windows must stay on the same source. Include the
  // center on the older side so even a one-row request returns the hit.
  function adjacent(at:number, seq:number, take:number, order:'ASC'|'DESC') {
    const op = order === 'ASC' ? '>' : '<'
    const equal = order === 'DESC' && anchor !== undefined ? '=' : ''
    const tied = read(` AND ${savedTime}=? AND seq${op}${equal}?`, [at,seq], take, true, order)
    if (tied.length >= take) return tied
    return tied.concat(read(` AND ${savedTime}${op}?`,[at],take-tied.length,false,order))
  }
  if (!range && beforeAt !== undefined && after !== undefined) {
    const above = Math.floor((count-1)/2)
    const rows = anchor === undefined ? [] : adjacent(beforeAt,anchor,above + Number(!!newer),'ASC')
    const more = !!newer && rows.length > above
    if (more) rows.pop()
    rows.reverse()
    rows.push(...adjacent(beforeAt,after,count-rows.length,'DESC'))
    return {rows, ...(newer && {newer: more ? edge(rows[0]!) : null})}
  }
  const rows = beforeAt !== undefined && after !== undefined && range && beforeAt >= range.from && beforeAt < range.to
    ? read(` AND ${savedTime}=? AND seq<?`, [beforeAt,after],count,true) : []
  if (rows.length === count) return {rows}
  if (!range) return {rows:read('',[],count)}
  const end = Math.min(range.to,beforeAt ?? range.to)
  return {rows:rows.concat(read(` AND ${savedTime}>=? AND ${savedTime}<?`,[range.from,end],count-rows.length))}
}

export type SignalRead = { event: ContextSignal; withheld: boolean }

export function signalReader(db: DatabaseSync, key: string, read: ContextReadScope['read']) {
  const restricted = summaryRestrictions(db,key)
  return (row: Record<string, SQLOutputValue>): SignalRead => {
    const event: ContextSignal = JSON.parse(String(row.data))
    const withheld = read === 'summary' && !event.deleted && !event.retained &&
      (!allowsSummaryText(event) || restricted(Number(row.seq)))
    return {event,withheld}
  }
}

function arrivalRows(db: DatabaseSync, key: string, after: number | undefined, count: number, scope?: ContextReadScope,
  personal?: PersonalHistory) {
  const query = arrivalQuery(db,key,after,scope,personal)
  if (!query) return []
  const order = personal?.recent ? 'DESC' : 'ASC'
  const page = `FROM ${query.table} ${query.where} ORDER BY seq ${order} LIMIT ?`
  if (!scope?.range) return db.prepare(`SELECT seq,data ${page}`).all(...query.values,count)
  return db.prepare(`SELECT seq,data FROM ${allSignals} WHERE source=? AND seq IN (SELECT seq ${page}) ORDER BY seq ${order}`)
    .all(key,...query.values,count)
}

export function historyPage(db: DatabaseSync, key: string, after: number | undefined, limit: number, scope?: ContextReadScope,
  personal?: PersonalHistory) {
  const {rows,newer} = personal?.order === 'sent' ? sentPage(db,key,personal,limit+1) :
    {rows:arrivalRows(db,key,after,limit+1,scope,personal),newer:undefined}
  let remaining = 512 * 1024
  const read = scope?.read ?? 'full'
  const decode = signalReader(db,key,read)
  const events = rows.slice(0,limit).map(row => {
    const {event,withheld} = decode(row)
    const sequence = Number(row.seq)
    if (personal?.recent && personal.bodies) {
      const display = personalDisplay(db,sequence,event,personal.presentation === 'identified')
      remaining -= Buffer.byteLength(display === event ? String(row.data) : JSON.stringify(display))
      // A short preview already contains the complete body. Keep its display
      // hints until the channel projects the text, then strip them at the port.
      if (remaining >= 0 || display.text.length <= 240)
        return { ...personalSignal(display), truncated: false, sequence }
    }
    return { ...preview(event,withheld ? 'metadata' : read), sequence,
      ...(personal?.bodies && event.edited && !event.deleted && !event.retained && { edited:true as const }) }
  })
  return { events, next: rows.length > limit ? events.at(-1)!.sequence : null, ...(newer !== undefined && {newer}) }
}

export function withoutLabels<T extends ContextSignal>({mentionLabels:_,nativeType:__,...signal}:T) { return signal }
// Edit evidence is private. Shared reads keep the original public wire shape.
export function publicSignal({edited:_,...event}:ContextSignal) { return withoutLabels(personalSignal(event)) }

// An empty mentions list records native mentions without a resolved recipient.
// Only an absent field allows text to pass through a summary grant.
export function allowsSummaryText(event: ContextSignal) {
  return event.kind === 'text' && event.automationEvent !== 'mention' && event.mentions === undefined && !event.resources?.length
}

export function textPrefix(value: string, limit: number) {
  return value.slice(0, limit).replace(/\p{Surrogate}$/u, '')
}

export function previewText(value: string, truncated = false) {
  return { text: textPrefix(value, 240), truncated: truncated || value.length > 240 }
}

export function preview(event:ContextSignal, read:ContextReadScope['read']) {
  if (read === 'full') return { ...publicSignal(event), ...previewText(event.text) }
  const plain = read === 'summary' && allowsSummaryText(event)
  const { id, kind, at, senderId } = event
  return { id, kind, at, senderId, ...previewText(plain ? event.text : ''),
    ...(event.deleted && { deleted:true as const }), ...(event.retained && { retained:event.retained }) }
}
