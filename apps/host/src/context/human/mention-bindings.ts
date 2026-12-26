import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { parseContextSignal, type ContextSignal } from '@agentmux/core'

// Old Hosts strictly parse archived originals, versions and display hints.
// Keep the optional relation off all three. A version lives in exactly one
// of two tables, so either deletion retires it, including on an older Host.
export const mentionBindingsSchema = `
  CREATE TABLE IF NOT EXISTS personal_mention_bindings (
    seq INTEGER PRIMARY KEY, source TEXT NOT NULL, native TEXT NOT NULL, bindings TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS by_mention_source ON personal_mention_bindings(source);
  CREATE TRIGGER IF NOT EXISTS remove_shared_mentions AFTER DELETE ON signals BEGIN
    DELETE FROM personal_mention_bindings WHERE seq=old.seq;
  END;
  CREATE TRIGGER IF NOT EXISTS remove_personal_mentions AFTER DELETE ON personal_signals BEGIN
    DELETE FROM personal_mention_bindings WHERE seq=old.seq;
  END;`

export function unboundSignal(event: ContextSignal): ContextSignal {
  if (!event.mentionLabels?.some(label => label.senderId)) return event
  return {...event, mentionLabels:event.mentionLabels.map(({key,name}) => ({key,name}))}
}

// A fresh observation may supply missing bindings without revising an
// original. Require the same labels, same recipients and no reassignment.
export function bindMentions(db: DatabaseSync, source: string, seq: number, saved: ContextSignal, fresh: ContextSignal) {
  if (!fresh.mentionLabels?.some(label => label.senderId) || !saved.mentionLabels ||
      !isDeepStrictEqual(saved.mentions,fresh.mentions)) return false
  const incoming = new Map(fresh.mentionLabels.map(label => [label.key,label]))
  const bindings: [string,string][] = []
  let added = false
  for (const {key,name,senderId} of saved.mentionLabels) {
    const label = incoming.get(key)
    if (label?.name !== name || senderId && label.senderId !== senderId) return false
    if (label.senderId) {
      bindings.push([key,label.senderId])
      if (!senderId) added = true
    }
  }
  if (!added) return false
  try {
    db.prepare('INSERT OR REPLACE INTO personal_mention_bindings(seq,source,native,bindings) VALUES (?,?,?,?)')
      .run(seq,source,saved.id,JSON.stringify(bindings))
    return true
  } catch (error) {
    // A failed optional write cannot hide a healthy original. A transaction
    // that SQLite has already rolled back must still fail at the owner.
    if (!db.isTransaction) throw error
    return false
  }
}

const readers = new WeakMap<DatabaseSync, StatementSync>()

export function withMentionBindings(db: DatabaseSync, seq: number, event: ContextSignal) {
  if (!event.mentionLabels?.length || !event.mentions?.length) return event
  try {
    let read = readers.get(db)
    if (!read) {
      read = db.prepare(`SELECT bindings FROM personal_mention_bindings b WHERE b.seq=? AND b.native=? AND (
        EXISTS(SELECT 1 FROM personal_signals s WHERE s.seq=b.seq AND s.source=b.source AND s.native=b.native) OR
        EXISTS(SELECT 1 FROM signals s WHERE s.seq=b.seq AND s.source=b.source AND s.native=b.native))`)
      readers.set(db,read)
    }
    const row = read.get(seq,event.id)
    if (!row) return event
    const entries = JSON.parse(String(row.bindings))
    if (!Array.isArray(entries) || entries.length > event.mentionLabels.length) return event
    const bindings = new Map<string,string>(entries)
    if (bindings.size !== entries.length) return event
    const mentionLabels = event.mentionLabels.map(label => {
      const senderId = bindings.get(label.key)
      return senderId ? {...label,senderId} : label
    })
    return parseContextSignal({...event,mentionLabels})
  } catch { return event }
}
