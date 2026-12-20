import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { CONTEXT_REACTION_PAGE_BYTES, hasContextAuthor, observeRead, parseContextMessageReactions,
  type ContextMessageReactions, type ContextSignal, type HumanSource, type UserContextChannel } from '@agentmux/core'
import { supportsReactions } from '../connectors/human.js'
import { revision, sentRows, visibility } from './signals.js'
import { sourceKey, type PersonalSources } from './sources.js'

// Current sequences are unique across both archives. Retiring either version
// also retires any in-flight observation, including before a process restart.
const schema = `
  CREATE TABLE IF NOT EXISTS personal_reactions(
    seq INTEGER PRIMARY KEY, source TEXT NOT NULL REFERENCES personal_sources(source), data TEXT, claim TEXT);
  ${['signals', 'personal_signals'].map(table => `
    CREATE TRIGGER IF NOT EXISTS retire_${table}_reactions AFTER DELETE ON ${table}
      BEGIN DELETE FROM personal_reactions WHERE seq=old.seq; END;
    CREATE TRIGGER IF NOT EXISTS retire_${table}_reaction_version AFTER UPDATE OF data ON ${table}
      WHEN json_extract(new.data,'$.id','$.senderId','$.kind','$.deleted','$.retained','$.updatedAt','$.updatedAtUs') IS NOT
        json_extract(old.data,'$.id','$.senderId','$.kind','$.deleted','$.retained','$.updatedAt','$.updatedAtUs')
      BEGIN DELETE FROM personal_reactions WHERE seq=old.seq; END;`).join('')}`

type PageEvent = ContextSignal & { sequence: number }
const fields = (size: number) => Array(size).fill('?').join(',')
const batchSize = 50

function sameOriginal(saved: ContextSignal, observed: ContextSignal) {
  return hasContextAuthor(observed) && observed.senderId === saved.senderId && observed.kind === saved.kind &&
    observed.at === saved.at && observed.text === saved.text && revision(observed) === revision(saved) &&
    !!observed.edited === !!saved.edited
}

function confirmed(rows: ContextMessageReactions[], targets: Map<string, number>, inline: boolean) {
  if (!Array.isArray(rows) || rows.length > (inline ? batchSize : targets.size)) return
  const result = new Map<number, string | null>()
  const seen = new Set<string>()
  for (const raw of rows) {
    // An inline page may also describe a tombstone, system notice or edit
    // that did not become the current stored version.
    if (inline && !targets.has(raw?.messageId)) continue
    const row = parseContextMessageReactions(raw)
    const sequence = targets.get(row.messageId)
    if (sequence === undefined || seen.has(row.messageId)) return
    seen.add(row.messageId)
    const data = JSON.stringify(row)
    // No page can deliver a group larger than the entire reply allowance.
    if (Buffer.byteLength(data) <= CONTEXT_REACTION_PAGE_BYTES - 2)
      result.set(sequence, row.reactions.length ? data : null)
  }
  return result
}

/** Personal display evidence only. Never merge these names into a ContextSignal. */
export class PersonalReactions {
  private readonly batches = new Set<Promise<void>>()

  constructor(private readonly db: DatabaseSync, private readonly sources: PersonalSources,
    private readonly stopped: AbortSignal, private readonly quota?: number) {}

  // Match the archive's other optional caches. An explicit quota reserves
  // capacity for original messages, tombstones and control transactions.
  get available() { return this.quota === undefined && !this.stopped.aborted }

  read(key: string, events: readonly PageEvent[]) {
    // Truncation is a transport budget decision. The original full message
    // remains identified by its source, sequence and native message ID.
    const eligible = events.filter(hasContextAuthor)
    if (!eligible.length) return
    try {
      if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='personal_reactions'").get()) return
      const stored = this.db.prepare(`SELECT seq,data FROM personal_reactions WHERE source=?
        AND seq IN (${fields(eligible.length)}) AND data IS NOT NULL`).all(key, ...eligible.map(event => event.sequence))
      const rows = new Map(stored.map(row => [Number(row.seq), String(row.data)]))
      const result: ContextMessageReactions[] = []
      let remaining = CONTEXT_REACTION_PAGE_BYTES - 2
      for (const event of eligible) {
        const data = rows.get(event.sequence)
        if (!data || Buffer.byteLength(data) > remaining) continue
        try {
          const row = parseContextMessageReactions(JSON.parse(data))
          const bytes = Buffer.byteLength(JSON.stringify(row))
          if (row.messageId !== event.id || !row.reactions.length || bytes > remaining) continue
          remaining -= bytes + 1
          result.push(row)
        } catch { /* A damaged hint cannot hide another message. */ }
      }
      return result
    } catch { /* The existing archive remains readable without the optional table. */ }
  }

