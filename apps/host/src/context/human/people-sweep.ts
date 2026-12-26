import type { DatabaseSync } from 'node:sqlite'
import { hasContextAuthor, parseContextSignal } from '@agentmux/core'
import { visibility } from './signals.js'

const day = 86_400_000
const refreshAfter = 15 * day
const manualRetry = 300_000
const batch = 8
const pageSize = 50

type Author = { senderId: string; observedAt: number }
type Position = { floor: number; top: number; before_seq: number; review_at: number }

// Read one indexed slice of current originals, newest local receipts first.
// Freeze the upper bound during a pass so a busy chat cannot bury older authors.
// Once caught up, only new receipts need inspection until a cached check expires.
function history(db: DatabaseSync, source: string, now: number) {
  db.exec(`CREATE TABLE IF NOT EXISTS personal_people_sweeps (
    source TEXT PRIMARY KEY REFERENCES personal_checks(source) ON DELETE CASCADE,
    floor INTEGER NOT NULL, top INTEGER NOT NULL, before_seq INTEGER NOT NULL, review_at INTEGER NOT NULL
  ) WITHOUT ROWID`)
  const saved = db.prepare('SELECT * FROM personal_people_sweeps WHERE source=?').get(source) as Position | undefined
  const reset = !saved || !saved.before_seq && saved.review_at <= now
  const floor = reset ? 0 : saved.floor
  let top = reset ? 0 : saved.top
  let review = reset ? now + refreshAfter : saved.review_at
  const query = db.prepare(`SELECT seq,data FROM ${visibility(undefined, true).table}
    WHERE source=? AND seq>? AND seq<? ORDER BY seq DESC LIMIT ?`)
  const rows: (Author & { sequence: number })[] = []
  let count = 0, last = 0
  for (const row of query.iterate(source, floor, saved?.before_seq || Number.MAX_SAFE_INTEGER, pageSize)) {
    count++
    last = Number(row.seq)
    top = Math.max(top, last)
    try {
      const event = parseContextSignal(JSON.parse(String(row.data)))
      if (hasContextAuthor(event)) rows.push({ sequence: last, senderId: event.senderId, observedAt: event.at })
    } catch { /* A damaged original cannot authorize a lookup or block the rest. */ }
  }
  function commit(due: Map<string, number>, claimed: Set<string>) {
    if (!count && !reset && !saved.before_seq) return
    // Leave the first unclaimed author at the head of the next page. If the
    // network fails the reservation still imposes a one-day automatic cooldown.
    let before = count === pageSize ? last : 0
    for (const row of rows) {
      const next = due.get(row.senderId)!
      if (next <= now && !claimed.has(row.senderId)) {
        before = row.sequence + 1
        break
      }
      review = Math.min(review, next <= now ? now + day : next)
    }
    db.prepare(`INSERT OR REPLACE INTO personal_people_sweeps(source,floor,top,before_seq,review_at)
      VALUES (?,?,?,?,?)`).run(source, before ? floor : top, top, before, review)
  }
  return { rows, commit }
}

