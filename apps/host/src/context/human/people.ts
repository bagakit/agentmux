import type { DatabaseSync } from 'node:sqlite'
import { observeRead, type ContextHistoryFormat, type ContextSignal, type ContextSource, type HumanSource, type UserContextChannel, type UserContextResultMap } from '@agentmux/core'
import { validProfileAvatar } from './profile.js'
import { historyPage } from './signals.js'
import { sourceKey, type PersonalSources } from './sources.js'

type People = NonNullable<UserContextResultMap['context.history']['people']>
type Evidence = Pick<ContextSignal, 'senderId' | 'senderName' | 'at' | 'kind' | 'deleted' | 'retained'>
const accountKey = (source: ContextSource) => JSON.stringify([source.adapterId, source.accountId])
const avatarLimit = 16_384
const profileBatch = 8

// Only current full messages can identify an author on this personal page.
// Message labels remain snapshots; a later profile never rewrites an event.
function authors(events: readonly Evidence[]) {
  const senders = new Map<string, Evidence>()
  for (const event of events) {
    if (event.deleted || event.retained || event.kind === 'document' || event.senderId === 'system') continue
    const prior = senders.get(event.senderId)
    if (!prior || event.senderName && (!prior.senderName || event.at > prior.at)) senders.set(event.senderId, event)
  }
  return senders
}

function image(value: unknown): value is string {
  return typeof value === 'string' && !!value && value.length <= avatarLimit && validProfileAvatar(value)
}

function profileText(value: unknown) {
  return typeof value === 'string' && value.length <= 256 && !/\p{Cc}/u.test(value) && value.trim() || null
}

function directoryDetails(db: DatabaseSync, account: string, ids: string[]) {
  const details = new Map<string, { observed: number; named: boolean; alternateName: string | null; jobTitle: string | null }>()
  if (!ids.length) return details
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='personal_people_details'").get()) return details
    const rows = db.prepare(`SELECT sender,observed,named,alternate_name,job_title FROM personal_people_details
      JOIN personal_people USING(account,sender,observed)
      WHERE account=? AND sender IN (${ids.map(() => '?').join(',')})`).all(account, ...ids)
    for (const row of rows) details.set(String(row.sender), {
      observed: Number(row.observed), named: row.named === 1,
      alternateName: profileText(row.alternate_name), jobTitle: profileText(row.job_title)
    })
  } catch {}
  return details
}

