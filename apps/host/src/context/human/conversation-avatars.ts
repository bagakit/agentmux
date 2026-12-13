import type { DatabaseSync } from 'node:sqlite'
import type { ContextSource, HumanSource, UserContextChannel, UserContextCaller } from '@agentmux/core'
import { validProfileAvatar } from './profile.js'
import { sourceKey, type PersonalSources } from './sources.js'

// Independent from policy revisions and the message archive. At most 4 MiB of thumbnails.
export class ConversationAvatars {
  constructor(private readonly db: DatabaseSync, private readonly sources: PersonalSources, private readonly quota?: number) {}

  read(source: ContextSource, budget: number) {
    try {
      const value = this.db.prepare('SELECT image FROM personal_avatars WHERE source=?').get(sourceKey(source))?.image
      if (typeof value === 'string' && value.length <= Math.min(16_384, budget) && validProfileAvatar(value)) return value
    } catch { /* Missing or unreadable decoration cannot hide a saved conversation. */ }
    return undefined
  }

  async refresh(saved: HumanSource, channel: UserContextChannel, caller: UserContextCaller) {
    // Under an explicit archive quota leave all capacity for messages and control writes.
    if (!channel.conversationAvatar || this.quota !== undefined) return
    try {
      const key = sourceKey(saved.source)
      this.db.exec('CREATE TABLE IF NOT EXISTS personal_avatars(source TEXT PRIMARY KEY REFERENCES personal_sources(source) ON DELETE CASCADE, image TEXT NOT NULL, updated INTEGER NOT NULL)')
      const prior = this.db.prepare('SELECT updated FROM personal_avatars WHERE source=?').get(key)
      if (prior && Date.now() - Number(prior.updated) < 24 * 60 * 60_000) return
      const deadline = AbortSignal.timeout(3000)
      const signal = caller.signal ? AbortSignal.any([caller.signal, deadline]) : deadline
      const current = async () => {
        await caller.assertCurrent()
        signal.throwIfAborted()
        this.sources.info(saved.source, { expectedRevision: saved.revision })
      }
      await current()
      const image = await channel.conversationAvatar({ ...saved.source }, current, signal)
      if (!image || image.length > 16_384 || !validProfileAvatar(image)) return
      await current()
      this.db.prepare('INSERT OR REPLACE INTO personal_avatars(source,image,updated) VALUES(?,?,?)').run(key, image, Date.now())
      this.db.exec('DELETE FROM personal_avatars WHERE source IN (SELECT source FROM personal_avatars ORDER BY updated DESC, rowid DESC LIMIT -1 OFFSET 256)')
    } catch { /* The committed page remains usable even if this optional observation fails. */ }
  }
}
