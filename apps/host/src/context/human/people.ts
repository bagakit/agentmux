import type { DatabaseSync } from 'node:sqlite'
import { hasContextAuthor, isDetailedHistory, observeRead, type ContextHistoryFormat, type ContextSignal, type ContextSource, type HumanSource, type UserContextChannel, type UserContextResultMap } from '@agentmux/core'
import { rememberAvatars, reserveProfiles } from './people-sweep.js'
import { validProfileAvatar } from './profile.js'
import { historyPage, personalDisplay, visibility } from './signals.js'
import { sourceKey, type PersonalSources } from './sources.js'

type People = NonNullable<UserContextResultMap['context.history']['people']>
type Evidence = Pick<ContextSignal, 'senderId' | 'senderName' | 'at' | 'kind' | 'deleted' | 'retained'>
const accountKey = (source: ContextSource) => JSON.stringify([source.adapterId, source.accountId])
const avatarLimit = 16_384

// Only current full messages can identify an author on this personal page.
// Message labels remain snapshots; a later profile never rewrites an event.
function authors(events: readonly Evidence[]) {
  const senders = new Map<string, People[number]>()
  for (const event of events) {
    if (!hasContextAuthor(event)) continue
    const { senderId, at } = event
    const name = profileText(event.senderName)
    const prior = senders.get(senderId)
    if (!prior || name && (!prior.name || at > prior.observedAt))
      senders.set(senderId, { senderId, observedAt: at, ...(name && { name }) })
  }
  return senders
}

function image(value: unknown): value is string {
  return typeof value === 'string' && !!value && value.length <= avatarLimit && validProfileAvatar(value)
}

function profileText(value: unknown) {
  return typeof value === 'string' && value.length <= 256 && !/\p{Cc}/u.test(value) && value.trim() || null
}

function optionalWrite<T>(db: DatabaseSync, write: () => T) {
  try { return write() }
  catch (error) { if (!db.isTransaction) throw error }
}

function saveSignatures(db: DatabaseSync, account: string, page: People) {
  const signatures = page.filter(row => row.name)
  if (!signatures.length) return
  optionalWrite(db, () => {
    db.exec(`CREATE TABLE IF NOT EXISTS personal_signatures (
      account TEXT NOT NULL, sender TEXT NOT NULL, name TEXT NOT NULL, sent INTEGER NOT NULL,
      PRIMARY KEY(account,sender)) WITHOUT ROWID`)
    db.prepare(`INSERT INTO personal_signatures(account,sender,name,sent) VALUES ${signatures.map(() => '(?,?,?,?)').join(',')}
      ON CONFLICT(account,sender) DO UPDATE SET name=excluded.name,sent=excluded.sent WHERE sent<excluded.sent`)
      .run(...signatures.flatMap(row => [account, row.senderId, row.name!, row.observedAt]))
  })
}

function directoryRows(db: DatabaseSync, account: string, ids: string[], hasDetailsTable: boolean, includeDetails: boolean) {
  const scope = `WHERE account=? AND sender IN (${ids.map(() => '?').join(',')})`
  const columns = 'sender,name,observed,image'
  if (hasDetailsTable) {
    try {
      return db.prepare(`SELECT ${columns},named${includeDetails ? ',alternate_name,job_title' : ''} FROM personal_people
        LEFT JOIN personal_people_details USING(account,sender,observed) ${scope}`).all(account, ...ids)
    } catch {}
  }
  return db.prepare(`SELECT ${columns} FROM personal_people ${scope}`).all(account, ...ids)
}

function detailWriter(db: DatabaseSync) {
  return optionalWrite(db, () => {
    db.exec(`CREATE TABLE IF NOT EXISTS personal_people_details (
      account TEXT NOT NULL, sender TEXT NOT NULL, observed INTEGER NOT NULL, named INTEGER NOT NULL DEFAULT 0,
      alternate_name TEXT, job_title TEXT,
      PRIMARY KEY(account,sender), FOREIGN KEY(account,sender) REFERENCES personal_people(account,sender) ON DELETE CASCADE
    ) WITHOUT ROWID`)
    return db.prepare(`INSERT INTO personal_people_details(account,sender,observed,named,alternate_name,job_title)
      SELECT account,sender,checked,coalesce(?,named,name IS NOT NULL),coalesce(?,alternate_name),coalesce(?,job_title)
      FROM personal_people LEFT JOIN personal_people_details USING(account,sender,observed)
      WHERE account=? AND sender=? AND checked=? AND (named IS NOT NULL OR ?)
      ON CONFLICT(account,sender) DO UPDATE SET
      observed=excluded.observed,named=excluded.named,alternate_name=excluded.alternate_name,job_title=excluded.job_title`)
  })
}

