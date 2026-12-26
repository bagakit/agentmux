import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { observeRead, type ContextSource, type HumanSource, type UserContextChannel, type UserContextCaller } from '@agentmux/core'
import { isConversationName } from '@agentmux/core/context-discovery'
import { validProfileAvatar } from './profile.js'
import { ProfileQueue, type ProfileJob } from './people-queue.js'
import { sourceKey, type PersonalSources } from './sources.js'

const capacity = 256
const maxLength = 16_384
const minute = 60_000
const day = 1440 * minute
const accountKey = (source: ContextSource) => JSON.stringify([source.adapterId,source.accountId])
type ConversationJob = Omit<ProfileJob, 'hints'>

function label(source: ContextSource, value: unknown): value is string {
  return isConversationName(value) && value.trim() !== source.channelId
}

// One durable reservation per source, even across hosts and restarts.
// Repeated misses cool down to an hourly check. A long gap resets this.
function reserve(db: DatabaseSync, key: string, now: number) {
  const prior = db.prepare('SELECT retry,delay FROM personal_conversation_profiles WHERE source=?').get(key)
  if (prior && Number(prior.retry)>now) return false
  const delay = !prior || Number(prior.retry)<now-day/2 ? minute : Math.min(60*minute,Math.max(minute,Number(prior.delay)*2))
  db.prepare(`INSERT INTO personal_conversation_profiles(source,retry,delay) VALUES (?,?,?)
    ON CONFLICT(source) DO UPDATE SET retry=excluded.retry,delay=excluded.delay`).run(key,now+delay,delay)
  return true
}

// Independent from policy revisions and the message archive. At most 4 MiB of thumbnails.
export class ConversationAvatars {
  private select?: StatementSync | null
  private readonly attempts = new Map<string, number>()
  private readonly accounts = new Map<string, {until: number; limited: boolean}>()
  private queue?: ProfileQueue<ConversationJob>

  constructor(private readonly db: DatabaseSync, private readonly sources: PersonalSources,
    private readonly stopped: AbortSignal, private readonly quota?: number) {}

  private lookup(key: string) {
    if (this.select === undefined) {
      const installed = this.db.prepare("SELECT 1 FROM sqlite_master WHERE name='personal_avatars'").get()
      this.select = installed ? this.db.prepare('SELECT image,updated FROM personal_avatars WHERE source=?') : null
    }
    return this.select?.get(key)
  }

  read(source: ContextSource, budget: number) {
    if (budget <= 0) return
    try {
      const value = this.lookup(sourceKey(source))?.image
      if (typeof value === 'string' && value.length <= Math.min(maxLength, budget) && validProfileAvatar(value)) return value
    } catch { /* Missing or unreadable decoration cannot hide a saved conversation. */ }
    return undefined
  }

  rememberName(source: ContextSource, name: string) {
    if (this.quota !== undefined || !label(source, name)) return false
    try {
      const result = this.db.prepare(`INSERT INTO personal_conversation_profiles(source,name) VALUES (?,?)
        ON CONFLICT(source) DO UPDATE SET name=excluded.name WHERE name IS NULL`).run(sourceKey(source),name)
      if (result.changes) this.sources.profilesChanged(source)
      return !!result.changes
    } catch { return false }
  }

  // Only a confirmed automatic full-message page may start this optional lookup.
  // Pagination can continue while it runs. A policy change invalidates its generation.
  background(saved: HumanSource, channel: UserContextChannel, generation: number) {
    if (!channel.conversationProfile || !saved.continuous || saved.retention !== 'full' || this.quota !== undefined || this.stopped.aborted) return
    this.queue ??= new ProfileQueue<ConversationJob>(this.stopped, async (job, signal) => {
      const ready = this.accounts.get(job.account)?.until
      if (ready && ready>Date.now()) return ready
      const source = this.sources.info(job.source)
      if (source.enabled && source.continuous && source.retention === 'full') {
        await this.refresh(source, job.channel, { signal, assertCurrent: async () => {
          this.sources.access(job.source,job.generation)
        } }, job.generation)
      }
      return undefined
    })
    this.queue.enqueue({source:saved.source,account:accountKey(saved.source),scheduled:true,channel,generation})
  }