function detailWriter(db: DatabaseSync) {
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS personal_people_details (
      account TEXT NOT NULL, sender TEXT NOT NULL, observed INTEGER NOT NULL, named INTEGER NOT NULL DEFAULT 0,
      alternate_name TEXT, job_title TEXT,
      PRIMARY KEY(account,sender), FOREIGN KEY(account,sender) REFERENCES personal_people(account,sender) ON DELETE CASCADE
    ) WITHOUT ROWID`)
    return db.prepare(`INSERT INTO personal_people_details(account,sender,observed,named,alternate_name,job_title)
      SELECT account,sender,checked,?,?,? FROM personal_people WHERE account=? AND sender=? AND checked=?
      ON CONFLICT(account,sender) DO UPDATE SET
      observed=excluded.observed,named=excluded.named,alternate_name=excluded.alternate_name,job_title=excluded.job_title`)
  } catch { return undefined }
}

// Personal display data only. No joining on names, aliases, or bot identities.
// Deliberately separate from the archive version, grants and Hook cursors.
export class PersonalPeople {
  private batches = 0

  constructor(private readonly db: DatabaseSync, private readonly sources: PersonalSources,
    private readonly stopped: AbortSignal, private readonly quota?: number) {}

  read(source: ContextSource, events: readonly Evidence[], rich?: ContextHistoryFormat): People {
    const local = authors(events)
    if (!local.size) return []
    // Old archives and quota-limited Hosts can still show the evidence already
    // on the page. Never open a connector or write to the database on a read.
    const people = new Map<string, People[number]>()
    for (const [senderId, row] of local) {
      const name = profileText(row.senderName)
      people.set(senderId, { senderId, observedAt: row.at, ...(name && { name }) })
    }
    try {
      if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE name='personal_people'").get()) return [...people.values()]
      const account = accountKey(source)
      const ids = [...local.keys()]
      const rows = this.db.prepare(`SELECT sender,name,observed,image FROM personal_people
        WHERE account=? AND sender IN (${ids.map(() => '?').join(',')})`).all(account, ...ids)
      const details = rich === 'styled' ? directoryDetails(this.db, account, ids) : undefined
      let budget = 256 * 1024
      for (const row of rows) {
        const senderId = String(row.sender)
        const observedAt = Number(row.observed)
        if (!Number.isSafeInteger(observedAt) || observedAt < 0 || !local.has(senderId)) continue
        const name = profileText(row.name) ?? people.get(senderId)?.name
        const detail = details?.get(senderId)
        const current = detail?.observed === observedAt ? detail : undefined
        const avatarDataUrl = image(row.image) && row.image.length <= budget ? row.image : undefined
        if (avatarDataUrl) budget -= avatarDataUrl.length
        people.set(senderId, { senderId, observedAt, ...(name && { name }), ...(avatarDataUrl && { avatarDataUrl }),
          ...(current?.alternateName && { alternateName: current.alternateName }), ...(current?.jobTitle && { jobTitle: current.jobTitle }) })
      }
    } catch { /* An unavailable directory must not block local history. */ }
    return [...people.values()]
  }

  private claim(saved: HumanSource, events: ContextSignal[], directory: boolean) {
    const source = saved.source
    const key = sourceKey(source)
    // An empty manual check can also fill profiles for a pre-directory archive.
    // Never retain a name rejected by version or retention checks at admission.
    const stored = events.length ? this.db.prepare(`SELECT data FROM personal_signals
      WHERE source=? AND native IN (${events.map(() => '?').join(',')})`).all(key, ...events.map(row => row.id))
      .map(row => JSON.parse(String(row.data)) as ContextSignal)
      : historyPage(this.db,key,undefined,20,undefined,{source,recent:true,bodies:true,order:'sent'}).events
    const authorsOnPage = authors(directory ? stored : stored.filter(row => row.senderName))
    if (!authorsOnPage.size) return
    const account = accountKey(source)
    return this.sources.writeCache(source, saved, (db, generation) => {
      db.exec(`CREATE TABLE IF NOT EXISTS personal_people (
        account TEXT NOT NULL, sender TEXT NOT NULL, name TEXT, observed INTEGER NOT NULL,
        image TEXT, checked INTEGER, PRIMARY KEY(account,sender)) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS by_personal_image ON personal_people(checked) WHERE image IS NOT NULL`)
      const page = [...authorsOnPage.values()]
      const confirmed = directoryDetails(db, account, page.filter(row => row.senderName).map(row => row.senderId))
      const values = page.filter(row => !confirmed.get(row.senderId)?.named)
      if (values.length) db.prepare(`INSERT INTO personal_people(account,sender,name,observed) VALUES ${values.map(() => '(?,?,?,?)').join(',')}
        ON CONFLICT(account,sender) DO UPDATE SET name=excluded.name,observed=max(observed,excluded.observed)
        WHERE excluded.name IS NOT NULL AND (name IS NULL OR observed<excluded.observed)`)
        .run(...values.flatMap(row => [account, row.senderId, profileText(row.senderName), row.at]))
      const signatures = values.filter(row => confirmed.has(row.senderId)).map(row => row.senderId)
      if (signatures.length) {
        try {
          db.prepare(`UPDATE personal_people_details AS detail SET observed=person.observed FROM personal_people AS person
            WHERE detail.account=? AND detail.sender IN (${signatures.map(() => '?').join(',')})
            AND person.account=detail.account AND person.sender=detail.sender AND person.observed<>detail.observed`)
            .run(account, ...signatures)
        } catch {}
      }
      // No backlog. A saturated Host still keeps local names and may try again
      // on a later explicit check. Profile requests never own the page receipt.
      if (!directory || this.batches >= 2) return
      const now = Date.now()
      const ids = db.prepare(`SELECT sender FROM personal_people WHERE account=?
        AND sender IN (${Array(authorsOnPage.size).fill('?').join(',')})
        AND (checked IS NULL OR checked < ? - CASE WHEN image IS NULL THEN 300000 ELSE 86400000 END)
        ORDER BY checked LIMIT ?`).all(account,...authorsOnPage.keys(),now,profileBatch).map(row => String(row.sender))
      if (!ids.length) return
      db.prepare(`UPDATE personal_people SET checked=? WHERE account=? AND sender IN (${ids.map(() => '?').join(',')})`)
        .run(now,account,...ids)
      return { account, generation, ids, now }
    })
  }

  async refresh(saved: HumanSource, events: ContextSignal[], channel: UserContextChannel | undefined, caller?: AbortSignal) {
    if (!saved.enabled || saved.retention !== 'full' || this.quota !== undefined || caller?.aborted || this.stopped.aborted) return
    let started = false
    // A bare identifier is already present on the page. Without a directory
    // or a display name there is nothing to persist beyond the message.
    if (!channel?.senderProfiles && !events.some(event => event.senderName)) return
    try {
      const claim = this.claim(saved, events, !!channel?.senderProfiles)
      if (!claim || !channel?.senderProfiles) return
      const { source } = saved
      const { account, generation, ids, now } = claim
      // The original caller has just authorized and committed this exact page.
      // A successful one-shot Unix RPC closes its socket. The remaining cache
      // fill belongs to the Host and must still match the saved source policy.
      const signal = AbortSignal.any([this.stopped, AbortSignal.timeout(4000)])
      const check = () => {
        signal.throwIfAborted()
        this.sources.access(source, generation)
      }
      this.batches++
      started = true
      const records = await observeRead(channel.senderProfiles({ ...source }, [...ids], async () => check(), signal), signal)
      if (!records.length || records.length > ids.length) return
      signal.throwIfAborted()
      this.sources.writeCache(source, claim, db => {
        const write = db.prepare(`UPDATE personal_people SET name=coalesce(?,name),image=coalesce(?,image),observed=?
          WHERE account=? AND sender=? AND checked=?`)
        const details = directoryDetails(db, account, ids)
        const save = detailWriter(db)
        const allowed = new Set(ids)
        let addedImage = false
        for (const record of records) {
          if (!record || !allowed.delete(record.senderId)) continue
          const { senderId, avatarDataUrl } = record
          const label = profileText(record.name)
          const alternateName = profileText(record.alternateName)
          const jobTitle = profileText(record.jobTitle)
          const avatar = image(avatarDataUrl) ? avatarDataUrl : null
          if (!label && !avatar && !alternateName && !jobTitle) continue
          const prior = details.get(senderId)
          let savedDetails = false
          if (save && (prior || label || alternateName || jobTitle)) {
            try {
              savedDetails = !!save.run(Number(!!label || !!prior?.named), alternateName ?? prior?.alternateName ?? null,
                jobTitle ?? prior?.jobTitle ?? null, account, senderId, now).changes
            } catch {}
          }
          if (!label && !avatar && !savedDetails) continue
          if (write.run(label, avatar, now, account, senderId, now).changes && avatar) addedImage = true
        }
        // Cap thumbnail bytes independently of text profiles and source ordering.
        if (addedImage) db.exec(`UPDATE personal_people SET image=NULL,checked=NULL WHERE (account,sender) IN
          (SELECT account,sender FROM personal_people WHERE image IS NOT NULL ORDER BY checked DESC LIMIT -1 OFFSET 256)`)
      })
    } catch { /* Optional enrichment cannot invalidate a committed page. */ }
    finally { if (started) this.batches-- }
  }
}