  // The same-source index lookup happens after the original page committed.
  // An empty manual page may refresh one recent window of the same conversation or topic.
  private claim(saved: HumanSource, events: ContextSignal[], topicId?: string) {
    const { source } = saved, key = sourceKey(source)
    const page = new Map(events.map(event => [event.id, event]))
    return this.sources.writeCache(source, saved, (db, generation) => {
      const stored = events.length
        ? db.prepare(`SELECT seq,data FROM ${visibility(undefined, true).table}
            WHERE source=? AND native IN (${fields(page.size)})`).all(key, ...page.keys())
        : sentRows(db, key, { source, ...(topicId && { topicId }) }, batchSize)
      const targets = new Map<string, number>()
      for (const row of stored) {
        const event = JSON.parse(String(row.data)) as ContextSignal
        if (!hasContextAuthor(event) || (topicId && (event.threadId ?? event.parentId ?? event.id) !== topicId)) continue
        const observed = page.get(event.id)
        if (events.length && (!observed || !sameOriginal(event, observed))) continue
        targets.set(event.id, Number(row.seq))
      }
      if (!targets.size) return
      const token = randomUUID()
      db.exec(schema)
      db.prepare(`INSERT INTO personal_reactions(seq,source,claim) VALUES ${Array(targets.size).fill('(?,?,?)').join(',')}
        ON CONFLICT(seq) DO UPDATE SET claim=excluded.claim`)
        .run(...[...targets.values()].flatMap(sequence => [sequence, key, token]))
      return { targets, token, generation }
    })
  }

  async refresh(saved: HumanSource, events: ContextSignal[], channel: UserContextChannel,
    inline: { reactions?: ContextMessageReactions[] } | undefined,
    caller?: AbortSignal, topicId?: string) {
    if (!saved.enabled || saved.retention !== 'full' || !this.available || caller?.aborted ||
        !supportsReactions(channel) || events.length > batchSize) return
    let claim: ReturnType<PersonalReactions['claim']>
    try {
      let rows = inline?.reactions
      if (inline && (!events.length || !rows?.length)) return
      claim = this.claim(saved, events, topicId)
      if (!claim) return
      const { targets, generation, token } = claim
      if (!inline) {
        if (!channel.messageReactions) return
        // The personal page was just committed. Its short-lived RPC can now
        // close. Keep only the original source policy and exact stored versions.
        const observation = new AbortController()
        const signal = AbortSignal.any([this.stopped, observation.signal, AbortSignal.timeout(20_000)])
        const current = () => {
          signal.throwIfAborted()
          this.sources.access(saved.source, generation)
          const active = this.db.prepare(`SELECT count(*) AS total FROM personal_reactions
            WHERE claim=? AND seq IN (${fields(targets.size)})`).get(token, ...targets.values())
          if (Number(active?.total) !== targets.size || !supportsReactions(channel)) throw new Error('Original reaction batch changed.')
        }
        // Bound concurrent native processes without losing a third source.
        // Waiting for a slot spends only this observation's own lifetime.
        while (this.batches.size >= 2) await observeRead(Promise.race(this.batches), signal)
        current()
        let release!: () => void
        const slot = new Promise<void>(resolve => { release = resolve })
        this.batches.add(slot)
        try {
          rows = await observeRead(channel.messageReactions({ ...saved.source }, [...targets.keys()], async () => current(), signal), signal)
          signal.throwIfAborted()
        } finally {
          observation.abort()
          this.batches.delete(slot)
          release()
        }
      }
      if (!rows?.length) return
      const values = confirmed(rows, targets, !!inline)
      if (!values?.size) return
      if (!supportsReactions(channel)) return
      const changed = this.sources.writeCache(saved.source, { generation }, db => {
        const update = db.prepare('UPDATE personal_reactions SET data=?,claim=NULL WHERE seq=? AND claim=? AND data IS NOT ?')
        const clear = db.prepare('DELETE FROM personal_reactions WHERE seq=? AND claim=? AND data IS NOT NULL')
        let changes = 0
        for (const [sequence, data] of values)
          changes += Number((data === null ? clear.run(sequence, token) : update.run(data, sequence, token, data)).changes)
        return changes
      })
      if (changed) this.sources.profilesChanged(saved.source)
    } catch { /* The committed page and previous observations remain available. */ }
    finally {
      if (claim && !this.stopped.aborted) {
        try {
          this.db.prepare(`DELETE FROM personal_reactions WHERE claim=? AND data IS NULL AND seq IN (${fields(claim.targets.size)})`)
            .run(claim.token, ...claim.targets.values())
        } catch { /* Unconfirmed claims cannot be read as data. */ }
      }
    }
  }
}
