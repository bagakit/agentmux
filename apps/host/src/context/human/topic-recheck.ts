import type { DatabaseSync } from 'node:sqlite'
import { hasContextAuthor, observeRead, parseContextSignal, type ContextSignal, type ContextSource, type UserContextChannel } from '@agentmux/core'
import type { ContextStore } from '../store.js'
import { savedTime } from './signals.js'
import { sourceConflict, sourceKey } from './sources.js'
import { prepareQueue } from './topic-progress.js'

const interval = 15 * 60_000
const day = 86_400_000
const batch = 10
type Candidate = Pick<ContextSignal, 'id' | 'at' | 'senderId'> & { seq:number }
type Job = { source: ContextSource; generation: number; channel: UserContextChannel }

// The chat cursor moves by creation time. A topic started later on an old
// message may never cross that cursor again. Keep one position per opted-in
// source, independent of regular, backfill and known-topic continuation.
function claim(db: DatabaseSync, key: string, now: number) {
  db.exec(`CREATE TABLE IF NOT EXISTS personal_topic_rechecks (
    source TEXT PRIMARY KEY REFERENCES personal_checks(source) ON DELETE CASCADE,
    due INTEGER NOT NULL, older_due INTEGER NOT NULL, before_seq INTEGER NOT NULL) WITHOUT ROWID`)
  const row = db.prepare('SELECT * FROM personal_topic_rechecks WHERE source=?').get(key)
  if (Number(row?.due ?? 0) > now ||
    db.prepare('SELECT 1 FROM personal_topic_scan WHERE source=? AND retry>?').get(key,now)) return
  const candidates = new Map<string,Candidate>()
  function include(seq: number, data: string) {
    let item
    try { item = parseContextSignal(JSON.parse(data)) } catch { return }
    if (item.threadId || !hasContextAuthor(item)) return
    const { id, at, senderId } = item
    candidates.set(id,{id, at, senderId, seq})
  }
  // Bound rows visited, not just qualifying results. The first index favors
  // recent originals, the second makes progress even in a busy conversation.
  for (const item of db.prepare(`SELECT seq,data FROM personal_signals
    WHERE source=? AND ${savedTime}>=? ORDER BY ${savedTime} DESC,seq DESC LIMIT ?`).iterate(key,now - 2 * day,batch))
    include(Number(item.seq), String(item.data))
  let before = Number(row?.before_seq ?? Number.MAX_SAFE_INTEGER)
  let olderDue = Number(row?.older_due ?? 0)
  if (olderDue <= now) {
    let visited = 0
    for (const item of db.prepare(`SELECT seq,data FROM personal_signals
      WHERE source=? AND seq<? ORDER BY seq DESC LIMIT ?`).iterate(key,before,batch)) {
      before = Number(item.seq)
      include(before, String(item.data))
      visited++
    }
    if (visited < batch) {
      before = Number.MAX_SAFE_INTEGER
      olderDue = now + day
    }
  }
  // Reserve the next attempt before I/O. A failure or restart must retry
  // the same old originals rather than silently advancing over them.
  const due = now + interval
  db.prepare(`INSERT INTO personal_topic_rechecks VALUES (?,?,0,?)
    ON CONFLICT(source) DO UPDATE SET due=excluded.due`).run(key,due,Number.MAX_SAFE_INTEGER)
  const commit = (db: DatabaseSync) => {
    if (!db.prepare('UPDATE personal_topic_rechecks SET older_due=?,before_seq=? WHERE source=? AND due=?')
      .run(olderDue,before,key,due).changes) sourceConflict()
  }
  if (!candidates.size) return commit(db)
  return {candidates, commit, due}
}

export async function recheckTopics(store: ContextStore, {source,generation,channel}: Job, signal: AbortSignal) {
  if (!channel.recheckTopics) return
  const key = sourceKey(source)
  const write = <T>(work: (db: DatabaseSync) => T) => {
    signal.throwIfAborted()
    return store.sources.writeCache(source, {generation}, db => {
      const saved = store.sources.info(source)
      if (!saved.continuous || saved.retention !== 'full') sourceConflict()
      const result = work(db)
      if (!store.withinQuota(db)) sourceConflict()
      return result
    })
  }
  const position = write(db => claim(db,key,Date.now()))
  if (!position) return
  const {candidates,commit,due} = position
  const originals = Array.from(candidates.values(), ({id,at,senderId}) => ({id,at,senderId}))
  const current = async () => write(db => {
    const find = db.prepare(`SELECT 1 FROM personal_signals WHERE source=? AND seq=? AND native=?
      AND json_extract(data,'$.threadId') IS NULL`)
    for (const {id,seq} of candidates.values()) if (!find.get(key,seq,id)) sourceConflict()
  })
  let topics
  try {
    await current()
    topics = await observeRead(channel.recheckTopics({...source}, originals, current, signal), signal)
  } catch (error) {
    const retry = error instanceof Error && 'retryAt' in error ? error.retryAt : undefined
    if (typeof retry === 'number' && Number.isSafeInteger(retry) && retry > due && retry <= 8640000000000000)
      write(db => db.prepare('UPDATE personal_topic_rechecks SET due=? WHERE source=? AND due=?').run(retry,key,due))
    return
  }
  if (!Array.isArray(topics) || topics.length > candidates.size) return
  const changed = write(db => {
    commit(db)
    if (!topics.length) return false
    const find = db.prepare('SELECT data FROM personal_signals WHERE source=? AND seq=? AND native=?')
    const update = db.prepare('UPDATE personal_signals SET data=? WHERE source=? AND seq=? AND native=?')
    const queue = prepareQueue(db)
    let changed = false
    for (const {id,threadId} of topics) {
      const original = candidates.get(id)
      if (!original || typeof threadId !== 'string') sourceConflict()
      candidates.delete(id)
      const saved = find.get(key,original.seq,id)
      if (!saved) continue
      // Same-version enrichment can have added new details while the read
      // was in flight. Keep all of them and never replace a prior topic.
      const item = parseContextSignal(JSON.parse(String(saved.data)))
      if (item.id !== id || item.at !== original.at || item.senderId !== original.senderId ||
          item.threadId || !hasContextAuthor(item)) continue
      const confirmed = parseContextSignal({...item, threadId})
      update.run(JSON.stringify(confirmed),key,original.seq,id)
      queue.run(key,threadId,original.seq,item.at,Date.now(),1)
      changed = true
    }
    return changed
  })
  if (changed) store.changes.publish({kind:'collection',source})
  return changed
}
