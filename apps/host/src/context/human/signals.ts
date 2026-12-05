import type { DatabaseSync } from 'node:sqlite'
import type { ContextRange, ContextSignal } from '@agentmux/core'
import type { Collection } from './sources.js'

export function metadata(event: ContextSignal): ContextSignal {
  const { id, kind, at, senderId, updatedAt } = event
  return { id, kind, at, senderId, text: '', retained: 'metadata', ...(updatedAt === undefined ? {} : { updatedAt }) }
}

/** Only observations made by a shared sync are implicitly visible to existing subscriptions. */
export const sharedOnly = 'NOT EXISTS (SELECT 1 FROM personal_only WHERE personal_only.seq=signals.seq)'
export function inRange(range?: ContextRange) {
  return range
    ? { condition: " AND json_extract(data,'$.at')>=? AND json_extract(data,'$.at')<?", args: [range.from, range.to] }
    : { condition: '', args: [] }
}

export function appendSignals(db: DatabaseSync, key: string, access: Collection, events: ContextSignal[]) {
  const personal = 'generation' in access
  const current = db.prepare(`SELECT seq,data,${sharedOnly} AS shared FROM signals WHERE source=? AND native=?`)
  const insert = db.prepare('INSERT INTO signals(source,native,data) VALUES (?,?,?)')
  const mark = db.prepare('INSERT INTO personal_only(seq) VALUES (?)')
  const archive = db.prepare('INSERT INTO past_signals(seq,source,data) VALUES (?,?,?)')
  const replace = db.prepare('UPDATE signals SET seq=(SELECT MAX(seq)+1 FROM signals),data=? WHERE seq=? RETURNING seq')
  const unmark = db.prepare('DELETE FROM personal_only WHERE seq=?')
  for (const item of events) {
    const event = personal && access.retention === 'metadata' && !item.deleted ? metadata(item) : item
    const prior = current.get(key,event.id)
    if (!prior) {
      const { lastInsertRowid } = insert.run(key,event.id,JSON.stringify(event))
      if (personal) mark.run(lastInsertRowid)
      continue
    }
    const saved: ContextSignal = JSON.parse(String(prior.data))
    // A tombstone is authoritative. With no newer revision, replay cannot change content.
    const newer = (event.updatedAt ?? event.at) > (saved.updatedAt ?? saved.at)
    const sameVersion = (event.updatedAt ?? event.at) === (saved.updatedAt ?? saved.at)
    const share = !personal && !prior.shared && sameVersion && !!saved.deleted === !!event.deleted
    const restore = sameVersion && saved.retained === 'metadata' && !event.retained
    if (saved.deleted && !share || !event.deleted && !newer && !share && !restore) continue
    const data = JSON.stringify(event)
    archive.run(prior.seq!,key,prior.data!)
    if (!prior.shared) unmark.run(prior.seq!)
    const row = replace.get(data,prior.seq!)!
    if (personal && (!prior.shared || !event.deleted)) mark.run(row.seq!)
  }
}

export function summaries(rows: Record<string,unknown>[], limit: number) {
  const events = rows.slice(0,limit).map(row => {
    const event = JSON.parse(String(row.data)) as ContextSignal
    return { ...event, text: event.text.slice(0,240), truncated: event.text.length > 240, sequence: Number(row.seq) }
  })
  return { events, next: rows.length > limit ? events.at(-1)!.sequence : null }
}
