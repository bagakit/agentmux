import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { parseContextSignal, type ContextSignal } from '@agentmux/core'
import { type AddedTopic, savedTime, topic, visibility } from './signals.js'
import { sourceConflict } from './sources.js'

const batch = 64
const hour = 3_600_000
const day = 24 * hour
const current = visibility(undefined, true).table

// Removing the automatic check also retires its discovery and continuation
// state. Manual imports have a separate cursor regardless of either policy.
const schema = `
  CREATE TABLE IF NOT EXISTS personal_topic_scan (
    source TEXT PRIMARY KEY REFERENCES personal_checks(source) ON DELETE CASCADE,
    through INTEGER NOT NULL DEFAULT 0, retry INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS personal_topic_imports (
    source TEXT NOT NULL REFERENCES personal_checks(source) ON DELETE CASCADE,
    first INTEGER NOT NULL, last INTEGER NOT NULL, PRIMARY KEY(source,last)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS personal_topic_checks (
    source TEXT NOT NULL REFERENCES personal_checks(source) ON DELETE CASCADE,
    topic TEXT NOT NULL, anchor INTEGER NOT NULL, active INTEGER NOT NULL, due INTEGER NOT NULL,
    failures INTEGER NOT NULL DEFAULT 0,
    generation TEXT NOT NULL DEFAULT '', cursor TEXT, PRIMARY KEY(source, topic)) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS by_due_topic ON personal_topic_checks(source,due);
`

export function prepareQueue(db: DatabaseSync) {
  return db.prepare(`INSERT INTO personal_topic_checks(source,topic,anchor,active,due) VALUES (?,?,?,?,?)
    ON CONFLICT(source,topic) DO UPDATE SET
      anchor=excluded.anchor, active=MAX(active,excluded.active),
      due=CASE WHEN cursor IS NULL AND failures=0 AND ? THEN MIN(due,excluded.due) ELSE due END
    WHERE excluded.anchor>anchor`)
}

// Same-version enrichments keep their sequence. Only a source whose scan
// already passed this original needs a durable point update. Commit it with
// the message after admission so optional indexing cannot crowd out the page.
export function rememberAddedTopics(db: DatabaseSync, key: string, added: AddedTopic[], withinQuota: () => boolean) {
  if (!added.length) return
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='personal_topic_scan'").get()) return
    const row = db.prepare('SELECT through FROM personal_topic_scan WHERE source=?').get(key)
    if (!row) return
    const queue = prepareQueue(db)
    db.exec('SAVEPOINT topic_enrichment')
    let keep = false
    try {
      const now = Date.now()
      for (const { sequence, threadId, at } of added)
        if (sequence <= Number(row.through)) queue.run(key,threadId,sequence,at,now,1)
      keep = withinQuota()
    } finally {
      if (!keep) db.exec('ROLLBACK TO topic_enrichment')
      db.exec('RELEASE topic_enrichment')
    }
  } catch { /* Keep the original and its primary cursor if the optional index is unavailable. */ }
}

// Discover both private and shared current records by indexed source/sequence.
// Current-page hints prioritize fresh activity ahead of a large archive.
// Never trust a hint alone or promote a parent-only reference to a topic.
function discover(db: DatabaseSync, key: string, hints: Set<string>, now: number) {
  const through = Number(db.prepare('SELECT through FROM personal_topic_scan WHERE source=?').get(key)?.through ?? 0)
  const imported = db.prepare('SELECT first FROM personal_topic_imports WHERE source=? AND last>=? ORDER BY last LIMIT 1')
  const queue = prepareQueue(db)
  function observe(seq: number, data: string) {
    let item
    try { item = parseContextSignal(JSON.parse(data)) } catch { return }
    if (!item.threadId || item.deleted || item.retained || item.kind === 'document') return
    const first = imported.get(key,seq)?.first
    queue.run(key, item.threadId, seq, item.at, now, Number(first === undefined || seq < Number(first)))
  }
  let count = 0
  let last = through
  for (const row of db.prepare(`SELECT seq,data FROM ${current} WHERE source=? AND seq>? ORDER BY seq LIMIT ?`).iterate(key,through,batch)) {
    last = Number(row.seq)
    observe(last, String(row.data))
    count++
  }
  if (hints.size) {
    const find = db.prepare(`SELECT seq,data FROM ${current} WHERE source=? AND native=?`)
    for (const id of hints) {
      const row = find.get(key,id)
      if (row) observe(Number(row.seq), String(row.data))
    }
  }
  if (count) {
    db.prepare(`INSERT INTO personal_topic_scan(source,through) VALUES (?,?)
      ON CONFLICT(source) DO UPDATE SET through=excluded.through`).run(key,last)
    db.prepare('DELETE FROM personal_topic_imports WHERE source=? AND last<=?').run(key,last)
  }
  return count === batch
}

