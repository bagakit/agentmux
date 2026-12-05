import type { DatabaseSync } from 'node:sqlite'
import type { ContextReadScope, ContextSignal } from '@agentmux/core'
import type { Collection } from './sources.js'

/** Keep shared lookups on the original index even when a personal archive grows by millions of items. */
export const signalSchema = `
  CREATE TABLE IF NOT EXISTS personal_signals (
    seq INTEGER PRIMARY KEY, source TEXT NOT NULL REFERENCES channels(source), native TEXT NOT NULL,
    data TEXT NOT NULL, UNIQUE(source,native));
  CREATE INDEX IF NOT EXISTS by_personal ON personal_signals(source,seq);
  CREATE TABLE IF NOT EXISTS past_signals (seq INTEGER PRIMARY KEY, source TEXT NOT NULL, data TEXT NOT NULL);`

function metadata(event: ContextSignal): ContextSignal {
  const { id, kind, at, senderId, updatedAt, updatedAtUs } = event
  return { id, kind, at, senderId, text: '', retained: 'metadata',
    ...(updatedAt === undefined ? {} : { updatedAt }), ...(updatedAtUs === undefined ? {} : { updatedAtUs }) }
}

function revision(event: ContextSignal) {
  return event.updatedAtUs ?? (event.updatedAt ?? event.at) * 1000
}

/** One current version per native item. A change retires the old position in the same transaction. */
export function appendSignals(db: DatabaseSync, key: string, access: Collection, events: ContextSignal[]) {
  if (!events.length) return
  const personal = 'generation' in access
  const current = db.prepare(`SELECT seq,data,0 AS personal FROM signals WHERE source=? AND native=?
    UNION ALL SELECT seq,data,1 AS personal FROM personal_signals WHERE source=? AND native=?`)
  const insert = db.prepare(`INSERT INTO ${personal ? 'personal_signals' : 'signals'}(seq,source,native,data) VALUES (?,?,?,?)`)
  const archive = db.prepare('INSERT INTO past_signals(seq,source,data) VALUES (?,?,?)')
  const remove = [db.prepare('DELETE FROM signals WHERE seq=?'), db.prepare('DELETE FROM personal_signals WHERE seq=?')]
  const head = db.prepare(`SELECT MAX(IFNULL((SELECT MAX(seq) FROM signals),0),
    IFNULL((SELECT MAX(seq) FROM personal_signals),0)) AS seq`).get()!
  let next = Number(head.seq)
  for (const item of events) {
    let event = personal && access.retention === 'metadata' && !item.deleted ? metadata(item) : item
    const prior = current.get(key,event.id,key,event.id)
    if (prior) {
      const saved: ContextSignal = JSON.parse(String(prior.data))
      // The first verified creation time is the immutable boundary of an archive grant.
      if (saved.at !== event.at) event = { ...event, at: saved.at }
      // Only the shared adapter's own observation may promote a private version.
      const share = !personal && prior.personal && !!saved.deleted === !!event.deleted
      if (saved.deleted) {
        if (!share) continue
      } else if (!event.deleted) {
        const delta = revision(event) - revision(saved)
        const restore = saved.retained === 'metadata' && !event.retained
        if (delta < 0 || delta === 0 && !share && !restore) continue
      }
      if (prior.data !== JSON.stringify(event)) archive.run(prior.seq!,key,prior.data!)
      remove[Number(prior.personal)]!.run(prior.seq!)
    }
    insert.run(++next,key,event.id,JSON.stringify(event))
  }
}

const allSignals = '(SELECT source,seq,data FROM signals UNION ALL SELECT source,seq,data FROM personal_signals)'

/** A bounded archive grant explicitly includes personal history. Live grants never touch that table. */
export function visibility(scope?: ContextReadScope, personal = false) {
  const range = scope?.range
  const table = personal || range ? allSignals : 'signals'
  return { table, condition: range ? " AND json_extract(data,'$.at')>=? AND json_extract(data,'$.at')<?" : '',
    args: range ? [range.from,range.to] : [] }
}

export function historyPage(db: DatabaseSync, key: string, after: number, limit: number, scope?: ContextReadScope, personal = false) {
  const { table,condition,args } = visibility(scope,personal)
  const rows = db.prepare(`SELECT seq,data FROM ${table} WHERE source=? AND seq>?${condition} ORDER BY seq LIMIT ?`)
    .all(key,after,...args,limit+1)
  const events = rows.slice(0,limit).map(row => {
    const event = JSON.parse(String(row.data)) as ContextSignal
    if (!scope || scope.read === 'full')
      return { ...event, text: event.text.slice(0,240), truncated: event.text.length > 240, sequence: row.seq }
    // A media or rich-text body can itself contain native attachment keys and user references.
    const plain = scope.read === 'summary' && event.kind === 'text' && !event.mentions?.length && !event.resources?.length
    const { id, kind, at, senderId } = event
    return { id, kind, at, senderId, sequence: row.seq, text: plain ? event.text.slice(0,240) : '',
      truncated: plain && event.text.length > 240, ...(event.deleted && { deleted:true }), ...(event.retained && { retained:event.retained }) }
  })
  return { events, next: rows.length > limit ? events.at(-1)!.sequence : null }
}