// Personal display data only. No joining on names, aliases, or bot identities.
// Deliberately separate from the archive version, grants and Hook cursors.
export class PersonalPeople {
  private batches = 0

  constructor(private readonly db: DatabaseSync, private readonly sources: PersonalSources,
    private readonly stopped: AbortSignal, private readonly quota?: number) {}

  read(source: ContextSource, events: readonly Evidence[], rich?: ContextHistoryFormat): People {
    const people = authors(events)
    if (!people.size) return []
    // Old archives and quota-limited Hosts can still show the evidence already
    // on the page. Never open a connector or write to the database on a read.
    const account = accountKey(source)
    const ids = [...people.keys()]
    try {
      const tables = new Set(this.db.prepare(`SELECT name FROM sqlite_master WHERE name IN
        ('personal_signatures','personal_people','personal_people_details')`).all().map(row => row.name))
      if (tables.has('personal_signatures')) {
        try {
          const rows = this.db.prepare(`SELECT sender,name,sent FROM personal_signatures
            WHERE account=? AND sender IN (${ids.map(() => '?').join(',')})`).all(account, ...ids)
          for (const row of rows) {
            const senderId = String(row.sender)
            const prior = people.get(senderId)
            const name = profileText(row.name)
            const sent = Number(row.sent)
            if (prior && name && Number.isSafeInteger(sent) && sent >= 0 && (!prior.name || sent >= prior.observedAt))
              people.set(senderId, { senderId, name, observedAt: sent })
          }
        } catch {}
      }
      if (!tables.has('personal_people')) return [...people.values()]
      const rows = directoryRows(this.db, account, ids, tables.has('personal_people_details'), isDetailedHistory(rich))
      let budget = 256 * 1024
      for (const row of rows) {
        const senderId = String(row.sender)
        const signature = people.get(senderId)
        const observed = Number(row.observed)
        if (!signature || !Number.isSafeInteger(observed) || observed < 0) continue
        const label = profileText(row.name)
        const useSignature = signature.name && (!label || row.named === 0 || row.named !== 1 && signature.observedAt > observed)
        const name = useSignature ? signature.name : label
        const observedAt = useSignature ? Math.max(observed, signature.observedAt) : observed
        const alternateName = profileText(row.alternate_name)
        const jobTitle = profileText(row.job_title)
        const avatarDataUrl = image(row.image) && row.image.length <= budget ? row.image : undefined
        if (avatarDataUrl) budget -= avatarDataUrl.length
        people.set(senderId, { senderId, observedAt, ...(name && { name }), ...(avatarDataUrl && { avatarDataUrl }),
          ...(alternateName && { alternateName }), ...(jobTitle && { jobTitle }) })
      }
    } catch { /* An unavailable directory must not block local history. */ }
    return [...people.values()]
  }

  private claim(saved: HumanSource, events: ContextSignal[], directory: boolean, scheduled: boolean) {
    const source = saved.source
    const key = sourceKey(source)
    // An empty manual check can also fill profiles for a pre-directory archive.
    // Never retain a name rejected by version or retention checks at admission.
    // A shared copy of the same original can own the current sequence. Never use
    // a superseded observation to query a different author in the directory.
    const observed = new Map(events.filter(hasContextAuthor).map(row => [row.id, row.senderId]))
    const stored = events.length ? this.db.prepare(`SELECT seq,data FROM ${visibility(undefined, true).table}
      WHERE source=? AND native IN (${events.map(() => '?').join(',')})`).all(key, ...events.map(row => row.id))
      .map(row => personalDisplay(this.db, Number(row.seq), JSON.parse(String(row.data))))
      .filter(row => observed.get(row.id) === row.senderId)
      : scheduled ? [] : historyPage(this.db,key,undefined,20,undefined,{source,recent:true,bodies:true,order:'sent'}).events
    const authorsOnPage = authors(directory ? stored : stored.filter(row => row.senderName))
    if (!authorsOnPage.size && !(scheduled && directory)) return
    const account = accountKey(source)
    return this.sources.writeCache(source, saved, (db, generation) => {
      const page = [...authorsOnPage.values()]
      saveSignatures(db, account, page)
      // Never let contact I/O hold up a message receipt. A busy Host leaves the
      // sweep position intact for the next successful automatic check.
      if (!directory || this.batches >= 2) return
      return optionalWrite(db, () => {
        const claim = reserveProfiles(db, account, page, scheduled ? key : undefined)
        return claim && { ...claim, generation }
      })
    })
  }