// Resolve a replacement by topic index if an edit or retraction retired
// the original version. Other replies may still authorize the same topic.
function anchorFor(db: DatabaseSync, key: string, thread: string, prior: number) {
  const valid = `json_extract(data,'$.threadId')=? AND NOT coalesce(json_extract(data,'$.deleted'),0)
    AND json_extract(data,'$.retained') IS NULL AND json_extract(data,'$.kind')!='document'`
  if (db.prepare(`SELECT 1 FROM ${current} WHERE source=? AND seq=? AND ${valid}`).get(key,prior,thread)) return prior
  const related = db.prepare(`SELECT seq FROM ${current}
    WHERE source=? AND ${topic} IS NOT NULL AND ${topic}=? AND ${valid}
    ORDER BY ${savedTime} DESC LIMIT 1`).get(key,thread,thread)
  if (related) return Number(related.seq)
}

export function nextTopic(db: DatabaseSync, key: string, hints: Set<string>) {
  const now = Date.now()
  db.exec(schema)
  const more = discover(db,key,hints,now)
  if (db.prepare('SELECT 1 FROM personal_topic_scan WHERE source=? AND retry>?').get(key,now))
    return { more, anchor: undefined }
  const due = db.prepare(`SELECT topic,anchor FROM personal_topic_checks
    WHERE source=? AND due<=? ORDER BY due LIMIT 1`).get(key,now)
  if (!due) return { more, anchor: undefined }
  const thread = String(due.topic)
  const anchor = anchorFor(db,key,thread,Number(due.anchor))
  if (!anchor) db.prepare('DELETE FROM personal_topic_checks WHERE source=? AND topic=?').run(key,thread)
  else if (anchor !== due.anchor)
    db.prepare('UPDATE personal_topic_checks SET anchor=? WHERE source=? AND topic=?').run(anchor,key,thread)
  return { more: true, anchor }
}

// Persist the retry delay before network I/O. A crash, an adapter timeout
// or an unsupported legacy relationship cannot spin or hold later topics.
export function claimScheduledTopic(db: DatabaseSync, key: string, thread: string, anchor: number) {
  const generation = randomUUID()
  const now = Date.now()
  if (db.prepare('SELECT 1 FROM personal_topic_scan WHERE source=? AND retry>?').get(key,now)) sourceConflict()
  const claimed = db.prepare(`UPDATE personal_topic_checks SET generation=?,
    due=?+CASE failures WHEN 0 THEN ? WHEN 1 THEN ? WHEN 2 THEN ? ELSE ? END,
    failures=MIN(3,failures+1) WHERE source=? AND topic=? AND anchor=? AND due<=?`)
    .run(generation,now,hour / 4,hour,hour * 6,day,key,thread,anchor,now)
  if (!claimed.changes) sourceConflict()
  return generation
}

export function lastSequence(db: DatabaseSync, key: string) {
  return Number(db.prepare(`SELECT seq FROM ${current} WHERE source=? ORDER BY seq DESC LIMIT 1`).get(key)?.seq ?? 0)
}

export function commitScheduledTopic(db: DatabaseSync, key: string, thread: string, cursor: string | null,
  before: number, events: ContextSignal[]) {
  const now = Date.now()
  // Record just the interval appended inside this transaction. An ordinary
  // reply could have arrived during I/O and must still wake its thread.
  const after = lastSequence(db,key)
  if (after > before)
    db.prepare('INSERT INTO personal_topic_imports VALUES (?,?,?)').run(key,before + 1,after)
  const active = Math.max(0,...events.filter(item => !item.deleted).map(item => item.at))
  db.prepare(`UPDATE personal_topic_checks SET generation=?,cursor=?,failures=0,active=MAX(active,?),
    due=CASE WHEN ? IS NOT NULL THEN ? WHEN MAX(active,?)>=? THEN ? ELSE ? END WHERE source=? AND topic=?`)
    .run(randomUUID(),cursor,active,cursor,now,active,now - 2 * day,now + hour,now + 15 * day,key,thread)
}

export function delayScheduledTopics(db: DatabaseSync, key: string, retryAt: number) {
  db.prepare(`INSERT INTO personal_topic_scan(source,retry) VALUES (?,?)
    ON CONFLICT(source) DO UPDATE SET retry=MAX(retry,excluded.retry)`).run(key,retryAt)
}
