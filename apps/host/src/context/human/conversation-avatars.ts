import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { observeRead, type ContextSource, type HumanSource, type UserContextChannel, type UserContextCaller } from '@agentmux/core'
import { validProfileAvatar } from './profile.js'
import { sourceKey, type PersonalSources } from './sources.js'

const capacity = 256
const maxLength = 16_384

// Independent from policy revisions and the message archive. At most 4 MiB of thumbnails.
export class ConversationAvatars {
  private select?: StatementSync | null
  private readonly attempts = new Map<string, number>()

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

  async refresh(saved: HumanSource, channel: UserContextChannel, caller: UserContextCaller) {
    // Under an explicit archive quota leave all capacity for messages and control writes.
    if (!channel.conversationAvatar || this.quota !== undefined || caller.signal?.aborted || this.stopped.aborted) return
    try {
      const key = sourceKey(saved.source)
      const now = Date.now()
      const prior = this.lookup(key)
      if (prior && now - Number(prior.updated) < 24 * 60 * 60_000) return
      // A busy conversation may need many pages. Avoid a failed or concurrent lookup on every page.
      if ((this.attempts.get(key) ?? 0) > now) return
      this.attempts.delete(key)
      this.attempts.set(key, now + 60_000)
      if (this.attempts.size > capacity) this.attempts.delete(this.attempts.keys().next().value!)
      const signal = AbortSignal.any([this.stopped, AbortSignal.timeout(3000), ...(caller.signal ? [caller.signal] : [])])
      const current = async () => {
        await caller.assertCurrent()
        signal.throwIfAborted()
        this.sources.checkpoint(saved.source, { expectedRevision: saved.revision })
      }
      await current()
      const image = await observeRead(channel.conversationAvatar({ ...saved.source }, current, signal), signal)
      if (!image || image.length > maxLength || !validProfileAvatar(image)) return
      await caller.assertCurrent()
      signal.throwIfAborted()
      this.sources.writeCache(saved.source, saved, db => {
        if (!this.select) {
          db.exec('CREATE TABLE IF NOT EXISTS personal_avatars(source TEXT PRIMARY KEY REFERENCES personal_sources(source) ON DELETE CASCADE, image TEXT NOT NULL, updated INTEGER NOT NULL)')
          delete this.select
        }
        db.prepare('INSERT OR REPLACE INTO personal_avatars(source,image,updated) VALUES(?,?,?)').run(key, image, Date.now())
        db.prepare('DELETE FROM personal_avatars WHERE source IN (SELECT source FROM personal_avatars ORDER BY updated DESC, rowid DESC LIMIT -1 OFFSET ?)').run(capacity)
      })
    } catch { /* The committed page remains usable even if this optional observation fails. */ }
  }
}