  cancel(source: ContextSource) { this.queue?.cancel(source) }

  private pace(account: string, until: number, limited=false) {
    this.accounts.delete(account)
    this.accounts.set(account,{until,limited})
    if (this.accounts.size > capacity) this.accounts.delete(this.accounts.keys().next().value!)
  }

  async refresh(saved: HumanSource, channel: UserContextChannel, caller: UserContextCaller, generation?: number) {
    // Under an explicit archive quota leave all capacity for messages and control writes.
    if ((!channel.conversationProfile && !channel.conversationAvatar) || this.quota !== undefined || caller.signal?.aborted || this.stopped.aborted) return
    const account = accountKey(saved.source)
    const scheduled = generation !== undefined
    try {
      const key = sourceKey(saved.source)
      const now = Date.now()
      const prior = this.lookup(key)
      const skipAvatar = !!prior && now - Number(prior.updated) < day && typeof prior.image === 'string' && validProfileAvatar(prior.image)
      if (skipAvatar && (saved.displayName || !channel.conversationProfile)) return
      const pace = this.accounts.get(account)
      if (pace?.limited && pace.until>now) return
      // A busy conversation may need many pages. Avoid a failed or concurrent lookup on every page.
      if ((this.attempts.get(key) ?? 0) > now) return
      this.attempts.delete(key)
      this.attempts.set(key, now + minute)
      if (this.attempts.size > capacity) this.attempts.delete(this.attempts.keys().next().value!)
      const signal = AbortSignal.any([this.stopped, AbortSignal.timeout(3000), ...(caller.signal ? [caller.signal] : [])])
      const expected = generation === undefined ? saved : {generation}
      const current = async () => {
        await caller.assertCurrent()
        signal.throwIfAborted()
        if (!scheduled) this.sources.checkpoint(saved.source, { expectedRevision: saved.revision })
      }
      if (channel.conversationProfile) {
        if (!this.sources.writeCache(saved.source,expected,db => reserve(db,key,now))) return
        if (scheduled) this.pace(account,now+3000)
      }
      await current()
      const profile = channel.conversationProfile
        ? await observeRead(channel.conversationProfile({ ...saved.source }, current, signal, skipAvatar ? { skipAvatar:true } : undefined), signal)
        : { avatarDataUrl: await observeRead(channel.conversationAvatar!({ ...saved.source }, current, signal), signal), displayName: undefined }
      const image = !skipAvatar && profile?.avatarDataUrl
      const name = label(saved.source,profile?.displayName) ? profile.displayName : undefined
      const valid = typeof image === 'string' && image.length <= maxLength && validProfileAvatar(image)
      if (!valid && !name) return
      await current()
      const { renamed, changed } = this.sources.writeCache(saved.source, expected, db => {
        const renamed = name && db.prepare(`UPDATE personal_conversation_profiles SET name=?
          WHERE source=? AND name IS NOT ? AND NOT EXISTS (
            SELECT 1 FROM personal_sources WHERE source=? AND display_name IS NOT NULL
          )`).run(name,key,name,key).changes
        if (!valid) return { renamed, changed: !!renamed }
        if (!this.select) {
          db.exec('CREATE TABLE IF NOT EXISTS personal_avatars(source TEXT PRIMARY KEY REFERENCES personal_sources(source) ON DELETE CASCADE, image TEXT NOT NULL, updated INTEGER NOT NULL)')
          delete this.select
        }
        db.prepare('INSERT OR REPLACE INTO personal_avatars(source,image,updated) VALUES(?,?,?)').run(key, image, Date.now())
        db.prepare('DELETE FROM personal_avatars WHERE source IN (SELECT source FROM personal_avatars ORDER BY updated DESC, rowid DESC LIMIT -1 OFFSET ?)').run(capacity)
        return { renamed, changed: !!renamed || prior?.image !== image }
      })
      if (changed && channel.conversationProfile) this.sources.profilesChanged(saved.source)
      return renamed ? name : undefined
    } catch (error) {
      // The committed page remains usable even if this optional observation fails.
      const until = error instanceof Error && 'retryAt' in error ? error.retryAt : undefined
      if (typeof until === 'number' && Number.isSafeInteger(until) && until > Date.now()) this.pace(account,until,true)
      return undefined
    }
  }
}