  async refresh(saved: HumanSource, events: ContextSignal[], channel: UserContextChannel | undefined,
    caller?: AbortSignal, trigger: 'manual' | 'scheduled' = 'manual') {
    const scheduled = trigger === 'scheduled'
    if (scheduled && !saved.continuous) return
    if (!saved.enabled || saved.retention !== 'full' || this.quota !== undefined || caller?.aborted || this.stopped.aborted) return
    let started = false
    // A bare identifier is already present on the page. Without a directory
    // or a display name there is nothing to persist beyond the message.
    if (!channel?.senderProfiles && !events.some(event => event.senderName)) return
    try {
      const claim = this.claim(saved, events, !!channel?.senderProfiles, scheduled)
      if (!claim || !channel?.senderProfiles) return
      const { source } = saved
      const { account, generation, ids, now, skipAvatarFor } = claim
      // The source has authorized and committed this exact page.
      // A successful one-shot Unix RPC closes its socket. The remaining cache
      // fill belongs to the Host and must still match the saved source policy.
      // A batch may have to verify the account, load the directory and
      // retrieve remote images. Its budget is independent of the chat page.
      const signal = AbortSignal.any([this.stopped, AbortSignal.timeout(30_000)])
      const check = () => {
        signal.throwIfAborted()
        this.sources.access(source, generation)
      }
      this.batches++
      started = true
      const records = await observeRead(channel.senderProfiles({ ...source }, [...ids], async () => check(), signal,
        ...(skipAvatarFor.length ? [{ skipAvatarFor: [...skipAvatarFor] }] : [])), signal)
      if (!records.length || records.length > ids.length) return
      signal.throwIfAborted()
      const changed = this.sources.writeCache(source, claim, db => {
        const write = db.prepare(`UPDATE personal_people SET name=coalesce(?,name),image=coalesce(?,image),observed=?
          WHERE account=? AND sender=? AND checked=?`)
        const save = scheduled ? undefined : detailWriter(db)
        const thumbnail = db.prepare('UPDATE personal_people SET image=? WHERE account=? AND sender=? AND checked=?')
        const added: string[] = []
        const allowed = new Set(ids)
        let updated = false
        for (const record of records) {
          if (!record || !allowed.delete(record.senderId)) continue
          const { senderId, avatarDataUrl } = record
          const avatar = !skipAvatarFor.includes(senderId) && image(avatarDataUrl) ? avatarDataUrl : null
          // Automatic checks authorize only the picture. Preserve the exact
          // timestamp and details of any earlier manual directory observation.
          if (scheduled) {
            if (avatar && thumbnail.run(avatar, account, senderId, now).changes) added.push(senderId)
            continue
          }
          const label = profileText(record.name)
          const alternateName = profileText(record.alternateName)
          const jobTitle = profileText(record.jobTitle)
          if (!label && !avatar && !alternateName && !jobTitle) continue
          const savedDetails = save && optionalWrite(db, () => save.run(label ? 1 : null, alternateName, jobTitle,
            account, senderId, now, Number(!!(label || alternateName || jobTitle))).changes)
          if (!label && !avatar && !savedDetails) continue
          if (write.run(label, avatar, now, account, senderId, now).changes) {
            updated = true
            if (avatar) added.push(senderId)
            if (skipAvatarFor.includes(senderId)) db.prepare('UPDATE personal_avatar_activity SET manual_after=NULL WHERE account=? AND sender=?')
              .run(account, senderId)
          }
        }
        rememberAvatars(db, account, added, now, scheduled)
        return updated || added.length > 0
      })
      if (changed) this.sources.profilesChanged(source)
    } catch { /* Optional enrichment cannot invalidate a committed page. */ }
    finally { if (started) this.batches-- }
  }
}