// The check and the last successful thumbnail are distinct. Eviction, a failed
// refresh and a Host restart must not each authorize a new network request.
export function reserveProfiles(db: DatabaseSync, account: string, page: Author[], automaticSource?: string) {
  const now = Date.now()
  const sweep = automaticSource ? history(db, automaticSource, now) : undefined
  const recent = new Map<string, number>()
  for (const author of [...page, ...(sweep?.rows ?? [])])
    recent.set(author.senderId, Math.max(recent.get(author.senderId) ?? 0, author.observedAt))
  if (!recent.size) {
    sweep?.commit(new Map(), new Set())
    return
  }
  db.exec(`CREATE TABLE IF NOT EXISTS personal_people (
    account TEXT NOT NULL, sender TEXT NOT NULL, name TEXT, observed INTEGER NOT NULL,
    image TEXT, checked INTEGER, PRIMARY KEY(account,sender)) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS by_personal_image ON personal_people(checked) WHERE image IS NOT NULL;
    CREATE TABLE IF NOT EXISTS personal_avatar_activity (
      account TEXT NOT NULL, sender TEXT NOT NULL, sent INTEGER NOT NULL, fetched INTEGER, manual_after INTEGER,
      PRIMARY KEY(account,sender), FOREIGN KEY(account,sender) REFERENCES personal_people(account,sender) ON DELETE CASCADE
    ) WITHOUT ROWID`)
  const senders = [...recent.keys()]
  const args = senders.flatMap(sender => [account, sender, recent.get(sender)!])
  const values = senders.map(() => '(?,?,?)').join(',')
  db.prepare(`INSERT INTO personal_people(account,sender,observed) VALUES ${values}
    ON CONFLICT(account,sender) DO NOTHING`).run(...args)
  // Preserve existing thumbnails and their check times on the first visit to an old cache.
  db.prepare(`WITH authors(account,sender,sent) AS (VALUES ${values})
    INSERT INTO personal_avatar_activity(account,sender,sent,fetched)
    SELECT account,sender,sent,CASE WHEN image IS NOT NULL THEN checked END
    FROM authors JOIN personal_people USING(account,sender) WHERE true
    ON CONFLICT(account,sender) DO UPDATE SET sent=excluded.sent WHERE sent<excluded.sent`).run(...args)
  const rows = db.prepare(`SELECT sender,checked,fetched,manual_after FROM personal_people JOIN personal_avatar_activity USING(account,sender)
    WHERE account=? AND sender IN (${senders.map(() => '?').join(',')})`).all(account, ...senders)
  const due = new Map<string, number>()
  const detailsOnly = new Set<string>()
  for (const row of rows) {
    const sender = String(row.sender)
    const nextPicture = row.fetched == null ? 0 : Number(row.fetched) + refreshAfter
    if (!sweep && row.manual_after != null && nextPicture > now) {
      // A scheduled observation authorized only the picture. The first manual
      // collection may still request the rest of the card, even in the same ms.
      detailsOnly.add(sender)
      due.set(sender, Number(row.manual_after))
    } else {
      const retry = row.checked == null ? 0 : Number(row.checked) + (sweep ? day : manualRetry)
      due.set(sender, Math.max(retry, nextPicture))
    }
  }
  // Share a batch between the new page and older authors even on busy imports.
  const current = page.map(row => row.senderId).filter(id => due.get(id)! <= now)
  const priority = sweep ? [...current.slice(0, batch / 2), ...sweep.rows.map(row => row.senderId), ...current] : current
  const ids = [...new Set(priority.filter(id => due.get(id)! <= now))].slice(0, batch)
  const skipAvatarFor = ids.filter(id => detailsOnly.has(id))
  if (ids.length) db.prepare(`UPDATE personal_people SET checked=? WHERE account=? AND sender IN (${ids.map(() => '?').join(',')})`)
    .run(now, account, ...ids)
  if (skipAvatarFor.length) db.prepare(`UPDATE personal_avatar_activity SET manual_after=?
    WHERE account=? AND sender IN (${skipAvatarFor.map(() => '?').join(',')})`).run(now + manualRetry, account, ...skipAvatarFor)
  sweep?.commit(due, new Set(ids))
  return ids.length ? { account, ids, now, skipAvatarFor } : undefined
}

export function rememberAvatars(db: DatabaseSync, account: string, ids: string[], now: number, scheduled: boolean) {
  if (!ids.length) return
  db.prepare(`UPDATE personal_avatar_activity SET fetched=?,manual_after=? WHERE account=? AND sender IN (${ids.map(() => '?').join(',')})`)
    .run(now, scheduled ? 0 : null, account, ...ids)
  // Only the bounded set of retained thumbnails competes for space. A long
  // historical sweep cannot displace active speakers with older messages.
  db.exec(`UPDATE personal_people SET image=NULL WHERE (account,sender) IN
    (SELECT account,sender FROM personal_people INDEXED BY by_personal_image
      LEFT JOIN personal_avatar_activity USING(account,sender) WHERE image IS NOT NULL
      ORDER BY sent DESC,checked DESC LIMIT -1 OFFSET 256)`)
}
